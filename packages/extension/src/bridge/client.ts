import {
  PROTOCOL_VERSION,
  makeProof,
  nonce,
  serverFrameSchema,
  verifyProof,
  type ClientFrame,
  type Hello,
} from "@thunder-mcp/protocol";
import { MailDispatcher, type MailSession } from "./dispatch";

const encoder = new TextEncoder();

export type BridgeState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "retrying"
  | "auth_failed"
  | "version_mismatch"
  | "in_use"
  | "protocol_error";

interface Credentials {
  port: number;
  pairingKey: string;
}

export class BridgeClient {
  private socket: WebSocket | undefined;
  private mail: MailDispatcher | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private attempts = 0;
  private current: BridgeState = "disconnected";

  constructor(
    private readonly versions: Pick<Hello, "extensionVersion" | "thunderbirdVersion">,
    private readonly createSocket: (url: string) => WebSocket = (url) => new WebSocket(url),
    private readonly createSession?: () => MailSession,
  ) {}

  get state(): BridgeState {
    return this.current;
  }

  connect(credentials: Credentials): void {
    this.disconnect();
    this.open(credentials);
  }

  disconnect(): void {
    clearTimeout(this.timer);
    this.attempts = 0;
    this.current = "disconnected";
    const previous = this.socket;
    this.socket = undefined;
    this.mail?.dispose();
    this.mail = undefined;
    previous?.close(1000);
  }

  private open(credentials: Credentials): void {
    this.current = "connecting";
    let socket: WebSocket;
    try {
      socket = this.createSocket(`ws://127.0.0.1:${credentials.port}/bridge`);
    } catch {
      // A blocked port or an invalid URL requires a configuration change.
      this.current = "protocol_error";
      return;
    }
    this.socket = socket;

    const finish = (code: number) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.mail?.dispose();
      this.mail = undefined;
      clearTimeout(this.timer);
      if (socket.readyState < WebSocket.CLOSING) socket.close(code);
      if (code === 4401) this.current = "auth_failed";
      else if (code === 4406) this.current = "version_mismatch";
      else if (code === 4400) this.current = "protocol_error";
      else {
        this.current = code === 4409 ? "in_use" : "retrying";
        const delay = Math.min(500 * 2 ** this.attempts++, 20_000);
        this.timer = setTimeout(() => this.open(credentials), delay * (1 + Math.random() / 2));
      }
    };

    // One timer per connection covers both the handshake and missing heartbeats.
    const watchdog = (ms: number) => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => finish(4408), ms);
    };
    watchdog(10_000);

    const hello: Hello = {
      type: "hello",
      version: PROTOCOL_VERSION,
      clientNonce: nonce(),
      ...this.versions,
    };
    const send = (frame: ClientFrame) => socket.send(JSON.stringify(frame));
    let phase: "challenge" | "verifying" | "ready" | "online" = "challenge";

    socket.onopen = () => {
      if (this.socket === socket) send(hello);
    };
    socket.onclose = (event) => finish(event.code);
    socket.onmessage = async ({ data }) => {
      if (this.socket !== socket) return;
      try {
        const limit = phase === "online" ? 64 * 1024 : 4096;
        if (typeof data !== "string" || data.length > limit || encoder.encode(data).length > limit) {
          return finish(4400);
        }
        const frame = serverFrameSchema.parse(JSON.parse(data));
        if (phase === "challenge" && frame.type === "challenge") {
          phase = "verifying";
          const { pairingKey } = credentials;
          const valid = await verifyProof(pairingKey, "server", hello, frame.serverNonce, frame.proof);
          if (this.socket !== socket) return;
          if (!valid) return finish(4401);
          const proof = await makeProof(pairingKey, "extension", hello, frame.serverNonce);
          // A settings change can replace the connection while crypto is in flight.
          if (this.socket !== socket) return;
          phase = "ready";
          send({ type: "authenticate", proof });
        } else if (phase === "ready" && frame.type === "ready") {
          this.mail = new MailDispatcher(this.createSession?.());
          phase = "online";
          this.current = "connected";
          this.attempts = 0;
          watchdog(30_000);
        } else if (phase === "online" && frame.type === "ping") {
          send({ type: "pong" });
          watchdog(30_000);
        } else if (phase === "online" && this.mail && frame.type === "request") {
          const reply = await this.mail.run(frame);
          if (reply && this.socket === socket && socket.readyState === WebSocket.OPEN) {
            socket.send(reply);
          }
        } else if (phase === "online" && this.mail && frame.type === "cancel") {
          this.mail.cancel(frame.requestId);
        } else {
          finish(4400);
        }
      } catch {
        finish(4400);
      }
    };
  }
}
