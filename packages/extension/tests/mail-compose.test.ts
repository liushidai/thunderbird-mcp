import { expect, test } from "bun:test";
import type { Header, MailAPI } from "../src/mail/api";
import { createComposer } from "../src/mail/compose";
import type { ComposeAPI, Details, Guard } from "../src/mail/compose-api";
import { snapshot } from "../src/mail/messages";
import { Handles, type Reference } from "../src/mail/refs";

const scope = { clientId: "client", accountIds: ["A"] };
const base = { ...scope, type: "request" as const, requestId: crypto.randomUUID() };
const draftId = crypto.randomUUID();
const draft = {
  ...base, method: "draft.request" as const, params: {
    operationId: draftId, accountId: "A", identityId: "id1",
    to: ["to@example.invalid"], cc: ["cc@example.invalid"], subject: "Draft", body: "Line 1\r\nLine 2",
  },
};
const send = {
  ...base, method: "send.request" as const,
  params: { operationId: crypto.randomUUID(), draftOperationId: draftId },
};

function fixture() {
  const permissions = new Set(["compose", "compose.save"]);
  const identity = { accountId: "A", id: "id1", name: "Test", email: "me@example.invalid" };
  const account = { id: "A", name: "Local", type: "none", identities: [identity, { ...identity, accountId: "B" }] };
  const header: Header = {
    id: 42, headerMessageId: "fixture", date: new Date(0), subject: "Question", size: 12,
    folder: { accountId: "A", id: "inbox", path: "/Inbox" }, flagged: false,
    author: "Sender <sender@example.invalid>", recipients: [identity.email],
  };
  const headers: Record<string, string[]> = { "reply-to": ["Support <reply@example.invalid>"] };
  const refs = new Handles<Reference>(10);
  const ref = refs.add(scope, { accountId: "A", folderId: "inbox", id: header.id, snapshot: snapshot(header) });
  const reply = { ...base, method: "reply.request" as const,
    params: { operationId: draftId, ref, identityId: "id1", body: "Answer" } };
  const details: Details = {
    type: "new", from: "Test <me@example.invalid>", identityId: "id1", isPlainText: true,
    to: [], cc: [], bcc: [], subject: "", plainTextBody: "-- \nSignature",
    replyTo: [], followupTo: [], customHeaders: [], newsgroups: [], priority: "normal",
    returnReceipt: false, deliveryStatusNotification: false, attachPublicPGPKey: false, attachVCard: false,
    isModified: false,
  };
  const calls: string[] = [];
  const listeners = new Set<Guard>();
  const attachments: unknown[] = [];
  const dispatch = { during: () => {}, smtpFailure: false, triggerGuard: true };
  const api: ComposeAPI & { messages: Pick<MailAPI["messages"], "get"> } = {
    permissions: { contains: async options => options.permissions.every(p => permissions.has(p)) },
    accounts: { get: async () => account },
    messages: { get: async () => header, getHeaders: async () => headers, getFull: async () => ({ headers }) },
    messengerUtilities: { parseMailboxString: async value =>
      value.split(",").map(s => ({ email: s.match(/<(.+)>/)?.[1] ?? s })) },
    compose: {
      beginNew: async ({ to, cc, subject }) => {
        calls.push("new");
        Object.assign(details, { to, cc, subject });
        return { id: 7 };
      },
      beginReply: async (id, type) => {
        calls.push(type);
        Object.assign(details, {
          type: "reply", relatedMessageId: id, to: ["Support <reply@example.invalid>"],
          subject: "Re: Question", plainTextBody: "> Question\n-- \nSignature",
        });
        return { id: 7 };
      },
      getComposeDetails: async () => structuredClone(details),
      setComposeDetails: async (_, { plainTextBody }) => {
        details.plainTextBody = plainTextBody;
        details.isModified = true;
      },
      listAttachments: async () => attachments,
      saveMessage: async (_, options) => {
        calls.push(options.mode);
        details.isModified = false;
        return { mode: options.mode, messages: [{ ...header, id: 101 }] };
      },
      sendMessage: async (id, options) => {
        calls.push(options.mode);
        dispatch.during();
        if (dispatch.triggerGuard) {
          for (const listener of listeners) {
            expect(listener({ id: 999 }, details)).toBeUndefined();
            if ((await listener({ id }, structuredClone(details)))?.cancel) throw new Error("Blocked");
          }
        }
        calls.push("smtp");
        if (dispatch.smtpFailure) throw new Error("Ambiguous delivery");
        return { mode: options.mode };
      },
      onBeforeSend: {
        addListener: listener => listeners.add(listener),
        removeListener: listener => listeners.delete(listener),
      },
    },
  };
  const client = createComposer(api as unknown as MailAPI, refs);
  async function save() {
    const plan = await client.prepare(draft);
    await plan.validate();
    expect(await plan.run(0)).toBe("drafted");
    permissions.add("compose.send");
  }
  return { client, api, identity, permissions, calls, details, dispatch, listeners, attachments, save,
    header, headers, reply };
}

