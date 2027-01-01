import {
  MAX_TRASH_MESSAGES, MailError, type ClientScope, type ItemResult, type MailRequest,
} from "@thunder-mcp/protocol";
import type { Plan } from "../operations/plan";
import { allows, requireFolder } from "./accounts";
import type { DeleteListener, Header, MailAPI, MessagePage } from "./api";
import { messageLock, prepareBatch, previewMessage } from "./batch";
import { clip, physical, snapshot } from "./messages";
import type { Handles, Reference } from "./refs";

async function requireDelete(api: MailAPI) {
  if (!api.messages.delete || !api.messages.onDeleted ||
      !await api.permissions?.contains({ permissions: ["messagesDelete"] })) {
    throw new MailError("FORBIDDEN");
  }
}

async function deletableFolder(api: MailAPI, scope: ClientScope, accountId: string, folderId: string) {
  const folder = await requireFolder(api, scope, accountId, folderId);
  if (!(await api.folders.getFolderCapabilities?.(folderId))?.canDeleteMessages) {
    throw new MailError("FORBIDDEN");
  }
  return folder;
}

// Both messages.list and onDeleted may return a paginated MessageList.
async function visitList(
  api: MailAPI, page: MessagePage, signal: AbortSignal, visit: (header: Header) => void,
) {
  try {
    for (;;) {
      if (signal.aborted) throw new MailError("CANCELLED");
      for (const header of page.messages) visit(header);
      if (!page.id) return;
      page = await api.messages.continueList(page.id);
    }
  } finally {
    if (page.id) await api.messages.abortList(page.id).catch(() => {});
  }
}

/** A resolved API call alone does not establish which messages were deleted. */
export async function deleteVerified(
  api: MailAPI, expected: ReadonlyMap<number, string>, timeoutMs = 15_000,
): Promise<ItemResult> {
  const { onDeleted } = api.messages;
  if (!onDeleted || !api.messages.delete || !expected.size) return "not_attempted";
  const remaining = new Map(expected);
  const stop = new AbortController();
  let confirm!: () => void;
  const evidence = new Promise<void>(resolve => { confirm = resolve; });
  const listener: DeleteListener = (page) => {
    void visitList(api, page, stop.signal, header => {
      if (remaining.has(header.id) && !header.external && remaining.get(header.id) === snapshot(header)) {
        remaining.delete(header.id);
        if (!remaining.size) confirm();
      }
    }).catch(() => {}); // Incomplete evidence times out as unknown.
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    onDeleted.addListener(listener);
    const issued = api.messages.delete([...expected.keys()], { deletePermanently: true, isUserAction: true });
    const deadline = new Promise<"unknown">(resolve => {
      timer = setTimeout(() => resolve("unknown"), timeoutMs);
    });
    return await Promise.race([Promise.all([issued, evidence]).then(() => "deleted" as const), deadline]);
  } catch {
    // A rejected request may still have removed some messages. Never retry it.
    return "unknown";
  } finally {
    stop.abort();
    clearTimeout(timer);
    onDeleted.removeListener(listener);
  }
}

export async function prepareDelete(
  api: MailAPI, refs: Handles<Reference>, req: Extract<MailRequest, { method: "delete.request" }>,
  session: AbortSignal,
): Promise<Plan> {
  await requireDelete(api);
  const keys = [...req.params.refs];
  const batch = await prepareBatch(api, refs, req, keys);
  async function checkSource() {
    const folder = await deletableFolder(api, req, batch.accountId, batch.folderId);
    if (folder.path !== batch.preview.folderName) throw new MailError("STALE_REF");
    await requireDelete(api);
  }
  await checkSource();
  return {
    preview: { ...batch.preview, kind: "delete", destinationName: "",
      details: "账户 ID 为 " + batch.accountId, detailsEn: "Account ID: " + batch.accountId },
    locks: batch.locks,
    async validate() {
      await checkSource();
      await batch.validate();
    },
    async run(index, stopped) {
      let header: Header;
      try {
        await checkSource();
        header = await batch.current(index);
        await requireDelete(api);
        if (session.aborted || stopped?.() || !refs.get(req, keys[index]!)) return "not_attempted";
      } catch {
        return "not_attempted";
      }
      const result = await deleteVerified(api, new Map([[header.id, snapshot(header)]]));
      if (result === "deleted") refs.remove(keys[index]!);
      return result;
    },
  };
}

