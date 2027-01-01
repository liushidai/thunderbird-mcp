import {
  MAX_FRAME_BYTES, MailError, clientFrameSchema, mailErrorSchema,
  type MailErrorCode, type MailRequest, type MailResult,
} from "@thunder-mcp/protocol";

export interface MailSession {
  execute(request: MailRequest, signal: AbortSignal): Promise<MailResult>;
  dispose(): void;
}

const encoder = new TextEncoder();

// One dispatcher per authenticated socket. Cursors and references never cross connections.
export class MailDispatcher {
  private readonly pending = new Map<string, AbortController>();

  constructor(private readonly session: MailSession | undefined) {}

  cancel(requestId: string): void {
    this.pending.get(requestId)?.abort();
    this.pending.delete(requestId);
  }

  dispose(): void {
    for (const controller of this.pending.values()) controller.abort();
    this.pending.clear();
    this.session?.dispose();
  }

  async run(request: MailRequest): Promise<string | undefined> {
    const { requestId, method } = request;
    const error = (code: MailErrorCode) => JSON.stringify({ type: "error", requestId, code });
    if (!this.session) return error("MAIL_ERROR");
    if (this.pending.has(requestId)) throw new Error("Duplicate request ID");
    if (this.pending.size >= 16) return error("BUSY");

    const controller = new AbortController();
    this.pending.set(requestId, controller);
    try {
      const result = await this.session.execute(request, controller.signal);
      if (controller.signal.aborted) return;
      const frame = clientFrameSchema.safeParse({ type: "result", requestId, method, result });
      if (!frame.success) return error("MAIL_ERROR");
      const payload = JSON.stringify(frame.data);
      return encoder.encode(payload).byteLength > MAX_FRAME_BYTES ? error("TOO_LARGE") : payload;
    } catch (cause) {
      if (controller.signal.aborted) return;
      // Thunderbird errors can contain subjects, addresses, paths and message bodies.
      const known = cause instanceof MailError && mailErrorSchema.safeParse(cause.code);
      return error(known && known.success ? known.data : "MAIL_ERROR");
    } finally {
      if (this.pending.get(requestId) === controller) this.pending.delete(requestId);
    }
  }
}