test("identity discovery is scoped, filters other accounts and needs no compose grant", async () => {
  const { client, permissions, identity } = fixture();
  permissions.clear();
  expect(await client.listIdentities(scope, "A")).toEqual({ identities: [identity] });
  await expect(client.listIdentities(scope, "B")).rejects.toThrow("FORBIDDEN");
  await expect(client.prepare(draft)).rejects.toThrow("FORBIDDEN");
});

test("draft is approval-gated, validated again before opening and saved without sending", async () => {
  const { client, calls, permissions, details, identity } = fixture();
  await expect(client.prepare({ ...draft, accountIds: [] })).rejects.toThrow("FORBIDDEN");
  await expect(client.prepare({ ...draft, params: { ...draft.params, identityId: "other" } }))
    .rejects.toThrow("FORBIDDEN");
  const plan = await client.prepare(draft);
  expect(plan.preview.compose?.cc).toEqual(draft.params.cc);
  expect(calls).toEqual([]);
  permissions.delete("compose.save");
  await expect(plan.validate()).rejects.toThrow("FORBIDDEN");
  expect(await plan.run(0)).toBe("not_attempted");
  permissions.add("compose.save");
  identity.email = "changed@example.invalid";
  await expect(plan.validate()).rejects.toThrow("STALE_REF");
  identity.email = "me@example.invalid";
  expect(calls).toEqual([]);
  expect(await plan.run(0)).toBe("drafted");
  expect(calls).toEqual(["new", "draft"]);
  expect(details.plainTextBody).toBe("Line 1\nLine 2\n\n-- \nSignature");
  await expect(client.prepare(send)).rejects.toThrow("FORBIDDEN");
});

test("never overwrites a composer already modified before the first details read", async () => {
  const { client, calls, details } = fixture();
  const plan = await client.prepare(draft);
  details.isModified = true;
  details.plainTextBody = "Typed by the user";
  expect(await plan.run(0)).toBe("failed");
  expect(details.plainTextBody).toBe("Typed by the user");
  expect(calls).toEqual(["new"]);
});

test("restoring approval during draft checks stops the next composer write", async () => {
  for (const reply of [false, true]) {
    for (const step of ["open", "edit", "save"]) {
      const f = fixture();
      const plan = await f.client.prepare(reply ? f.reply : draft);
      await plan.validate();
      let stopped = false;
      if (step === "open") {
        const get = f.api.accounts.get;
        f.api.accounts.get = async (...args) => {
          const account = await get(...args);
          stopped = true;
          return account;
        };
      } else {
        // The native details are checked once before inserting text, then
        // again with the modified body immediately before saving the draft.
        f.api.compose.listAttachments = async () => {
          if (f.details.isModified === (step === "save")) stopped = true;
          return [];
        };
      }
      expect(await plan.run(0, () => stopped)).toBe("not_attempted");
      expect(stopped).toBe(true);
      expect(f.calls).toEqual(step === "open" ? [] : [reply ? "replyToSender" : "new"]);
      expect(f.details.isModified).toBe(step === "save");
      await expect(f.client.prepare(send)).rejects.toThrow("STALE_REF");
    }
  }
});

