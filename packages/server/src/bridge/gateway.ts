import { MailError, type ClientFrame, type MailRequest, type MailResult, type ServerFrame } from "@thunder-mcp/protocol";

type Reply = Extract<ClientFrame, { type: "result" | "error" }>;
type Pending = { receive: (frame: Reply) => void; fail: (err: MailError) => void };

// Request IDs are local to this connection. Upstream JSON-RPC IDs can collide.
export class Gateway {
  private pending = new Map<string, Pending>();

  constructor(private readonly send: (frame: ServerFrame) => void, private readonly timeoutMs = 20_000) {}

  request(request: MailRequest, signal: AbortSignal) {
    if (signal.aborted) throw new MailError("CANCELLED");
    if (this.pending.size >= 16) throw new MailError("BUSY");
    const { requestId, method } = request;
    return new Promise<MailResult>((resolve, reject) => {
      const cancel = (code: "CANCELLED" | "TIMEOUT") => {
        if (!this.pending.has(requestId)) return;
        fail(new MailError(code));
        try { this.send({ type: "cancel", requestId }); } catch { /* connection lost */ }
      };
      const abort = () => cancel("CANCELLED");
      const timer = setTimeout(() => cancel("TIMEOUT"), this.timeoutMs);
      const clear = () => {
        this.pending.delete(requestId);
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      };
      const fail = (err: MailError) => { clear(); reject(err); };
      this.pending.set(requestId, {
        receive: (frame) => {
          if (frame.type === "error") return fail(new MailError(frame.code));
          if (frame.method !== method) return fail(new MailError("MAIL_ERROR"));
          clear();
          resolve(frame.result);
        },
        fail,
      });
      signal.addEventListener("abort", abort, { once: true });
      try { this.send(request); } catch (error) {
        fail(error instanceof MailError ? error : new MailError("BRIDGE_OFFLINE"));
      }
    });
  }

  receive(frame: Reply) {
    this.pending.get(frame.requestId)?.receive(frame);
  }

  close() {
    for (const entry of this.pending.values()) entry.fail(new MailError("BRIDGE_OFFLINE"));
  }
}
