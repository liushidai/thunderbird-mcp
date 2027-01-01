import { expect, test } from "bun:test";
import { MAX_TRASH_MESSAGES, type MailRequest } from "@thunder-mcp/protocol";
import type { DeleteListener, Folder, Header, MailAPI, MessagePage } from "../src/mail/api";
import { deleteVerified, prepareDelete, prepareEmptyTrash } from "../src/mail/delete";
import { snapshot } from "../src/mail/messages";
import { Handles, type Reference } from "../src/mail/refs";
import { Operations } from "../src/operations/manager";

const account = { id: "A", name: "Test account", type: "none" };
const trash = { accountId: "A", id: "A/bin", path: "/Bin", specialUse: ["trash"] };
const inbox = { accountId: "A", id: "A/inbox", path: "/Inbox", specialUse: ["inbox"] };
const scope = { clientId: "test", accountIds: ["A"] };
const base = { type: "request" as const, requestId: crypto.randomUUID(), ...scope };
const emptyRequest = (accountId = account.id): Extract<MailRequest, { method: "emptyTrash.request" }> =>
  ({ ...base, method: "emptyTrash.request", params: { accountId, operationId: crypto.randomUUID() } });
const deleteRequest = (...refs: string[]): Extract<MailRequest, { method: "delete.request" }> =>
  ({ ...base, method: "delete.request", params: { refs, operationId: crypto.randomUUID() } });

function header(id: number, folder: Folder = trash): Header {
  return { id, folder, subject: "Private " + id, date: new Date("2026-11-01"), size: 123,
    headerMessageId: "id-" + id, author: "Author", recipients: ["Reader"], flagged: false };
}

function fixture() {
  const session = new AbortController();
  const refs = new Handles<Reference>(100);
  const source = new Map<number, Header>();
  const folders: Folder[] = [inbox, trash];
  const events = new Set<DeleteListener>();
  const calls: number[][] = [];
  const access = { granted: true, canAddMessages: false, canDeleteMessages: true };
  const pages = new Map<string, Header[]>();
  const aborted: string[] = [];
  function page(items: Header[]): MessagePage {
    const messages = items.slice(0, 8);
    if (items.length <= 8) return { id: null, messages };
    const id = crypto.randomUUID();
    pages.set(id, items.slice(8));
    return { id, messages };
  }
  const api: MailAPI = {
    permissions: { contains: async ({ permissions }) =>
      access.granted && permissions.length === 1 && permissions[0] === "messagesDelete" },
    accounts: { list: async () => [account], get: async () => account },
    folders: {
      get: async id => folders.find(f => f.id === id)!,
      query: async () => folders,
      getFolderCapabilities: async () => access,
    },
    messages: {
      query: async () => "unused", listInlineTextParts: async () => [], listAttachments: async () => [],
      get: async id => source.get(id)!,
      list: async id => page([...source.values()].filter(h => h.folder?.id === id)),
      continueList: async id => {
        const items = pages.get(id)!;
        pages.delete(id);
        return page(items);
      },
      abortList: async id => { aborted.push(id); pages.delete(id); },
      onDeleted: {
        addListener: listener => events.add(listener),
        removeListener: listener => events.delete(listener),
      },
      delete: async (ids, options) => {
        if (!options.deletePermanently || !options.isUserAction) throw new Error("Unsafe delete");
        calls.push(ids);
        const deleted = ids.map(id => source.get(id)!);
        for (const id of ids) source.delete(id);
        for (const event of events) event(page(deleted));
      },
    },
    messengerUtilities: { convertToPlainText: async () => "" },
  };
  function add(id: number, folder = trash) {
    const item = header(id, folder);
    source.set(id, item);
    return refs.add(scope, { accountId: folder.accountId, folderId: folder.id, id, snapshot: snapshot(item) });
  }
  const remove = (...keys: string[]) => prepareDelete(api, refs, deleteRequest(...keys), session.signal);
  const empty = (req = emptyRequest()) => prepareEmptyTrash(api, req, session.signal, new AbortController().signal);
  return { api, source, access, add, folders, refs, calls, pages, aborted, events, session, remove, empty };
}

