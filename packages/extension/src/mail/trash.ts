import { MailError, type ClientScope, type MailRequest } from "@thunder-mcp/protocol";
import type { Plan } from "../operations/plan";
import { requireFolder } from "./accounts";
import type { Header, MailAPI } from "./api";
import { prepareBatch } from "./batch";
import { physical } from "./messages";
import { moveVerified, requireMove } from "./move";
import type { Handles, Reference } from "./refs";

export async function specialFolder(api: MailAPI, accountId: string, specialUse: "trash" | "archives") {
  const folders = await api.folders.query({ accountId, specialUse: [specialUse] });
  const candidates = folders.filter((folder) =>
    physical(folder, accountId) && folder.specialUse?.includes(specialUse));
  if (!candidates.length) throw new MailError("NOT_FOUND");
  if (specialUse === "archives" && candidates.length !== 1) throw new MailError("NOT_FOUND");
  const writable: string[] = [];
  for (const folder of candidates) {
    if (folder.id && (await api.folders.getFolderCapabilities?.(folder.id))?.canAddMessages) {
      writable.push(folder.id);
    }
  }
  if (writable.length !== 1) throw new MailError(specialUse === "archives" ? "NOT_FOUND" : "FORBIDDEN");
  return writable[0]!;
}

export async function prepareMove(
  api: MailAPI, refs: Handles<Reference>, scope: ClientScope, input: string[],
  kind: "trash" | "archive" | "move", resolveTarget: (accountId: string) => Promise<string>,
): Promise<Plan> {
  await requireMove(api);
  const keys = [...input];
  const batch = await prepareBatch(api, refs, scope, keys);
  const { accountId, folderId } = batch;

  async function route() {
    const source = await requireFolder(api, scope, accountId, folderId);
    if (kind === "trash" && source.specialUse?.includes("trash")) throw new MailError("FORBIDDEN");
    if (source.path !== batch.preview.folderName) throw new MailError("STALE_REF");
    const id = await resolveTarget(accountId);
    if (id === folderId) throw new MailError("INVALID_ARGUMENT");
    const dest = await requireFolder(api, scope, accountId, id);
    if (kind === "trash" && !dest.specialUse?.includes("trash")) throw new MailError("FORBIDDEN");
    if (kind === "archive" && !dest.specialUse?.includes("archives")) throw new MailError("NOT_FOUND");
    if (kind !== "trash") {
      // Thunderbird folder paths are not reliable identifiers for ancestors.
      const parents = await api.folders.getParentFolders?.(id, false);
      if (!parents || [dest, ...parents].some((folder) => folder.specialUse?.includes("trash"))) {
        throw new MailError("FORBIDDEN");
      }
    }
    const from = await api.folders.getFolderCapabilities?.(folderId);
    const to = await api.folders.getFolderCapabilities?.(id);
    if (!from?.canDeleteMessages || !to?.canAddMessages) throw new MailError("FORBIDDEN");
    return { id, path: dest.path };
  }

  const target = await route();
  async function recheck() {
    await requireMove(api);
    const current = await route();
    if (current.id !== target.id || current.path !== target.path) throw new MailError("STALE_REF");
  }

  return {
    preview: { ...batch.preview, kind, destinationName: target.path },
    locks: batch.locks,
    async validate() {
      await recheck();
      await batch.validate();
    },
    async run(index, stopped) {
      let header: Header;
      try {
        await recheck();
        header = await batch.current(index);
        await requireMove(api);
        if (stopped?.() || !refs.get(scope, keys[index]!)) return "not_attempted";
      } catch {
        return "not_attempted";
      }
      const result = await moveVerified(api, header, accountId, target.id);
      if (result === "moved") refs.remove(keys[index]!);
      return result;
    },
  };
}

export function prepareTrash(
  api: MailAPI, refs: Handles<Reference>, req: Extract<MailRequest, { method: "trash.request" }>,
): Promise<Plan> {
  return prepareMove(api, refs, req, req.params.refs, "trash", (accountId) => specialFolder(api, accountId, "trash"));
}