test("an edit during recipient parsing blocks the next body update or draft save", async () => {
  for (const pauseAt of [1, 2]) {
    const { client, calls, api, details } = fixture();
    const plan = await client.prepare(draft);
    let paused!: () => void;
    let resume!: () => void;
    const started = new Promise<void>(resolve => { paused = resolve; });
    const delay = new Promise<void>(resolve => { resume = resolve; });
    const parse = api.messengerUtilities.parseMailboxString;
    let checks = 0;
    api.messengerUtilities.parseMailboxString = async (value, groups) => {
      if (value === details.from && ++checks === pauseAt) {
        paused();
        await delay;
      }
      return parse(value, groups);
    };
    const running = plan.run(0);
    await started;
    details.plainTextBody = "Typed by the user";
    details.isModified = true;
    resume();
    await expect(running).rejects.toThrow("STALE_REF");
    expect(details.plainTextBody).toBe("Typed by the user");
    expect(calls).toEqual(["new"]);
  }
});

test("native reply uses Reply-To, preserving threading, quote and signature for separate send review", async () => {
  const { client, api, reply, header, calls, permissions } = fixture();
  delete api.messages.getHeaders; // Older supported Thunderbird versions use getFull.
  const plan = await client.prepare(reply);
  expect(plan.preview.messages[0]?.author).toBe(header.author);
  expect(plan.preview.compose?.to).toEqual(["reply@example.invalid"]);
  expect(plan.preview.details).toContain("Reply-To: Support");
  expect(await plan.run(0)).toBe("drafted");
  expect(calls).toEqual(["replyToSender", "draft"]);
  permissions.add("compose.send");
  expect((await client.prepare(send)).preview.compose).toEqual({
    from: "Test <me@example.invalid>", to: ["Support <reply@example.invalid>"], cc: [],
    subject: "Re: Question", body: "Answer\n\n> Question\n-- \nSignature",
  });
});

test("ambiguous reply addresses, changed parent and recipient changes invalidate approval", async () => {
  const { client, reply, header, headers, calls } = fixture();
  const plan = await client.prepare(reply);
  headers["reply-to"] = ["one@example.invalid,two@example.invalid"];
  await expect(client.prepare(reply)).rejects.toThrow("FORBIDDEN");
  delete headers["reply-to"];
  await expect(plan.validate()).rejects.toThrow("STALE_REF");
  expect((await client.prepare(reply)).preview.compose?.to).toEqual(["sender@example.invalid"]);
  header.headerMessageId = "other";
  await expect(client.prepare(reply)).rejects.toThrow("STALE_REF");
  expect(calls).toEqual([]);
});

test("send uses only the same session, scope and client, and consumes the draft once", async () => {
  const { client, calls, save, listeners } = fixture();
  await save();
  await expect(fixture().client.prepare(send)).rejects.toThrow("STALE_REF");
  await expect(client.prepare({ ...send, clientId: "other" })).rejects.toThrow("STALE_REF");
  await expect(client.prepare({ ...send, accountIds: null })).rejects.toThrow("STALE_REF");
  const first = await client.prepare(send);
  const other = await client.prepare({ ...send, params: { ...send.params, operationId: crypto.randomUUID() } });
  expect(first.locks).toEqual(other.locks);
  await first.validate();
  expect(calls).toEqual(["new", "draft"]);
  expect(await first.run(0)).toBe("sent");
  expect(await other.run(0)).toBe("not_attempted");
  await expect(client.prepare(send)).rejects.toThrow("STALE_REF");
  expect(calls).toEqual(["new", "draft", "sendNow", "smtp"]);
  expect(listeners.size).toBe(0);
});