test("permanent delete rechecks exact references, folder, scope and permission separately from move", async () => {
  const f = fixture();
  const first = f.add(1, inbox);
  const second = f.add(2, inbox);
  const inTrash = f.add(3);
  await expect(f.remove(first, inTrash)).rejects.toThrow("INVALID_ARGUMENT");
  await expect(f.remove(first, f.add(1, inbox))).rejects.toThrow("INVALID_ARGUMENT");
  await expect(f.remove(f.add(4, { ...inbox, accountId: "B" }))).rejects.toThrow("FORBIDDEN");
  const batch = await f.remove(first, second);
  expect(batch.preview.kind).toBe("delete");
  expect(batch.preview.messages).toHaveLength(2);
  f.source.get(2)!.subject = "Replacement";
  await expect(batch.validate()).rejects.toThrow("STALE_REF");
  expect(f.calls).toBeEmpty();
  const approved = await f.remove(inTrash);
  await approved.validate();
  expect(await approved.run(0)).toBe("deleted");
  expect(f.refs.get(scope, inTrash)).toBeUndefined();
  expect(await approved.run(0)).toBe("not_attempted");
  expect(f.calls).toEqual([[3]]);
  expect(f.events.size).toBe(0);
});

test("missing or revoked permissions, changed folder capability and disconnection prevent both deletions", async () => {
  const f = fixture();
  const ref = f.add(1);
  const plans = [await f.remove(ref), await f.empty()];
  for (const field of ["granted", "canDeleteMessages"] as const) {
    f.access[field] = false;
    await expect(f.remove(ref)).rejects.toThrow("FORBIDDEN");
    await expect(f.empty()).rejects.toThrow("FORBIDDEN");
    for (const plan of plans) {
      await expect(plan.validate()).rejects.toThrow("FORBIDDEN");
      expect(await plan.run(0)).toBe("not_attempted");
    }
    f.access[field] = true;
  }
  f.session.abort();
  for (const plan of plans) expect(await plan.run(0)).toBe("not_attempted");
  expect(f.calls).toBeEmpty();
});

test("revoking the permission during final message lookup stops deletion", async () => {
  const f = fixture();
  const plan = await f.remove(f.add(1));
  await plan.validate();
  f.api.messages.get = async id => {
    f.access.granted = false;
    return f.source.get(id)!;
  };
  expect(await plan.run(0)).toBe("not_attempted");
  expect(f.calls).toBeEmpty();
});

test("restoring review during a final lookup or a paged Trash scan prevents the native deletion", async () => {
  const f = fixture();
  const ref = f.add(1);
  for (let id = 2; id <= 30; id++) f.add(id);
  const single = await f.remove(ref);
  const empty = await f.empty();
  let stopped = false;
  const get = f.api.messages.get;
  f.api.messages.get = async id => { stopped = true; return get(id); };
  expect(await single.run(0, () => stopped)).toBe("not_attempted");
  expect(stopped).toBe(true);
  stopped = false;
  const more = f.api.messages.continueList;
  f.api.messages.continueList = async id => { stopped = true; return more(id); };
  expect(await empty.run(0, () => stopped)).toBe("not_attempted");
  expect(stopped).toBe(true);
  expect(f.calls).toBeEmpty();
  expect(f.pages.size).toBe(0);
});

test("empty Trash rejects a different account, ambiguous Trash, virtual folders and stale messages", async () => {
  const f = fixture();
  f.add(1);
  f.add(2);
  const plan = await f.empty();
  await expect(f.empty(emptyRequest("B"))).rejects.toThrow("FORBIDDEN");
  f.folders.push({ ...trash, id: "A/other" });
  await expect(f.empty()).rejects.toThrow("FORBIDDEN");
  await expect(plan.validate()).rejects.toThrow("FORBIDDEN");
  f.folders.splice(1, 2, { ...trash, isVirtual: true });
  await expect(f.empty()).rejects.toThrow("NOT_FOUND");
  f.folders[1] = { ...trash, id: "A/replaced" };
  await expect(plan.validate()).rejects.toThrow("STALE_REF");
  f.folders[1] = trash;
  f.source.get(2)!.folder = inbox;
  expect(await plan.run(0)).toBe("not_attempted");
  f.source.get(2)!.folder = trash;
  f.source.get(2)!.subject = "Another message";
  expect(await plan.run(0)).toBe("not_attempted");
  expect(f.calls).toBeEmpty();
});

