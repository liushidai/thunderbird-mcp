import { MailError, type MailParams, type MessageSummary } from "@thunder-mcp/protocol";
import type { Folder, Header, MailAPI, Query } from "./api";

export type Search = MailParams<"messages.search">;

export function physical(folder: Folder | undefined, accountId: string): folder is Folder & { id: string } {
  return !!folder?.id && folder.accountId === accountId && !folder.isRoot && !folder.isTag &&
    !folder.isUnified && !folder.isVirtual && folder.path !== "/";
}

export function queryOptions(params: Search): Query {
  const { accountId, folderId, query, subject, from, unread, fromDate, toDate } = params;
  const options: Query = {
    accountId, folderId, includeSubFolders: false, messagesPerPage: params.limit ?? 20,
    // Request the handle before the first page so a slow query can be aborted.
    returnMessageListId: true,
  };
  if (query) options.fullText = query;
  if (subject) options.subject = subject;
  if (from) options.author = from;
  if (unread !== undefined) options.unread = unread;
  if (fromDate) options.fromDate = new Date(fromDate + "T00:00:00.000Z");
  if (toDate) options.toDate = new Date(toDate + "T23:59:59.999Z");
  return options;
}

// Never split a surrogate pair when limiting the size of untrusted message text.
export function clip(value: string, limit = 1024): string {
  if (value.length <= limit) return value;
  const last = value.charCodeAt(limit - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit);
}

export function summary(header: Header, ref: string, accountId: string, folderId: string): MessageSummary {
  return {
    ref, accountId, folderId,
    subject: clip(header.subject),
    author: clip(header.author),
    recipients: header.recipients.slice(0, 50).map((recipient) => clip(recipient)),
    date: header.date.toISOString(),
    read: header.read ?? false,
    flagged: header.flagged,
    tags: header.tags ?? [],
  };
}

// The numeric id alone is ephemeral. Bind it to location and message identity,
// ignoring mutable flags (reading or starring a message does not replace it).
export function snapshot(header: Header) {
  return JSON.stringify([
    header.id, header.folder?.accountId, header.folder?.id, header.headerMessageId,
    header.date.getTime(), header.size, header.author, header.subject,
  ]);
}

export async function readBody(api: MailAPI, id: number, limit: number, check: () => void) {
  const [parts, attachments] = await Promise.all([
    api.messages.listInlineTextParts(id), api.messages.listAttachments(id),
  ]);
  check();
  if (attachments.length > 500) throw new MailError("TOO_LARGE");

  // Prefer the plain alternative. Do not inject email HTML into a document.
  const plain = parts.filter((p) => p.contentType === "text/plain" && p.content.trim());
  const chosen = plain.length ? plain : parts.filter((p) => p.contentType === "text/html");
  const characters: string[] = [];
  let truncated = false;
  partsLoop: for (const part of chosen) {
    const text = plain.length ? part.content : await api.messengerUtilities.convertToPlainText(part.content);
    check();
    if (!text) continue;
    // Iterate code points, including emoji, without expanding an entire large message.
    for (const character of (characters.length ? "\n\n" : "") + text) {
      if (characters.length === limit) {
        truncated = true;
        break partsLoop;
      }
      characters.push(character);
    }
  }
  return {
    body: characters.join(""), truncated,
    attachments: attachments.map(({ name, contentType, size }) => ({
      name: clip(name), contentType: clip(contentType, 256), size: Math.max(0, size),
    })),
  };
}
