import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PROTOCOL_VERSION, clientFrameSchema, makeProof, nonce, type Hello } from "@thunder-mcp/protocol";
import { startServer } from "../packages/server/src/http";
import { handleNativeRequest } from "../scripts/native-host";

function discovery() {
  return {
    type: "discover", version: PROTOCOL_VERSION, origin: "moz-extension://" + crypto.randomUUID(),
    extensionVersion: "0.6.0", thunderbirdVersion: "162.0a1",
  } as const;
}

// The helper under test always receives an explicit temporary configuration
// directory. All listeners, even deliberately invalid ones, are loopback only.
async function isolated(run: (dir: string) => Promise<void>) {
  const root = realpathSync(tmpdir());
  const dir = mkdtempSync(join(root, "thunder-mcp-probe-"));
  try { await run(dir); } finally {
    if (dirname(dir) === root && realpathSync(dir) === dir) rmSync(dir, { recursive: true, force: true });
  }
}

function configure(dir: string, port: number, pairingKey: string, token = nonce()) {
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port, pairingKey, token }), { mode: 0o600 });
}

test("discovery reveals only the verified port, pairing rechecks the service and neither claims a profile", () =>
  isolated(async dir => {
    const discover = discovery();
    const pinFile = join(dir, "extension.origin");
    const pairingKey = nonce(), token = nonce();
    const server = startServer({ port: 0, token, pairingKey, pinFile });
    const { port } = server;
    const pair = { ...discover, type: "pair", port };
    try {
      configure(dir, port, pairingKey, token);
      expect(await handleNativeRequest(dir, discover)).toStrictEqual({ state: "ready", port });
      expect(existsSync(pinFile)).toBe(false);
      expect(server.status().connected).toBe(false);

      // A stale discovery cannot authorize the next request with a different key.
      configure(dir, port, nonce(), token);
      expect(await handleNativeRequest(dir, pair)).toStrictEqual({ state: "untrusted" });
      expect(await handleNativeRequest(dir, discover)).toStrictEqual({ state: "untrusted" });
      configure(dir, port, pairingKey, token);
      expect(await handleNativeRequest(dir, pair)).toStrictEqual({ state: "paired", port, pairingKey });
      expect(existsSync(pinFile)).toBe(false);
      expect(server.status().connected).toBe(false);
    } finally { await server.stop(); }
  }));

test("a pinned profile blocks other origins without disclosing a port or secret", () =>
  isolated(async dir => {
    const discover = discovery();
    const pinFile = join(dir, "extension.origin");
    const pin = discover.origin + "\n";
    writeFileSync(pinFile, pin, { mode: 0o600 });
    const pairingKey = nonce();
    const server = startServer({ port: 0, token: nonce(), pairingKey, pinFile });
    const { port } = server;
    try {
      configure(dir, port, pairingKey);
      const other = discovery();
      expect(await handleNativeRequest(dir, other)).toStrictEqual({ state: "in_use" });
      expect(await handleNativeRequest(dir, { ...other, type: "pair", port })).toStrictEqual({ state: "in_use" });
      expect(await handleNativeRequest(dir, discover)).toStrictEqual({ state: "ready", port });
      expect(readFileSync(pinFile, "utf8")).toBe(pin);
      writeFileSync(pinFile, "invalid");
      expect(await handleNativeRequest(dir, discover)).toStrictEqual({ state: "untrusted" });
    } finally { await server.stop(); }
  }));

test("invalid requests, unconfigured ports and mismatched versions make no network probes", () =>
  isolated(async dir => {
    const discover = discovery();
    expect(await handleNativeRequest(dir, discover)).toStrictEqual({ state: "untrusted" });
    writeFileSync(join(dir, "config.json"), "{");
    expect(await handleNativeRequest(dir, discover)).toStrictEqual({ state: "untrusted" });
    let probes = 0;
    const start = () => Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch() { probes++; return new Response(null, { status: 403 }); },
    });
    const configured = start(), other = start();
    try {
      const port = configured.port!;
      configure(dir, port, nonce());
      for (const request of [
        null, {}, { ...discover, type: "pair" }, { ...discover, port },
        { ...discover, type: "pair", port: other.port }, { ...discover, type: "pair", port: 0 },
        { ...discover, origin: "https://example.invalid" }, { ...discover, origin: "moz-extension://" + "a".repeat(36) },
        { ...discover, extensionVersion: "invalid" }, { ...discover, host: "example.invalid" },
      ]) expect(await handleNativeRequest(dir, request)).toStrictEqual({ state: "untrusted" });
      expect(await handleNativeRequest(dir, { ...discover, version: PROTOCOL_VERSION + 1 })).toStrictEqual({ state: "mismatch" });
      expect(probes).toBe(0);
    } finally { await Promise.all([configured.stop(true), other.stop(true)]); }
  }));

test("a second hello requires fresh proof, and abnormal handshakes never release secrets", () =>
  isolated(async dir => {
    const discover = discovery();
    const pairingKey = nonce();
    const hellos: Hello[] = [];
    let firstChallenge = "";
    let response: string | Buffer | number | undefined;
    const listener = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request, server) {
        if (request.headers.get("origin") === discover.origin && new URL(request.url).pathname === "/bridge"
          && server.upgrade(request)) return;
        return new Response(null, { status: 403 });
      },
      websocket: {
        async message(ws, text) {
          const frame = clientFrameSchema.parse(JSON.parse(text.toString()));
          if (frame.type !== "hello") throw new Error("The helper must never authenticate the extension.");
          hellos.push(frame);
          if (typeof response === "number") return ws.close(response);
          if (response === undefined) {
            const serverNonce = nonce();
            const proof = await makeProof(pairingKey, "server", frame, serverNonce);
            firstChallenge = JSON.stringify({ type: "challenge", proof, serverNonce });
          }
          ws.send(response ?? firstChallenge);
        },
      },
    });
    const port = listener.port!;
    try {
      configure(dir, port, pairingKey);
      const pair = { ...discover, type: "pair", port };
      expect(await handleNativeRequest(dir, discover)).toStrictEqual({ state: "ready", port });
      const bad = [firstChallenge, "{", '{"type":"ready"}', Buffer.from(firstChallenge), " ".repeat(4096) + firstChallenge];
      for (response of bad) {
        expect(await handleNativeRequest(dir, pair)).toStrictEqual({ state: "untrusted" });
      }
      response = 4406;
      expect(await handleNativeRequest(dir, pair)).toStrictEqual({ state: "mismatch" });
      response = 4408;
      expect(await handleNativeRequest(dir, pair)).toStrictEqual({ state: "offline" });
      expect(hellos).toHaveLength(1 + bad.length + 2);
      expect(new Set(hellos.map(frame => frame.clientNonce)).size).toBe(hellos.length);
      expect(existsSync(join(dir, "extension.origin"))).toBe(false);
    } finally { await listener.stop(true); }
  }));