async function trashSource(api: MailAPI, scope: ClientScope, accountId: string) {
  if (!allows(scope, accountId)) throw new MailError("FORBIDDEN");
  await requireDelete(api);
  const account = await api.accounts.get(accountId, false);
  if (!account || account.id !== accountId) throw new MailError("NOT_FOUND");
  const folders = await api.folders.query({ accountId, specialUse: ["trash"] });
  const candidates = folders.filter(f => physical(f, accountId) && f.specialUse?.includes("trash"));
  const folderId = candidates[0]?.id;
  if (!folderId) throw new MailError("NOT_FOUND");
  if (candidates.length !== 1) throw new MailError("FORBIDDEN");
  const folder = await deletableFolder(api, scope, accountId, folderId);
  if (!folder.specialUse?.includes("trash")) throw new MailError("FORBIDDEN");
  return { accountName: clip(account.name), folderName: folder.path, folderId };
}

export async function prepareEmptyTrash(
  api: MailAPI, req: Extract<MailRequest, { method: "emptyTrash.request" }>,
  session: AbortSignal, signal: AbortSignal,
): Promise<Plan> {
  const { accountId } = req.params;
  const { accountName, folderId, folderName } = await trashSource(api, req, accountId);
  if (!api.messages.list) throw new MailError("FORBIDDEN");
  const expected = new Map<number, string>();
  const messages: Plan["preview"]["messages"] = [];
  const checkHeader = (header: Header) => {
    if (header.external || !physical(header.folder, accountId) || header.folder.id !== folderId) {
      throw new MailError("FORBIDDEN");
    }
  };
  await visitList(api, await api.messages.list(folderId), AbortSignal.any([signal, session]), header => {
    checkHeader(header);
    if (expected.has(header.id)) throw new MailError("STALE_REF");
    if (expected.size >= MAX_TRASH_MESSAGES) throw new MailError("TOO_LARGE");
    expected.set(header.id, snapshot(header));
    if (messages.length < 20) messages.push(previewMessage(header));
  });

  async function validate() {
    const source = await trashSource(api, req, accountId);
    if (source.accountName !== accountName || source.folderName !== folderName || source.folderId !== folderId) {
      throw new MailError("STALE_REF");
    }
  }

  return {
    preview: { kind: "emptyTrash", accountName, folderName, destinationName: "", messages, total: expected.size,
      details: "账户 ID 为 " + accountId + "。仅删除申请时直接位于垃圾箱中的邮件，不含子文件夹和后来移入的邮件。",
      detailsEn: "Account ID: " + accountId + ". Only messages directly in Trash when the request was made will be deleted. " +
        "Messages in subfolders and later arrivals are excluded." },
    locks: Array.from(expected.keys(), id => messageLock(accountId, folderId, id)),
    validate,
    async run(_index, stopped) {
      try {
        // Validate the entire snapshot immediately before the one irreversible call.
        // Later arrivals never extend the approved set, even on a new list page.
        const pending = new Set(expected.keys());
        await visitList(api, await api.messages.list!(folderId), session, header => {
          checkHeader(header);
          if (!expected.has(header.id)) return;
          if (snapshot(header) !== expected.get(header.id) || !pending.delete(header.id)) {
            throw new MailError("STALE_REF");
          }
        });
        if (pending.size) return "not_attempted";
        await validate();
        await requireDelete(api);
        if (session.aborted || stopped?.()) return "not_attempted";
      } catch {
        return "not_attempted";
      }
      return deleteVerified(api, expected);
    },
  };
}
