import { afterEach, expect, spyOn, test } from "bun:test";
import {
  commands, type ClientScope, type MailParams, type MailRequest, type Method,
} from "@thunder-mcp/protocol";
import { createMailSession, type MailAPI } from "../src/mail";
import type { Header, Query } from "../src/mail/api";

const folder = { id: "A/inbox", accountId: "A", name: "Inbox", path: "/Inbox", specialUse: ["inbox"] };
const where = { accountId: folder.accountId, folderId: folder.id };
const scope: ClientScope = { clientId: "codex", accountIds: ["A"] };
const other = { clientId: "other", accountIds: ["A"] };
const sessions: ReturnType<typeof createMailSession>[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
});

function fixture() {
  const account = { id: "A", name: "Test", type: "imap", identities: ["not returned"] };
  const header: Header = {
    id: 7, folder, headerMessageId: "mail@example.org", date: new Date("2026-01-02T00:00:00.000Z"),
    size: 512, subject: "Invoice", author: "Alice", recipients: ["Bob"], read: false, flagged: true,
  };
  const queryLog: Query[] = [];
  const aborted: string[] = [];
  const converted: string[] = [];
  const api: MailAPI = {
    accounts: {
      list: async () => [account, { ...account, id: "B" }],
      get: async (id) => id === account.id ? account : null,
    },
    folders: {
      query: async () => [
        folder, { ...folder, accountId: "B" }, { ...folder, isRoot: true },
        { ...folder, isTag: true }, { ...folder, isUnified: true }, { ...folder, isVirtual: true },
      ],
      get: async () => folder,
    },
    messages: {
      query: async (query) => { queryLog.push(query); return "list-" + queryLog.length; },
      continueList: async () => ({ id: null, messages: [header] }),
      abortList: async (id) => { aborted.push(id); },
      get: async () => header,
      listInlineTextParts: async () => [
        { contentType: "text/plain", content: "📬你好" },
        { contentType: "text/html", content: "<b>unused</b>" },
      ],
      listAttachments: async () => [{
        name: "document.txt", contentType: "text/plain", size: 42,
        headers: { secret: "not returned" }, url: "file:///not-returned",
      }],
    },
    messengerUtilities: {
      convertToPlainText: async (html) => { converted.push(html); return "converted"; },
    },
  };
  const session = createMailSession(api);
  sessions.push(session);

  async function run<M extends Method>(
    method: M, params: MailParams<M>, identity = scope, signal = new AbortController().signal,
  ) {
    const req = { type: "request", method, params, requestId: crypto.randomUUID(), ...identity } as MailRequest;
    const output = await session.execute(req, signal);
    return commands[method].output.parse(output) as ReturnType<(typeof commands)[M]["output"]["parse"]>;
  }

  async function reference() {
    return (await run("messages.search", where)).messages[0]!.ref;
  }
  return { run, api, header, queryLog, aborted, converted, reference, session };
}

test("account access and real folder checks apply before queries; no identity leakage", async () => {
  const { run, api, queryLog } = fixture();
  expect(await run("accounts.list", {})).toEqual({ accounts: [{ id: "A", name: "Test", type: "imap" }] });
  expect(await run("accounts.list", {}, { ...scope, accountIds: [] })).toEqual({ accounts: [] });
  expect(await run("folders.list", { accountId: "A" })).toEqual({ folders: [folder] });
  await expect(run("folders.list", { accountId: "B" })).rejects.toThrow("FORBIDDEN");
  await expect(run("messages.search", { ...where, accountId: "B" })).rejects.toThrow("FORBIDDEN");
  api.folders.get = async () => ({ ...folder, isVirtual: true });
  await expect(run("messages.search", where)).rejects.toThrow("FORBIDDEN");
  expect(queryLog).toBeEmpty();
});

