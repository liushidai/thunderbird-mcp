import { expect, test } from "bun:test";
import { MailError, makeProof, nonce, type MailRequest } from "@thunder-mcp/protocol";
import { BridgeClient } from "../src/bridge/client";
import { MailDispatcher, type MailSession } from "../src/bridge/dispatch";
import manifest from "../manifest.json";

const pairingKey = nonce();
const versions = { extensionVersion: manifest.version, thunderbirdVersion: "162.0" };
const accounts = { accounts: [{ id: "a", name: "Account", type: "imap" }] };
function request(): MailRequest {
  return {
    type: "request", requestId: crypto.randomUUID(), clientId: "default", accountIds: null,
    method: "accounts.list", params: {},
  };
}

class Socket {
  readyState = 1;
  sent: string[] = [];
  onopen!: () => void;
  onmessage!: (event: { data: string }) => Promise<void>;
  send(payload: string) { this.sent.push(payload); }
  close() { this.readyState = 3; }
  deliver(frame: object) { return this.onmessage({ data: JSON.stringify(frame) }); }

  async authenticate() {
    this.onopen();
    const hello = JSON.parse(this.sent[0]!);
    const serverNonce = nonce();
    const proof = await makeProof(pairingKey, "server", hello, serverNonce);
    await this.deliver({ type: "challenge", serverNonce, proof });
    await this.deliver({ type: "ready" });
  }
}

test("only authenticated connections can open a session, and cancelled requests never reply", async () => {
  const sockets: Socket[] = [];
  const pending: { signal: AbortSignal; finish: () => void }[] = [];
  let opened = 0;
  let disposed = 0;
  const client = new BridgeClient(versions, () => {
    const socket = new Socket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  }, () => {
    opened++;
    return {
      execute: (_, signal) => new Promise((resolve) => {
        pending.push({ signal, finish: () => resolve(accounts) });
      }),
      dispose() { disposed++; },
    };
  });
  const connect = () => {
    client.connect({ port: 38173, pairingKey });
    return sockets.at(-1)!;
  };
  try {
    await connect().deliver(request());
    expect(client.state).toBe("protocol_error");
    expect(opened).toBe(0);

    const socket = connect();
    await socket.authenticate();
    expect(client.state).toBe("connected");
    expect(opened).toBe(1);

    const first = request();
    const cancelled = socket.deliver(first);
    await socket.deliver({ type: "cancel", requestId: first.requestId });
    expect(pending[0]!.signal.aborted).toBe(true);
    pending[0]!.finish();
    await cancelled;
    expect(socket.sent).toHaveLength(2);

    const stale = socket.deliver(request());
    const next = connect();
    await next.authenticate();
    expect(pending[1]!.signal.aborted).toBe(true);
    expect(disposed).toBe(1);
    expect(opened).toBe(2);
    pending[1]!.finish();
    await stale;
    expect(socket.sent).toHaveLength(2);
    expect(next.sent).toHaveLength(2);

    const latest = request();
    const complete = next.deliver(latest);
    pending[2]!.finish();
    await complete;
    expect(JSON.parse(next.sent[2]!)).toEqual({
      type: "result", requestId: latest.requestId, method: latest.method, result: accounts,
    });
    // This is below 64 Ki UTF-16 characters, but above the UTF-8 frame limit.
    await next.deliver({ ...request(), accountIds: Array(100).fill("件".repeat(250)) });
    expect(client.state).toBe("protocol_error");
    expect(pending).toHaveLength(3);
  } finally {
    client.disconnect();
  }
  expect(disposed).toBe(2);
});

test("mail errors are limited to protocol codes and oversized replies are withheld", async () => {
  async function check(execute: MailSession["execute"], code: string) {
    const handler = new MailDispatcher({ execute, dispose() {} });
    const frame = request();
    const reply = await handler.run(frame);
    expect(JSON.parse(reply!)).toEqual({ type: "error", requestId: frame.requestId, code });
  }
  await check(async () => { throw new Error("private mail"); }, "MAIL_ERROR");
  await check(async () => { throw new MailError("FORBIDDEN"); }, "FORBIDDEN");
  await check(async () => ({ folders: [] }), "MAIL_ERROR");
  const huge = { id: "a", name: "名".repeat(1024), type: "类".repeat(1024) };
  await check(async () => ({ accounts: Array(500).fill(huge) }), "TOO_LARGE");
});

test("a single authenticated connection has at most 16 pending mail requests", async () => {
  const handler = new MailDispatcher({
    execute: (_, signal) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("cancelled")));
    }),
    dispose() {},
  });
  const pending = Array.from({ length: 16 }, () => handler.run(request()));
  const busy = await handler.run(request());
  expect(JSON.parse(busy!).code).toBe("BUSY");
  handler.dispose();
  expect(await Promise.all(pending)).toEqual(Array(16).fill(undefined));
});
