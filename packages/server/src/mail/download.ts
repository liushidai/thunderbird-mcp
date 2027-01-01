import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  CHUNK_SIZE, MAX_ATTACHMENT_BYTES, MailError, downloadInput, nonce, type ClientScope,
} from "@thunder-mcp/protocol";
import type { Bridge } from "../bridge/connection";
import { executeMail } from "./service";

function safeName(name: string) {
  const clean = name.split(/[\\/]/).pop()!.replace(/[^\p{L}\p{N}._ -]/gu, "_")
    .slice(0, 96).replace(/^[ .]+|[ .]+$/g, "") || "attachment";
  // Keep executable, shortcut and active document formats inert on disk.
  const suffix = /\.(?:txt|csv|pdf|png|jpe?g|webp|gif|zip|docx|xlsx|pptx)$/i.test(clean) ? "" : ".download";
  return crypto.randomUUID() + "-" + clean + suffix;
}

export async function downloadAttachment(bridge: Bridge, scope: ClientScope, params: unknown,
  signal: AbortSignal, directory: string) {
  const input = downloadInput.parse(params);
  const transfer = nonce();
  const chunks: Buffer[] = [];
  let offset = 0;
  let metadata: string | undefined;
  for (;;) {
    const data = await executeMail(bridge, scope, "attachments.chunk", { ...input, transfer, offset }, signal);
    if (!("base64" in data) || data.offset !== offset || data.size > MAX_ATTACHMENT_BYTES) {
      throw new MailError("MAIL_ERROR");
    }
    const { name, size, contentType, accountId } = data;
    if (scope.accountIds && !scope.accountIds.includes(accountId)) throw new MailError("FORBIDDEN");
    const identity = JSON.stringify([name, size, contentType, accountId]);
    if (metadata !== undefined && identity !== metadata) throw new MailError("STALE_REF");
    metadata = identity;
    const bytes = Buffer.from(data.base64, "base64");
    if (bytes.length !== Math.min(CHUNK_SIZE, size - offset)) throw new MailError("MAIL_ERROR");
    chunks.push(bytes);
    offset += bytes.length;
    if (offset < size) continue;
    if (signal.aborted) throw new MailError("CANCELLED");
    const folder = resolve(directory, "client-" + scope.clientId);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, safeName(name));
    await writeFile(path, Buffer.concat(chunks), { mode: 0o600, flag: "wx" });
    return { name, path, contentType, size };
  }
}
