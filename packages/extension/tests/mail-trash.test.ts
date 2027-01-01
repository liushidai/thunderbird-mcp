import { expect, test } from "bun:test";
import type { MailRequest } from "@thunder-mcp/protocol";
import type { Folder, Header, MailAPI, MoveListener } from "../src/mail/api";
import { snapshot } from "../src/mail/messages";
import { moveVerified } from "../src/mail/move";
import { listTags, prepareChange } from "../src/mail/changes";
import { Handles, type Reference } from "../src/mail/refs";
import { prepareTrash } from "../src/mail/trash";

const account = { id: "A", name: "Sample account", type: "none" };
const inbox = { accountId: "A", id: "A/in", path: "/In", name: "In", specialUse: ["inbox"] };
const trash = { accountId: "A", id: "A/trash", path: "/Deleted", name: "Deleted", specialUse: ["trash"] };
const scope = { clientId: "test", accountIds: ["A"] };

function events() {
  const listeners = new Set<MoveListener>();
  return {
    addListener: (listener: MoveListener) => listeners.add(listener),
    removeListener: (listener: MoveListener) => listeners.delete(listener),
    size: () => listeners.size,
    emit: (src: Header, dst: Header) => {
      for (const listener of listeners) listener({ id: null, messages: [src] }, { id: null, messages: [dst] });
    },
  };
}

function fixture() {
  const access = { enabled: true, canDeleteMessages: true, canAddMessages: true };
  const messages = new Map<number, Header>();
  const refs = new Handles<Reference>(100);
  const folders: Folder[] = [inbox, trash];
  const moved = events();
  const copied = events();
  const calls: number[] = [];
  const api: MailAPI = {
    permissions: { contains: async () => access.enabled },
    accounts: { list: async () => [account], get: async () => account },
    folders: {
      get: async (id) => folders.find((folder) => folder.id === id)!,
      getParentFolders: async () => [],
      query: async () => folders,
      getFolderCapabilities: async () => access,
    },
    messages: {
      query: async () => "unused", continueList: async () => ({ id: null, messages: [] }),
      abortList: async () => {}, listInlineTextParts: async () => [], listAttachments: async () => [],
      get: async (id) => {
        const header = messages.get(id);
        if (!header) throw new Error("Message not found: " + id + ".");
        return header;
      },
      onMoved: moved,
      onCopied: copied,
      listTags: async () => [
        { key: "urgent", tag: "Urgent", color: "#FF0000", ordinal: "1" },
        { key: "later", tag: "Later", color: "#FFFFFF" },
        { key: "keep", tag: "Keep", color: "#000000" },
      ],
      update: async (id, changes) => {
        calls.push(id);
        Object.assign(messages.get(id)!, changes);
      },
      move: async ([id], dest, options) => {
        calls.push(id!);
        if (!options.isUserAction) throw new Error("Unexpected move");
        const src = messages.get(id!)!;
        const dst = { ...src, id: src.id + 100, folder: folders.find((f) => f.id === dest)! };
        messages.set(dst.id, dst);
        messages.delete(src.id);
        moved.emit(src, dst);
      },
    },
    messengerUtilities: { convertToPlainText: async () => "" },
  };
  function add(id: number, folder = inbox) {
    const header = {
      id, folder, subject: "Meeting " + id, date: new Date("2026-11-01"), size: 123,
      headerMessageId: "id-" + id, author: "Author", recipients: ["Reader"], flagged: false,
      read: false, tags: ["keep", "later"],
    };
    messages.set(id, header);
    return refs.add(scope, { accountId: folder.accountId, folderId: folder.id, id, snapshot: snapshot(header) });
  }
  function plan(...items: string[]) {
    const request: Extract<MailRequest, { method: "trash.request" }> = {
      ...scope, type: "request", method: "trash.request", requestId: crypto.randomUUID(),
      params: { operationId: crypto.randomUUID(), refs: items },
    };
    return prepareTrash(api, refs, request);
  }
  const base = { type: "request" as const, requestId: crypto.randomUUID(), ...scope };
  const params = (...items: string[]) => ({ operationId: crypto.randomUUID(), refs: items });
  const move = (ref: string, folderId: string) => prepareChange(api, refs, {
    ...base, method: "move.request", params: { ...params(ref), folderId },
  });
  const archive = (ref: string) => prepareChange(api, refs, {
    ...base, method: "archive.request", params: params(ref),
  });
  const mark = (ref: string, read: boolean) => prepareChange(api, refs, {
    ...base, method: "mark.request", params: { ...params(ref), read },
  });
  const tags = (ref: string, add: string[], remove: string[]) => prepareChange(api, refs, {
    ...base, method: "tags.request", params: { ...params(ref), add, remove },
  });
  return { api, access, add, refs, messages, moved, copied, folders, calls, plan, move, archive, mark, tags };
}

