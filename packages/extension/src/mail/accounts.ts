import { MailError, type ClientScope } from "@thunder-mcp/protocol";
import type { MailAPI } from "./api";
import { clip, physical } from "./messages";

export function allows(scope: ClientScope, id: string) {
  return scope.accountIds === null || scope.accountIds.includes(id);
}

export async function listAccounts(api: MailAPI, scope: ClientScope) {
  const visible = (await api.accounts.list(false)).filter(({ id }) => allows(scope, id));
  if (visible.length > 500) throw new MailError("TOO_LARGE");
  return visible.map(({ id, name, type }) => ({ id, name: clip(name), type: clip(type) }));
}

export async function listFolders(api: MailAPI, scope: ClientScope, accountId: string) {
  if (!allows(scope, accountId)) throw new MailError("FORBIDDEN");
  if (!(await api.accounts.get(accountId, false))) throw new MailError("NOT_FOUND");
  const folders = await api.folders.query({ accountId });
  const visible = folders.flatMap((folder) => physical(folder, accountId) ? [{
    accountId, id: folder.id, name: clip(folder.name ?? folder.path),
    path: folder.path, specialUse: folder.specialUse ?? [],
  }] : []);
  if (visible.length > 10000) throw new MailError("TOO_LARGE");
  return visible;
}

export async function requireFolder(api: MailAPI, scope: ClientScope, accountId: string, folderId: string) {
  if (!allows(scope, accountId)) throw new MailError("FORBIDDEN");
  const folder = await api.folders.get(folderId, false).catch(() => undefined);
  if (!folder) throw new MailError("NOT_FOUND");
  if (!physical(folder, accountId) || folder.id !== folderId) throw new MailError("FORBIDDEN");
  return folder;
}