test("edits, closed composers and attachments invalidate open send approvals", async () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => { f.details.plainTextBody += "edited"; },
    (f: ReturnType<typeof fixture>) => { f.details.subject = "edited"; },
    (f: ReturnType<typeof fixture>) => { f.details.from = "other@example.invalid"; },
    (f: ReturnType<typeof fixture>) => { f.details.bcc.push("extra@example.invalid"); },
    (f: ReturnType<typeof fixture>) => { f.details.to = ["other@example.invalid"]; },
    (f: ReturnType<typeof fixture>) => { f.details.isModified = true; },
    (f: ReturnType<typeof fixture>) => { f.details.customHeaders.push("X-Test"); },
    (f: ReturnType<typeof fixture>) => { f.attachments.push({}); },
    (f: ReturnType<typeof fixture>) => { f.api.compose.getComposeDetails = async () => { throw Error("closed"); }; },
  ]) {
    const f = fixture();
    await f.save();
    const plan = await f.client.prepare(send);
    mutate(f);
    expect(await plan.run(0)).toBe("not_attempted");
    await expect(f.client.prepare(send)).rejects.toThrow("STALE_REF");
    expect(f.calls).not.toContain("sendNow");
  }
});

test("onBeforeSend rechecks the locked composer, identity, all permissions and session", async () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => { f.details.plainTextBody = "edited"; },
    (f: ReturnType<typeof fixture>) => { f.permissions.delete("compose.save"); },
    (f: ReturnType<typeof fixture>) => { f.permissions.delete("compose.send"); },
    (f: ReturnType<typeof fixture>) => { f.identity.email = "other@example.invalid"; },
    (f: ReturnType<typeof fixture>) => { f.attachments.push({}); },
    (f: ReturnType<typeof fixture>) => { f.client.dispose(); },
  ]) {
    const f = fixture();
    await f.save();
    const plan = await f.client.prepare(send);
    f.dispatch.during = () => mutate(f);
    expect(await plan.run(0)).toBe("failed");
    expect(f.calls).not.toContain("smtp");
    expect(f.listeners.size).toBe(0);
  }
});

test("revoking automatic send or ending the session during validation prevents delivery", async () => {
  for (const inGuard of [false, true]) {
    for (const endSession of [false, true]) {
      const f = fixture();
      await f.save();
      const plan = await f.client.prepare(send);
      await plan.validate();
      const checking = Promise.withResolvers<void>();
      const attachments = Promise.withResolvers<unknown[]>();
      const pause = () => {
        f.api.compose.listAttachments = async () => {
          checking.resolve();
          return attachments.promise;
        };
      };
      // Thunderbird can pause both before dispatch and inside onBeforeSend.
      if (inGuard) f.dispatch.during = pause;
      else pause();
      let stopped = false;
      const running = plan.run(0, () => stopped);
      await checking.promise;
      expect(f.listeners.size).toBe(inGuard ? 1 : 0);
      if (endSession) f.client.dispose();
      else stopped = true;
      attachments.resolve([]);
      expect(await running).toBe(inGuard ? "failed" : "not_attempted");
      expect(f.calls).toEqual(inGuard ? ["new", "draft", "sendNow"] : ["new", "draft"]);
      expect(f.listeners.size).toBe(0);
      if (inGuard && !endSession) {
        // A dispatched draft is consumed even if the last guard cancels it.
        await expect(f.client.prepare(send)).rejects.toThrow("STALE_REF");
      }
    }
  }
});

test("ambiguous or unguarded delivery is never retried", async () => {
  for (const smtpFailure of [true, false]) {
    const { save, dispatch, client, listeners } = fixture();
    await save();
    dispatch.smtpFailure = smtpFailure;
    dispatch.triggerGuard = smtpFailure;
    expect(await (await client.prepare(send)).run(0)).toBe("unknown");
    await expect(client.prepare(send)).rejects.toThrow("STALE_REF");
    expect(listeners.size).toBe(0);
  }
});
