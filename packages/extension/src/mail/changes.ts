import { MailError, type ItemResult, type MailRequest } from "@thunder-mcp/protocol";
import type { Plan } from "../operations/plan";
import type { Header, MailAPI, Update } from "./api";
import { prepareBatch } from "./batch";
import type { Handles, Reference } from "./refs";
import { prepareMove, specialFolder } from "./trash";

type Change = Extract<MailRequest, {
  method: "move.request" | "archive.request" | "tags.request" | "mark.request";
}>;

export async function listTags(api: MailAPI) {
  // MV2 exposes this read-only method under messagesRead. No tag administration.
  if (!api.messages.listTags) throw new MailError("FORBIDDEN");
  const tags = await api.messages.listTags();
  if (tags.length > 1000) throw new MailError("TOO_LARGE");
  return { tags: tags.map(({ key, tag, color }) => ({ key, tag, color })) };
}

async function requireUpdate(api: MailAPI) {
  if (!api.messages.update || !await api.permissions?.contains({ permissions: ["messagesUpdate"] })) {
    throw new MailError("FORBIDDEN");
  }
}

function sameTags(a: string[] | undefined, b: string[]) {
  return !!a && a.length === b.length && a.every((tag) => b.includes(tag));
}

function matches(header: Header, update: Update) {
  return "read" in update ? header.read === update.read : sameTags(header.tags, update.tags);
}

async function tagDetails(api: MailAPI, add: string[], remove: string[]) {
  const keys = [...add, ...remove];
  if (keys.length === 0 || new Set(keys).size !== keys.length) throw new MailError("INVALID_ARGUMENT");
  const { tags } = await listTags(api);
  const labels = new Map(tags.map(({ key, tag }) => [key, tag]));
  if (!keys.every((key) => labels.has(key))) throw new MailError("INVALID_ARGUMENT");
  const names = (items: string[]) => items.map((key) => labels.get(key) + " (" + key + ")");
  const added = names(add);
  const removed = names(remove);
  const describe = (addLabel: string, removeLabel: string, separator: string) => [
    added.length && addLabel + added.join(separator),
    removed.length && removeLabel + removed.join(separator),
  ].filter(Boolean).join("\n");
  return {
    details: describe("添加标签 ", "移除标签 ", "、"),
    detailsEn: describe("Add tags: ", "Remove tags: ", ", "),
  };
}

export async function prepareChange(
  api: MailAPI, refs: Handles<Reference>, req: Change,
): Promise<Plan> {
  const keys = [...req.params.refs];
  if (req.method === "move.request") {
    const { folderId } = req.params;
    return prepareMove(api, refs, req, keys, "move", async () => folderId);
  }
  if (req.method === "archive.request") {
    return prepareMove(api, refs, req, keys, "archive", (id) => specialFolder(api, id, "archives"));
  }

  await requireUpdate(api);
  const batch = await prepareBatch(api, refs, req, keys);
  const change: { read: boolean } | { add: string[]; remove: string[] } =
    req.method === "mark.request" ? { read: req.params.read } : {
    add: [...req.params.add], remove: [...req.params.remove],
  };
  const description = "read" in change ? {
    details: change.read ? "标记为已读" : "标记为未读",
    detailsEn: change.read ? "Mark as read" : "Mark as unread",
  } : await tagDetails(api, change.add, change.remove);

  const updates = batch.states.map<Update>((before) => {
    if ("read" in change) {
      if (before.read === undefined) throw new MailError("FORBIDDEN");
      return { read: change.read };
    }
    if (!before.tags) throw new MailError("FORBIDDEN");
    const tags = new Set(before.tags);
    for (const key of change.remove) tags.delete(key);
    for (const key of change.add) tags.add(key);
    return { tags: [...tags] };
  });

  async function recheck() {
    await requireUpdate(api);
    if ("add" in change) {
      const current = await tagDetails(api, change.add, change.remove);
      if (current.details !== description.details || current.detailsEn !== description.detailsEn) throw new MailError("STALE_REF");
    }
  }

  // messages.update replaces the complete list of tags. Stop instead of overwriting
  // any change the user or another extension made while the review tab was open.
  function ensureUnchanged(header: Header, index: number) {
    const before = batch.states[index]!;
    if ("read" in change ? header.read !== before.read : !sameTags(header.tags, before.tags!)) {
      throw new MailError("STALE_REF");
    }
  }

  return {
    preview: { ...batch.preview, kind: "read" in change ? "mark" : "tags", destinationName: "", ...description },
    locks: batch.locks,
    async validate() {
      await recheck();
      (await batch.validate()).forEach(ensureUnchanged);
    },
    async run(index, stopped): Promise<ItemResult> {
      let header: Header;
      try {
        await recheck();
        header = await batch.current(index);
        ensureUnchanged(header, index);
        if (stopped?.() || !refs.get(req, keys[index]!)) return "not_attempted";
      } catch {
        return "not_attempted";
      }
      const update = updates[index]!;
      if (matches(header, update)) return "updated";
      const apply = async (): Promise<ItemResult> => {
        await api.messages.update!(header.id, update);
        return matches(await batch.current(index), update) ? "updated" : "unknown";
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<"unknown">((resolve) => {
          timer = setTimeout(() => resolve("unknown"), 10_000);
        });
        return await Promise.race([apply(), timeout]);
      } catch {
        return "unknown";
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