test("a prepared batch does not move until run; a verified move consumes only the moved ref", async () => {
  const { plan, add, refs, calls, moved, copied } = fixture();
  const first = add(1);
  const second = add(2);
  const batch = await plan(first, second);
  expect(batch.preview.kind).toBe("trash");
  expect(batch.preview.destinationName).toBe("/Deleted");
  expect(batch.locks).toEqual([JSON.stringify(["A", inbox.id, 1]), JSON.stringify(["A", inbox.id, 2])]);
  expect(batch.preview.messages.map((item) => item.subject)).toEqual(["Meeting 1", "Meeting 2"]);
  await batch.validate();
  expect(calls).toBeEmpty();
  expect(await batch.run(0)).toBe("moved");
  expect(refs.get(scope, first)).toBeUndefined();
  expect(refs.get(scope, second)).toBeDefined();
  expect(await batch.run(0)).toBe("not_attempted");
  expect(calls).toEqual([1]);
  expect(moved.size() + copied.size()).toBe(0);
});

test("reject duplicate ids, mixed folders, out-of-scope accounts and messages already in trash", async () => {
  const { add, plan, calls } = fixture();
  await expect(plan(add(1), add(1))).rejects.toThrow("INVALID_ARGUMENT");
  await expect(plan(add(2), add(3, trash))).rejects.toThrow("INVALID_ARGUMENT");
  await expect(plan(add(4, trash))).rejects.toThrow("FORBIDDEN");
  await expect(plan(add(5, { ...inbox, accountId: "B" }))).rejects.toThrow("FORBIDDEN");
  expect(calls).toBeEmpty();
});

test("restoring review during the last header lookup prevents a native move to Trash", async () => {
  const f = fixture();
  const plan = await f.plan(f.add(1));
  let stopped = false;
  const get = f.api.messages.get;
  f.api.messages.get = async id => { stopped = true; return get(id); };
  expect(await plan.run(0, () => stopped)).toBe("not_attempted");
  expect(stopped).toBe(true);
  expect(f.calls).toBeEmpty();
});

test("restoring approval while reading the latest header blocks mark and tag writes", async () => {
  for (const kind of ["mark", "tags"]) {
    const f = fixture();
    const ref = f.add(1);
    const plan = await (kind === "mark" ? f.mark(ref, true) : f.tags(ref, ["urgent"], ["later"]));
    await plan.validate();
    const get = f.api.messages.get;
    let stopped = false;
    f.api.messages.get = async id => {
      const header = await get(id);
      stopped = true;
      return header;
    };
    expect(await plan.run(0, () => stopped)).toBe("not_attempted");
    expect(stopped).toBe(true);
    expect(f.calls).toBeEmpty();
    expect(f.messages.get(1)).toMatchObject({ read: false, tags: ["keep", "later"] });
  }
});

test("reject missing permissions, non-removable sources and unavailable or ambiguous trash", async () => {
  const { add, plan, access, folders, calls } = fixture();
  const ref = add(1);
  for (const key of ["enabled", "canDeleteMessages", "canAddMessages"] as const) {
    access[key] = false;
    await expect(plan(ref)).rejects.toThrow("FORBIDDEN");
    access[key] = true;
  }
  folders.push({ ...trash, id: "A/other" });
  await expect(plan(ref)).rejects.toThrow("FORBIDDEN");
  folders.splice(1, 2, { ...trash, isVirtual: true }, { ...trash, accountId: "B" });
  await expect(plan(ref)).rejects.toThrow("NOT_FOUND");
  expect(calls).toBeEmpty();
});

test("revalidate the entire selection and re-check permission and destination for every item", async () => {
  const { plan, add, messages, folders, calls, access } = fixture();
  const batch = await plan(add(1), add(2));
  messages.get(2)!.subject = "Changed before approval";
  await expect(batch.validate()).rejects.toThrow("STALE_REF");
  const fresh = await plan(add(3));
  await fresh.validate();
  access.enabled = false;
  expect(await fresh.run(0)).toBe("not_attempted");
  access.enabled = true;
  folders[1] = { ...trash, id: "A/replacement" };
  expect(await fresh.run(0)).toBe("not_attempted");
  expect(calls).toBeEmpty();
});

test("a copy event with the original still present is not a successful move", async () => {
  const { api, add, plan, messages, copied } = fixture();
  api.messages.move = async () => {
    const src = messages.get(7)!;
    const dst = { ...src, id: 107, folder: trash };
    messages.set(dst.id, dst);
    copied.emit(src, dst);
  };
  const batch = await plan(add(7));
  await batch.validate();
  expect(await batch.run(0)).toBe("copied_only");
  expect(copied.size()).toBe(0);
});