test("native search filters, cursor isolation, unchanged query and one use per page", async () => {
  const { run, api, header, queryLog, aborted } = fixture();
  let page = 0;
  api.messages.continueList = async (id) => ({
    id: ++page === 1 ? id : null, messages: [{ ...header, id: page }],
  });
  const first = await run("messages.search", {
    ...where, query: "cost", subject: "Invoice", from: "Alice", limit: 1, unread: false,
    fromDate: "2026-01-01", toDate: "2026-01-02",
  });
  expect(queryLog).toEqual([{
    ...where, fullText: "cost", subject: "Invoice", author: "Alice", unread: false,
    fromDate: new Date("2026-01-01T00:00:00Z"), toDate: new Date("2026-01-02T23:59:59.999Z"),
    includeSubFolders: false, messagesPerPage: 1, returnMessageListId: true,
  }]);
  expect(first.nextCursor).toMatch(/^[a-f\d]{64}$/);
  expect(first.messages[0]).not.toHaveProperty("body");
  expect(first.messages[0]).not.toHaveProperty("id");
  const next = { ...where, cursor: first.nextCursor! };
  await expect(run("messages.search", next, other)).rejects.toThrow("STALE_CURSOR");
  await expect(run("messages.search", { ...next, query: "diff" })).rejects.toThrow("INVALID_ARGUMENT");
  const second = await run("messages.search", next);
  expect(second.nextCursor).toBeNull();
  expect(second.messages[0]!.ref).not.toBe(first.messages[0]!.ref);
  await expect(run("messages.search", next)).rejects.toThrow("STALE_CURSOR");
  expect(page).toBe(2);
  expect(queryLog.length).toBe(1);
  expect(aborted).toBeEmpty();
});

test("read rechecks identity and scope, truncates by code point and only returns attachment metadata", async () => {
  const { run, header, converted, reference } = fixture();
  const ref = await reference();
  await expect(run("messages.read", { ref }, other)).rejects.toThrow("STALE_REF");
  await expect(run("messages.read", { ref }, { ...scope, accountIds: null })).rejects.toThrow("STALE_REF");
  const reading = await run("messages.read", { ref, maxChars: 2 });
  expect(reading.body).toBe("📬你");
  expect(reading.truncated).toBe(true);
  expect(reading.attachments).toEqual([{ name: "document.txt", contentType: "text/plain", size: 42 }]);
  expect(converted).toBeEmpty();
  expect(header.read).toBe(false);
  header.subject = "Different";
  await expect(run("messages.read", { ref })).rejects.toThrow("STALE_REF");
});

test("HTML-only mail is converted by Thunderbird, never rendered, and moved messages go stale", async () => {
  const { api, run, header, reference, converted } = fixture();
  const html = "<p>Hello &amp; goodbye</p>";
  api.messages.listInlineTextParts = async () => [{ contentType: "text/html", content: html }];
  const ref = await reference();
  const result = await run("messages.read", { ref });
  expect(converted).toEqual([html]);
  expect(result.body).toBe("converted");
  expect(result.truncated).toBe(false);
  api.messages.listAttachments = async () => {
    header.folder = { ...folder, id: "A/archive" };
    return [];
  };
  await expect(run("messages.read", { ref })).rejects.toThrow("STALE_REF");
});

test("reject unexpected cross-folder results and abort the native search", async () => {
  const { api, run, header, aborted } = fixture();
  api.messages.continueList = async (id) => ({
    id, messages: [{ ...header, folder: { ...folder, accountId: "B" } }],
  });
  await expect(run("messages.search", where)).rejects.toThrow("FORBIDDEN");
  expect(aborted).toEqual(["list-1"]);
});

test("cancellation while waiting for the first page aborts Thunderbird's list", async () => {
  const { api, run, aborted } = fixture();
  const controller = new AbortController();
  api.messages.continueList = async (id) => {
    controller.abort();
    return { id, messages: [] };
  };
  await expect(run("messages.search", where, scope, controller.signal)).rejects.toThrow("CANCELLED");
  expect(aborted).toEqual(["list-1"]);
});

test("unconsumed cursors have bounded retention and disconnect discards the rest", async () => {
  const { api, run, session, aborted } = fixture();
  api.messages.continueList = async (id) => ({ id, messages: [] });
  const first = await run("messages.search", where);
  for (let i = 0; i < 32; i++) await run("messages.search", where);
  expect(aborted).toEqual(["list-1"]);
  await expect(run("messages.search", { ...where, cursor: first.nextCursor! })).rejects.toThrow("STALE_CURSOR");
  session.dispose();
  expect(aborted).toHaveLength(33);
  await expect(run("accounts.list", {})).rejects.toThrow("CANCELLED");
});

test("references and cursors expire even before the next periodic cleanup", async () => {
  const { api, run, header, aborted } = fixture();
  api.messages.continueList = async (id) => ({ id, messages: [header] });
  const first = await run("messages.search", where);
  const future = Date.now() + 5 * 60_000;
  const clock = spyOn(Date, "now").mockReturnValue(future);
  try {
    await expect(run("messages.read", { ref: first.messages[0]!.ref })).rejects.toThrow("STALE_REF");
    await expect(run("messages.search", { ...where, cursor: first.nextCursor! })).rejects.toThrow("STALE_CURSOR");
    expect(aborted).toEqual(["list-1"]);
  } finally {
    clock.mockRestore();
  }
});
