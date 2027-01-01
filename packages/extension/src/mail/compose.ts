import { MailError, type ClientScope, type MailRequest } from "@thunder-mcp/protocol";
import type { Plan } from "../operations/plan";
import type { MailAPI } from "./api";
import {
  checkComposer, checkRecipients, getAccount, replyRecipient,
  type ComposeAPI, type Details, type Guard, type Identity,
} from "./compose-api";
import { resolveRef, type Handles, type Reference } from "./refs";

type Draft = Extract<MailRequest, { method: "draft.request" | "reply.request" }>;
type Send = Extract<MailRequest, { method: "send.request" }>;
interface Saved {
  tabId: number;
  sender: { accountName: string; identity: Identity };
  snapshot: string;
  expires: number;
}

function key(scope: ClientScope, operationId: string) {
  return JSON.stringify([scope.clientId, scope.accountIds && [...scope.accountIds].sort(), operationId]);
}

function assertSame(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new MailError("STALE_REF");
}

export function createComposer(mail: MailAPI, refs: Handles<Reference>) {
  const api = mail as unknown as ComposeAPI;
  const saved = new Map<string, Saved>();
  let disposed = false;
  function active() {
    if (disposed) throw new MailError("CANCELLED");
  }

  async function authorize(scope: ClientScope, accountId: string, id: string, send: boolean) {
    const permissions = ["compose", "compose.save"];
    if (send) permissions.push("compose.send");
    if (!await api.permissions?.contains({ permissions })) throw new MailError("FORBIDDEN");
    const { accountName, identities } = await getAccount(api, scope, accountId);
    const identity = identities.find(value => value.id === id);
    if (!identity) throw new MailError("FORBIDDEN");
    active();
    return { accountName, identity };
  }

  async function proposal(request: Draft) {
    const original = request.method === "reply.request"
      ? await resolveRef(mail, refs, request, request.params.ref) : undefined;
    const accountId = request.method === "draft.request" ? request.params.accountId : original!.accountId;
    const sender = await authorize(request, accountId, request.params.identityId, false);
    const reply = original && await replyRecipient(api, original.header);
    const fields = request.method === "draft.request" ? {
      to: request.params.to, cc: request.params.cc ?? [], subject: request.params.subject,
    } : {
      to: [reply!.recipient], cc: [], subject: "Re: " + original!.header.subject,
    };
    return {
      sender, fields, replyTo: reply?.replyTo,
      body: request.params.body.replace(/\r\n?/g, "\n"),
      original: original && {
        id: original.header.id, folderId: original.folderId,
        author: original.header.author, subject: original.header.subject,
        date: original.header.date.toISOString(), path: original.header.folder!.path,
      },
    };
  }

  async function draftPlan(request: Draft): Promise<Plan> {
    const approved = await proposal(request);
    const { sender, fields, body, original, replyTo } = approved;
    const replyHeader = replyTo ? "Reply-To: " + replyTo + "\n" : "";
    const { identity } = sender;
    const token = key(request, request.params.operationId);
    const validate = async () => {
      assertSame(await proposal(request), approved);
      active();
    };
    return {
      preview: {
        kind: original ? "reply" : "draft", accountName: sender.accountName,
        folderName: original?.path ?? "", destinationName: "草稿",
        messages: original ? [{ author: original.author, subject: original.subject, date: original.date }] : [],
        compose: { from: identity.email, ...fields, body },
        details: replyHeader +
          (original ? "仅回复上述收件人，保留 Thunderbird 的原文引用和签名。" : "保留 Thunderbird 的签名。"),
        detailsEn: replyHeader +
          (original ? "The reply goes only to the listed recipients. Thunderbird keeps the quoted message and signature."
            : "Thunderbird keeps your signature."),
      },
      locks: [original ? JSON.stringify([identity.accountId, original.folderId, original.id]) : token],
      validate,
      async run(_index, stopped) {
        try { await validate(); } catch { return "not_attempted"; }
        if (stopped?.()) return "not_attempted";
        const options = { identityId: identity.id, isPlainText: true } as const;
        const compose = api.compose;
        const tab = original ? await compose.beginReply(original.id, "replyToSender", options)
          : await compose.beginNew({ ...options, ...fields });
        const tabId = tab.id;
        if (!Number.isSafeInteger(tabId)) return "failed";
        const native = await compose.getComposeDetails(tabId);
        if (native.isModified !== false) return "failed";
        await checkRecipients(api, native, identity, fields.to, fields.cc);
        await checkComposer(api, tabId, native);
        if (native.type !== (original ? "reply" : "new") || native.relatedMessageId !== original?.id ||
            native.subject !== fields.subject) return "failed";

        // beginReply creates the native threaded reply including quotation and
        // signature. Only prepend the requested text, keeping all native content.
        const plainTextBody = body + (native.plainTextBody ? "\n\n" + native.plainTextBody : "");
        // The window is visible while Thunderbird resolves recipients, checks
        // permissions, and lists attachments. Re-read just before each write.
        assertSame(await compose.getComposeDetails(tabId), native);
        active();
        if (stopped?.()) return "not_attempted";
        await compose.setComposeDetails(tabId, { plainTextBody });
        const before = await compose.getComposeDetails(tabId);
        if (before.plainTextBody !== plainTextBody || before.subject !== fields.subject ||
            before.type !== native.type || before.relatedMessageId !== native.relatedMessageId) return "failed";
        await checkRecipients(api, before, identity, fields.to, fields.cc);
        await validate();
        await checkComposer(api, tabId, before);

        assertSame(await compose.getComposeDetails(tabId), before);
        active();
        if (stopped?.()) return "not_attempted";
        const result = await compose.saveMessage(tabId, { mode: "draft" });
        if (result.mode !== "draft" || result.messages.length !== 1) return "unknown";
        const after = await compose.getComposeDetails(tabId);
        await checkComposer(api, tabId, after);
        // Saving resets the editor's modified flag but must not change content.
        assertSame({ ...after, isModified: false }, { ...before, isModified: false });
        active();
        if (saved.size >= 32) saved.delete(saved.keys().next().value!);
        saved.set(token, { tabId, sender, snapshot: JSON.stringify(after), expires: Date.now() + 30 * 60_000 });
        return "drafted";
      },
    };
  }

  async function sendPlan(request: Send): Promise<Plan> {
    const token = key(request, request.params.draftOperationId);
    const draft = saved.get(token);
    if (!draft) throw new MailError("STALE_REF");
    const { tabId, sender, snapshot, expires } = draft;
    async function checkSender() {
      const { accountId, id } = sender.identity;
      assertSame(await authorize(request, accountId, id, true), sender);
    }
    async function inspect(details?: Details) {
      const actual = details ?? await api.compose.getComposeDetails(tabId);
      await checkComposer(api, tabId, actual);
      active();
      if (Date.now() >= expires || JSON.stringify(actual) !== snapshot) throw new MailError("STALE_REF");
      return actual;
    }
    async function verify() {
      if (saved.get(token) !== draft) throw new MailError("STALE_REF");
      await checkSender();
      const details = await inspect().catch(error => {
        saved.delete(token);
        throw error instanceof MailError ? error : new MailError("STALE_REF");
      });
      if (saved.get(token) !== draft) throw new MailError("STALE_REF");
      return details;
    }
    const { from, to, cc, subject, plainTextBody } = await verify();
    return {
      preview: {
        kind: "send", accountName: sender.accountName, folderName: "草稿", destinationName: "",
        messages: [], compose: { from, to, cc, subject, body: plainTextBody },
        details: "确认后立即发送这封邮件。发送结果不确定时请先在 Thunderbird 中核实。",
        detailsEn: "Approval sends this message immediately. If you’re unsure whether it was sent, check Thunderbird before retrying.",
      },
      locks: [JSON.stringify(["compose", tabId])],
      async validate() { await verify(); },
      async run(_index, stopped) {
        try { await verify(); } catch { return "not_attempted"; }
        if (stopped?.()) return "not_attempted";
        // Consume before dispatch. A rejection, disconnect, or ambiguous SMTP
        // outcome must never let another operation send this draft again.
        if (!saved.delete(token)) return "not_attempted";
        const compose = api.compose;
        let checked = false;
        let allowed = false;
        const guard: Guard = (tab, details) => {
          if (tab.id !== tabId) return;
          if (checked) return Promise.resolve({ cancel: true });
          checked = true;
          // Thunderbird holds the composer locked while this listener runs.
          return checkSender().then(() => inspect(details)).then(() => {
            if (stopped?.()) return { cancel: true };
            allowed = true;
            return { cancel: false };
          }, () => ({ cancel: true }));
        };
        compose.onBeforeSend.addListener(guard);
        try {
          const result = await compose.sendMessage(tabId, { mode: "sendNow" });
          return result.mode === "sendNow" && allowed ? "sent" : "unknown";
        } catch {
          return checked && !allowed ? "failed" : "unknown";
        } finally {
          compose.onBeforeSend.removeListener(guard);
        }
      },
    };
  }

  return {
    async listIdentities(scope: ClientScope, accountId: string) {
      const { identities } = await getAccount(api, scope, accountId);
      return { identities };
    },
    async prepare(request: Draft | Send) {
      active();
      return request.method === "send.request" ? sendPlan(request) : draftPlan(request);
    },
    dispose() { disposed = true; saved.clear(); },
  };
}