test("a paginated Trash snapshot locks even unshown messages, with one journal result and no later additions", async () => {
  const f = fixture();
  const ids = Array.from({ length: 29 }, (_, i) => i + 1);
  const keys = ids.map(id => f.add(id));
  f.add(30, { ...trash, id: "A/bin/child", path: "/Bin/child", specialUse: [] });
  const req = emptyRequest();
  let saved = {};
  const db = { get: async () => saved, set: async (data: object) => { saved = structuredClone(data); } };
  const manager = () => new Operations(() => db, async () => {});
  const ops = manager();
  const signals = [f.session.signal, new AbortController().signal] as const;
  const submit = () => ops.request(req, () => f.empty(req), ...signals);
  expect(await submit()).toMatchObject({ kind: "emptyTrash", total: 29, state: "pending", results: ["not_attempted"] });
  const [review] = await ops.listPending();
  expect(review!.messages).toHaveLength(20);
  expect(review!.total).toBe(29);
  const last = keys.at(-1)!;
  await expect(ops.request(deleteRequest(last), () => f.remove(last), ...signals)).rejects.toThrow("BUSY");
  f.add(31);
  expect(f.calls).toBeEmpty();
  await ops.decide(review!.reviewId, "approve");
  expect(await submit()).toMatchObject({ total: 29, state: "completed", results: ["deleted"] });
  expect(await manager().get(req, req.params.operationId)).toEqual(await submit());
  expect(f.calls).toEqual([ids]);
  expect([...f.source.keys()]).toEqual([30, 31]);
  expect(JSON.stringify(saved)).not.toContain("Private");
  expect(f.pages.size + f.events.size).toBe(0);
});

test("empty no-op is recorded before new mail arrives and can never be replayed as a deletion", async () => {
  const f = fixture();
  const req = emptyRequest();
  const ops = new Operations(() => ({ get: async () => ({}), set: async () => {} }), async () => {});
  const submit = () => ops.request(req, () => f.empty(req), f.session.signal, new AbortController().signal);
  const receipt = await submit();
  expect(receipt).toMatchObject({ state: "completed", total: 0, results: [] });
  f.add(1);
  expect(await submit()).toEqual(receipt);
  expect(await ops.listPending()).toBeEmpty();
  expect(f.calls).toBeEmpty();
});

test("invalid, duplicated and oversized Trash listings fail closed and release the native page", async () => {
  const f = fixture();
  for (const invalid of [header(1, inbox), { ...header(1), external: true }, header(2)]) {
    f.api.messages.list = async () => ({ id: "more", messages: [header(2), invalid] });
    await expect(f.empty()).rejects.toThrow(invalid.id === 2 ? "STALE_REF" : "FORBIDDEN");
  }
  f.api.messages.list = async () => ({
    id: "extra", messages: Array.from({ length: MAX_TRASH_MESSAGES + 1 }, (_, id) => header(id)),
  });
  await expect(f.empty()).rejects.toThrow("TOO_LARGE");
  expect(f.aborted).toEqual(["more", "more", "more", "extra"]);
  expect(f.calls).toBeEmpty();
});

test("partial, unrelated or mismatched deletion events and API failures return unknown without retry", async () => {
  const f = fixture();
  const expected = new Map([1, 2].map(id => [id, snapshot(header(id))]));
  let attempts = 0;
  f.api.messages.delete = async () => {
    attempts++;
    for (const event of f.events) event({ id: null, messages: [
      header(1), header(3), { ...header(2), subject: "Unrelated" },
    ] });
  };
  expect(await deleteVerified(f.api, expected, 20)).toBe("unknown");
  expect(f.events.size).toBe(0);
  expect(attempts).toBe(1);
  f.api.messages.delete = async () => { throw new Error("Uncertain outcome"); };
  expect(await deleteVerified(f.api, expected, 20)).toBe("unknown");
  expect(f.events.size).toBe(0);
});
