import { MailError, type ClientScope, type MailRequest, type MailResult } from "@thunder-mcp/protocol";
import { listAccounts, listFolders, requireFolder } from "./accounts";
import type { MailAPI } from "./api";
import { physical, queryOptions, readBody, snapshot, summary, type Search } from "./messages";
import { Handles, resolveRef, type Reference } from "./refs";
import { operations } from "../operations/manager";
import { prepareTrash } from "./trash";
import { prepareDelete, prepareEmptyTrash } from "./delete";
import { prepareChange, listTags } from "./changes";
import { AttachmentReader } from "./attachments";
import { createComposer } from "./compose";

export type { MailAPI } from "./api";

interface Cursor {
  listId: string;
  search: Search;
}

export function createMailSession(api: MailAPI = messenger) {
  const refs = new Handles<Reference>(1000);
  const files = new AttachmentReader(api, refs);
  let composer: ReturnType<typeof createComposer> | undefined;
  const session = new AbortController();
  const lists = new Set<string>();
  const cursors = new Handles<Cursor>(32, ({ listId }) => abortList(listId));
  let disposed = false;
  const timer = setInterval(() => {
    refs.clean();
    cursors.clean();
  }, 30_000);

  function abortList(id: string) {
    if (lists.delete(id)) void api.messages.abortList(id).catch(() => {});
  }

  function dispose() {
    session.abort();
    files.dispose();
    composer?.dispose();
    disposed = true;
    clearInterval(timer);
    refs.clean(true);
    cursors.clean(true);
    for (const id of lists) abortList(id);
  }

  async function search(scope: ClientScope, params: Search, signal: AbortSignal, check: () => void) {
    const { accountId, folderId, cursor } = params;
    if (params.fromDate && params.toDate && params.fromDate > params.toDate) {
      throw new MailError("INVALID_ARGUMENT");
    }
    await requireFolder(api, scope, accountId, folderId);
    check();

    let listId: string;
    let search = params;
    if (cursor) {
      const saved = cursors.get(scope, cursor);
      if (!saved) throw new MailError("STALE_CURSOR");
      for (const key of Object.keys(params) as (keyof Search)[]) {
        if (key !== "cursor" && params[key] !== undefined && params[key] !== saved.search[key]) {
          throw new MailError("INVALID_ARGUMENT");
        }
      }
      // Single use: two concurrent requests may not advance the same native list.
      cursors.remove(cursor, false);
      listId = saved.listId;
      search = saved.search;
    } else {
      listId = await api.messages.query(queryOptions(params));
      lists.add(listId);
    }

    const cancel = () => abortList(listId);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      check();
      const page = await api.messages.continueList(listId).catch(() => {
        throw new MailError(cursor ? "STALE_CURSOR" : "MAIL_ERROR");
      });
      if (page.id !== listId) {
        lists.delete(listId);
        if (page.id) {
          listId = page.id;
          lists.add(listId);
        }
      }
      check();
      if (page.messages.length > (search.limit ?? 20)) throw new MailError("TOO_LARGE");
      const messages = page.messages.map((header) => {
        if (header.external || !physical(header.folder, accountId) || header.folder.id !== folderId) {
          throw new MailError("FORBIDDEN");
        }
        const ref = refs.add(scope, { accountId, folderId, id: header.id, snapshot: snapshot(header) });
        return summary(header, ref, accountId, folderId);
      });
      const nextCursor = page.id ? cursors.add(scope, { listId: page.id, search }) : null;
      return { messages, nextCursor };
    } catch (err) {
      abortList(listId);
      check();
      throw err;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  async function execute(request: MailRequest, signal: AbortSignal): Promise<MailResult> {
    function check() {
      if (signal.aborted || disposed) throw new MailError("CANCELLED");
    }
    check();
    try {
      switch (request.method) {
        case "identities.list":
          composer ??= createComposer(api, refs);
          return await composer.listIdentities(request, request.params.accountId);
        case "draft.request":
        case "reply.request":
        case "send.request": {
          const handler = composer ??= createComposer(api, refs);
          return operations.request(request, () => handler.prepare(request), session.signal, signal);
        }
        case "attachments.chunk":
          return await files.read(request, check);
        case "tags.list":
          return await listTags(api);
        case "move.request":
        case "archive.request":
        case "mark.request":
        case "tags.request":
          return operations.request(request, () => prepareChange(api, refs, request), session.signal, signal);
        case "operations.get":
          return operations.get(request, request.params.operationId);
        case "trash.request":
          return operations.request(request, () => prepareTrash(api, refs, request), session.signal, signal);
        case "delete.request":
          return operations.request(request, () => prepareDelete(api, refs, request, session.signal), session.signal, signal);
        case "emptyTrash.request":
          return operations.request(request, () => prepareEmptyTrash(api, request, session.signal, signal), session.signal, signal);
        case "accounts.list": {
          const accounts = await listAccounts(api, request);
          check();
          return { accounts };
        }
        case "folders.list": {
          const folders = await listFolders(api, request, request.params.accountId);
          check();
          return { folders };
        }
        case "messages.search":
          return await search(request, request.params, signal, check);
        case "messages.read": {
          const { ref, maxChars = 20000 } = request.params;
          const { header, accountId, folderId } = await resolveRef(api, refs, request, ref);
          check();
          if (header.headersOnly) throw new MailError("MAIL_ERROR");
          const result = await readBody(api, header.id, maxChars, check);
          // Revalidate after async MIME reads in case the message moved in flight.
          const verified = await resolveRef(api, refs, request, ref);
          check();
          return { message: summary(verified.header, ref, accountId, folderId), ...result };
        }
      }
    } catch (err) {
      check();
      throw err instanceof MailError ? err : new MailError("MAIL_ERROR");
    }
  }

  return { execute, dispose };
}