test("unrelated events, partial evidence and a stalled move are unknown; listeners are removed", async () => {
  const { api, add, messages, moved, copied } = fixture();
  add(1);
  const src = messages.get(1)!;
  const dest = { ...src, id: 101, folder: trash };
  const verify = () => moveVerified(api, src, "A", trash.id, 25);
  api.messages.move = async () => moved.emit({ ...src, id: 2 }, dest);
  expect(await verify()).toBe("unknown");
  api.messages.move = async () => moved.emit(src, dest); // destination is missing
  expect(await verify()).toBe("unknown");
  api.messages.move = () => new Promise(() => {});
  expect(await verify()).toBe("unknown");
  expect(moved.size() + copied.size()).toBe(0);
});

test("normal moves cannot bypass trash review, cross accounts or use virtual folders", async () => {
  const { api, move, add, calls, folders } = fixture();
  const ref = add(1);
  folders.push(
    { ...inbox, id: "A/saved", path: "/Saved" },
    { ...inbox, id: "A/unified", isUnified: true },
    { ...inbox, id: "B/other", accountId: "B" },
  );
  await expect(move(ref, inbox.id)).rejects.toThrow("INVALID_ARGUMENT");
  await expect(move(ref, trash.id)).rejects.toThrow("FORBIDDEN");
  await expect(move(ref, "B/other")).rejects.toThrow("FORBIDDEN");
  await expect(move(ref, "A/unified")).rejects.toThrow("FORBIDDEN");
  api.folders.getParentFolders = async () => [trash];
  await expect(move(ref, "A/saved")).rejects.toThrow("FORBIDDEN");
  expect(calls).toBeEmpty();
});

test("move out of Trash; archive only to the unique writable archives folder", async () => {
  const { move, archive, add, folders, messages } = fixture();
  const restore = await move(add(1, trash), inbox.id);
  await restore.validate();
  expect(await restore.run(0)).toBe("moved");
  expect(messages.get(101)!.folder).toEqual(inbox);
  const ref = add(2);
  await expect(archive(ref)).rejects.toThrow("NOT_FOUND");
  folders.push({ ...inbox, id: "A/archive", path: "/Saved", specialUse: ["archives"] });
  const batch = await archive(ref);
  expect(batch.preview.destinationName).toBe("/Saved");
  await batch.validate();
  expect(await batch.run(0)).toBe("moved");
  expect(messages.get(102)!.folder?.id).toBe("A/archive");
  folders.push({ ...inbox, id: "A/other", path: "/Other", specialUse: ["archives"] });
  await expect(archive(add(3))).rejects.toThrow("NOT_FOUND");
});

test("mark changes read state only after approval and checks readback and revocation", async () => {
  const { api, add, access, mark, messages, calls } = fixture();
  const ref = add(1);
  const batch = await mark(ref, true);
  expect(batch.preview.details).toBe("标记为已读");
  await batch.validate();
  expect(calls).toBeEmpty();
  expect(await batch.run(0)).toBe("updated");
  expect(messages.get(1)!.read).toBe(true);
  expect(messages.get(1)!.tags).toEqual(["keep", "later"]);
  const undo = await mark(ref, false);
  await undo.validate();
  access.enabled = false;
  expect(await undo.run(0)).toBe("not_attempted");
  access.enabled = true;
  api.messages.update = async () => {};
  const silent = await mark(ref, false);
  await silent.validate();
  expect(await silent.run(0)).toBe("unknown");
});

test("tag actions preserve unrelated keys, validate names and reject conflicts or empty changes", async () => {
  const { api, add, tags, messages } = fixture();
  const ref = add(1);
  expect((await listTags(api)).tags[0]).toEqual({ key: "urgent", tag: "Urgent", color: "#FF0000" });
  await expect(tags(ref, ["unknown"], [])).rejects.toThrow("INVALID_ARGUMENT");
  await expect(tags(ref, ["urgent"], ["urgent"])).rejects.toThrow("INVALID_ARGUMENT");
  await expect(tags(ref, [], [])).rejects.toThrow("INVALID_ARGUMENT");
  const batch = await tags(ref, ["urgent"], ["later"]);
  expect(batch.preview.details).toContain("Urgent (urgent)");
  expect(batch.preview.details).toContain("Later (later)");
  await batch.validate();
  expect(await batch.run(0)).toBe("updated");
  expect(messages.get(1)!.tags).toEqual(["keep", "urgent"]);
  expect(messages.get(1)!.read).toBe(false);
});

test("stale label metadata and manual changes prevent a stale tag replacement", async () => {
  const { api, add, tags, messages, calls } = fixture();
  const ref = add(1);
  const batch = await tags(ref, ["urgent"], []);
  await batch.validate();
  messages.get(1)!.tags = ["later"];
  expect(await batch.run(0)).toBe("not_attempted");
  const rename = await tags(ref, ["urgent"], []);
  api.messages.listTags = async () => [{ key: "urgent", tag: "Renamed", color: "#FF0000" }];
  await expect(rename.validate()).rejects.toThrow("STALE_REF");
  expect(calls).toBeEmpty();
});
