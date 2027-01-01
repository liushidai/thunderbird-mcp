import { CHUNK_SIZE, MAX_ATTACHMENT_BYTES, MailError, type MailRequest } from "@thunder-mcp/protocol";
import type { MailAPI } from "./api";
import { resolveRef, type Handles, type Reference } from "./refs";
import { clip } from "./messages";

interface Transfer {
  file: File;
  name: string;
  contentType: string;
  offset: number;
  timer: ReturnType<typeof setTimeout>;
}

// The server chooses a fresh transfer ID. Never interpret a file path supplied by a caller.
export class AttachmentReader {
  private transfers = new Map<string, Transfer>();

  constructor(private api: MailAPI, private refs: Handles<Reference>) {}

  dispose() {
    for (const transfer of this.transfers.values()) clearTimeout(transfer.timer);
    this.transfers.clear();
  }

  async read(req: Extract<MailRequest, { method: "attachments.chunk" }>, check: () => void) {
    const { ref, index, offset, transfer } = req.params;
    const key = JSON.stringify([req.clientId, ref, index, transfer]);
    const { accountId, header } = await resolveRef(this.api, this.refs, req, ref);
    check();
    let active = this.transfers.get(key);
    if (offset === 0) {
      if (active || this.transfers.size >= 4) throw new MailError("BUSY");
      const attachment = (await this.api.messages.listAttachments(header.id))[index];
      if (!attachment?.partName || !this.api.messages.getAttachmentFile) throw new MailError("NOT_FOUND");
      if (attachment.contentType === "text/x-moz-deleted" || "url" in attachment ||
          "contentLocation" in attachment || "cloudFileUrl" in attachment) throw new MailError("FORBIDDEN");
      if (attachment.size > MAX_ATTACHMENT_BYTES) throw new MailError("TOO_LARGE");
      const file = await this.api.messages.getAttachmentFile(header.id, attachment.partName);
      check();
      if (file.size > MAX_ATTACHMENT_BYTES) throw new MailError("TOO_LARGE");
      if (this.transfers.size >= 4) throw new MailError("BUSY");
      active = { file, offset, name: clip(attachment.name), contentType: clip(attachment.contentType, 256),
        timer: setTimeout(() => this.transfers.delete(key), 60_000) };
      this.transfers.set(key, active);
    }
    if (!active || active.offset !== offset) throw new MailError("STALE_REF");
    const { file, name, contentType } = active;
    try {
      const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer());
      await resolveRef(this.api, this.refs, req, ref);
      check();
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      active.offset += bytes.length;
      return { accountId, name, contentType, size: file.size, offset, base64: btoa(binary) };
    } finally {
      if (active.offset === file.size || active.offset === offset) {
        clearTimeout(active.timer);
        this.transfers.delete(key);
      }
    }
  }
}
