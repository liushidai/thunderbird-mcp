import { MailError, type ClientScope } from "@thunder-mcp/protocol";
import { requireFolder } from "./accounts";
import type { Header, MailAPI } from "./api";
import { clip, snapshot } from "./messages";
import { Handles, resolveRef, type Reference } from "./refs";

export function messageLock(accountId: string, folderId: string, id: number) {
  return JSON.stringify([accountId, folderId, id]);
}

export function previewMessage(header: Header) {
  return { author: clip(header.author), subject: clip(header.subject), date: header.date.toISOString() };
}

/** Resolve a fixed set once for review. Never run a fresh search on approval. */
export async function prepareBatch(
  api: MailAPI, refs: Handles<Reference>, scope: ClientScope, input: string[],
) {
  if (input.length < 1 || input.length > 20) throw new MailError("INVALID_ARGUMENT");
  const keys = [...input];
  const selected = await Promise.all(keys.map((key) => resolveRef(api, refs, scope, key)));
  const { accountId, folderId } = selected[0]!;
  if (selected.some((item) => item.accountId !== accountId || item.folderId !== folderId)) {
    throw new MailError("INVALID_ARGUMENT");
  }
  const locks = selected.map(({ header }) => messageLock(accountId, folderId, header.id));
  // Distinct references can represent the same message. Keep receipt indices unambiguous.
  if (new Set(locks).size !== locks.length) throw new MailError("INVALID_ARGUMENT");

  const account = await api.accounts.get(accountId, false);
  if (!account || account.id !== accountId) throw new MailError("NOT_FOUND");
  const source = await requireFolder(api, scope, accountId, folderId);
  const snapshots = selected.map(({ header }) => snapshot(header));
  const preview = {
    accountName: clip(account.name), folderName: source.path,
    messages: selected.map(({ header }) => previewMessage(header)),
  };

  async function current(index: number) {
    const key = keys[index];
    if (!key) throw new MailError("INVALID_ARGUMENT");
    const { header } = await resolveRef(api, refs, scope, key);
    if (snapshot(header) !== snapshots[index] || !refs.get(scope, key)) throw new MailError("STALE_REF");
    return header;
  }

  async function validate() {
    const now = await api.accounts.get(accountId, false);
    if (!now || now.id !== accountId || clip(now.name) !== preview.accountName) {
      throw new MailError("STALE_REF");
    }
    return Promise.all(keys.map((_, index) => current(index)));
  }

  const states = selected.map(({ header }) => ({
    read: header.read, tags: header.tags ? [...header.tags] : undefined,
  }));
  return { accountId, folderId, locks, preview, states, current, validate };
}
