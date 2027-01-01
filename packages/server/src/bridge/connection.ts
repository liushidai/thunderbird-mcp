import type { ServerWebSocket } from "bun";
import { z } from "zod";
import {
  PROTOCOL_VERSION, clientFrameSchema, makeProof, nonce, verifyProof, changesAccess,
  type AdminCommand, type AdminResult,
  type Hello, type ServerFrame, type MailRequest, MailError,
} from "@thunder-mcp/protocol";
import { version } from "../../package.json";
import type { OriginPin } from "../auth";
import { Gateway } from "./gateway";

export interface SocketData {
  origin: string;
  phase: "new" | "verifying" | "challenged" | "online" | "closed";
  hello?: Hello;
  serverNonce?: string;
  timer?: ReturnType<typeof setTimeout>;
  waitingForPong?: boolean;
  gateway?: Gateway;
}

type Socket = ServerWebSocket<SocketData>;

export interface BridgeTiming {
  handshakeMs: number;
  heartbeatMs: number;
  requestMs?: number;
}

function send(ws: Socket, frame: ServerFrame) {
  const text = JSON.stringify(frame);
  if (Buffer.byteLength(text) > 65536) throw new MailError("TOO_LARGE");
  if (!ws.send(text)) throw new MailError("BRIDGE_OFFLINE");
}

// MCP handlers only receive a revocable view of the mail connection.
export type Bridge = Pick<BridgeConnection, "status" | "request">;

export class BridgeConnection {
  private active?: Socket;
  private offlineReason: "BRIDGE_OFFLINE" | "VERSION_MISMATCH" = "BRIDGE_OFFLINE";

  constructor(
    private readonly pairingKey: string,
    private readonly pin: OriginPin,
    private readonly timing: BridgeTiming = { handshakeMs: 8000, heartbeatMs: 10000 },
    private readonly administer?: (command: AdminCommand) => AdminResult,
  ) {}

  status() {
    const hello = this.active?.data.hello;
    return {
      serverVersion: version,
      protocolVersion: PROTOCOL_VERSION,
      connected: !!hello,
      reason: hello ? null : this.offlineReason,
      extensionVersion: hello?.extensionVersion ?? null,
      thunderbirdVersion: hello?.thunderbirdVersion ?? null,
    };
  }

  request(request: MailRequest, signal: AbortSignal) {
    const gateway = this.active?.data.gateway;
    if (!gateway) throw new MailError(this.offlineReason);
    return gateway.request(request, signal);
  }

  open(ws: Socket) {
    ws.data.timer = setTimeout(() => this.end(ws, 4408), this.timing.handshakeMs);
  }

  close(ws: Socket) {
    clearTimeout(ws.data.timer);
    ws.data.gateway?.close();
    ws.data.gateway = undefined;
    ws.data.phase = "closed";
    if (this.active === ws) this.active = undefined;
  }

  private end(ws: Socket, code: number) {
    this.close(ws);
    ws.close(code);
  }

  private heartbeat(ws: Socket) {
    ws.data.timer = setTimeout(() => {
      if (this.active !== ws) return;
      if (ws.data.waitingForPong) return this.end(ws, 4408);
      ws.data.waitingForPong = true;
      try { send(ws, { type: "ping" }); } catch { return this.end(ws, 4408); }
      this.heartbeat(ws);
    }, this.timing.heartbeatMs);
  }

  async message(ws: Socket, raw: string | Buffer) {
    const data = ws.data;
    try {
      if (typeof raw !== "string" || (data.phase !== "online" && raw.length > 4096)) return this.end(ws, 4400);
      const value = JSON.parse(raw);
      if (value?.type === "admin") {
        // This branch is reachable only after proof verification and origin pinning.
        if (this.active !== ws || data.phase !== "online" || !z.uuid().safeParse(value.requestId).success) {
          return this.end(ws, 4400);
        }
        const reply = (result: AdminResult) => {
          const packet = { type: "adminResult" as const, requestId: value.requestId, result };
          if (Buffer.byteLength(JSON.stringify(packet)) > 65536) packet.result = { ok: false, code: "TOO_LARGE" };
          send(ws, packet);
        };
        if (Buffer.byteLength(raw) > 65536) return reply({ ok: false, code: "TOO_LARGE" });
        const parsed = clientFrameSchema.safeParse(value);
        if (!parsed.success || parsed.data.type !== "admin") return reply({ ok: false, code: "INVALID" });
        const { command } = parsed.data;
        if (!this.administer) return reply({ ok: false, code: "UNAVAILABLE" });
        const result = this.administer(command);
        if (result.ok && changesAccess(command)) {
          data.gateway?.close();
          data.gateway = new Gateway(message => send(ws, message), this.timing.requestMs);
        }
        return reply(result);
      }
      const frame = clientFrameSchema.parse(value);
      if (data.phase === "online" && (frame.type === "result" || frame.type === "error")) {
        data.gateway?.receive(frame);
        return;
      }
      if (data.phase === "online" && frame.type === "pong" && data.waitingForPong) {
        data.waitingForPong = false;
        return;
      }
      if (data.phase === "new" && frame.type === "hello") {
        if (frame.version !== PROTOCOL_VERSION) {
          if (!this.active) this.offlineReason = "VERSION_MISMATCH";
          return this.end(ws, 4406);
        }
        data.phase = "verifying";
        data.hello = frame;
        data.serverNonce = nonce();
        const proof = await makeProof(this.pairingKey, "server", frame, data.serverNonce);
        if (ws.readyState !== 1 || ws.data.phase !== "verifying") return;
        data.phase = "challenged";
        return send(ws, { type: "challenge", serverNonce: data.serverNonce, proof });
      }
      if (data.phase !== "challenged" || frame.type !== "authenticate" || !data.hello || !data.serverNonce) {
        return this.end(ws, 4400);
      }
      data.phase = "verifying";
      const valid = await verifyProof(this.pairingKey, "extension", data.hello, data.serverNonce, frame.proof);
      if (ws.readyState !== 1 || ws.data.phase !== "verifying") return;
      if (!valid) return this.end(ws, 4401);
      if (this.active) return this.end(ws, 4409);
      if (!this.pin.claim(data.origin)) return this.end(ws, 4401);
      clearTimeout(data.timer);
      this.active = ws;
      this.offlineReason = "BRIDGE_OFFLINE";
      data.phase = "online";
      data.gateway = new Gateway((message) => send(ws, message), this.timing.requestMs);
      send(ws, { type: "ready" });
      this.heartbeat(ws);
    } catch {
      // Do not reflect invalid frames, credentials or filesystem errors.
      this.end(ws, 4400);
    }
  }
}
