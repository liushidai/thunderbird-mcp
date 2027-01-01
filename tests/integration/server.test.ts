import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeProof, nonce, PROTOCOL_VERSION, type Hello } from "@thunder-mcp/protocol";
import { version } from "../../package.json";
import { BridgeClient } from "../../packages/extension/src/bridge/client";
import type { MailSession } from "../../packages/extension/src/bridge/dispatch";
import { loadConfig, setup } from "../../packages/server/src/config";
import { startServer } from "../../packages/server/src/http";
import { parseMcpResponse, postMcp } from "../mcp";

type Server = ReturnType<typeof startServer>;
const token = nonce();
const pairingKey = nonce();
const origin = "moz-extension://" + crypto.randomUUID();
const versions = { extensionVersion: version, thunderbirdVersion: "162.0" };
const servers = new Set<Server>();
const clients = new Set<BridgeClient>();

function start(options: Partial<Parameters<typeof startServer>[0]> = {}) {
  const server = startServer({ port: 0, token, pairingKey, ...options });
  servers.add(server);
  return server;
}

function client(server: Server, key = pairingKey, source = origin, factory?: () => MailSession) {
  const bridge = new BridgeClient(versions, (url) => new WebSocket(url, { headers: { Origin: source } }), factory);
  clients.add(bridge);
  bridge.connect({ port: server.port, pairingKey: key });
  return bridge;
}

afterEach(async () => {
  for (const c of clients) c.disconnect();
  for (const s of servers) await s.stop();
  clients.clear();
  servers.clear();
});

async function until(check: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for bridge state");
    await Bun.sleep(10);
  }
}

function post(server: Server, data: object, headers: Record<string, string> = {}, path = "/mcp") {
  return postMcp(server.port, token, data, headers, path);
}

async function rpc(server: Server, method: string, params: object = {}) {
  // Deliberately reuse the same JSON-RPC ID across independent callers.
  const response = await post(server, { jsonrpc: "2.0", id: 1, method, params });
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).not.toContain(token);
  expect(body).not.toContain(pairingKey);
  const frame = parseMcpResponse(body);
  expect(frame.id).toBe(1);
  return frame;
}

async function status(server: Server) {
  const { result } = await rpc(server, "tools/call", { name: "mail_status", arguments: {} });
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  return result.structuredContent;
}

test("MCP lifecycle, concurrent clients and live extension state", async () => {
  const server = start();
  const init = await rpc(server, "initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" },
  });
  expect(init.result.serverInfo).toEqual({ name: "thunder-mcp", version });
  const ready = await post(server, { jsonrpc: "2.0", method: "notifications/initialized" });
  expect(ready.status).toBe(202);
  const list = await rpc(server, "tools/list");
  expect(list.result.tools.map((t: {name: string}) => t.name)).toEqual([
    "mail_status", "mail_list_accounts", "mail_list_folders", "mail_search", "mail_read",
    "mail_trash_request", "mail_delete_permanently_request", "mail_empty_trash_request", "mail_operation_status",
    "mail_move", "mail_archive", "mail_mark_read", "mail_tags", "mail_list_tags", "mail_download_attachment",
    "mail_list_identities", "mail_create_draft", "mail_reply", "mail_send",
  ]);
  expect(list.result.tools[0]).toMatchObject({ name: "mail_status", annotations: { readOnlyHint: true } });
  for (const name of ["mail_delete_permanently_request", "mail_empty_trash_request"]) {
    expect(list.result.tools).toContainEqual(expect.objectContaining({
      name, annotations: expect.objectContaining({ readOnlyHint: false, destructiveHint: true }),
    }));
  }
  expect(await status(server)).toMatchObject({ connected: false, reason: "BRIDGE_OFFLINE" });
  const ext = client(server);
  await until(() => ext.state === "connected");
  const [a, b] = await Promise.all([status(server), status(server)]);
  expect(a).toEqual(b);
  expect(a).toMatchObject({ ...versions, connected: true, reason: null });
  expect(a.capabilities).toEqual(list.result.tools.map((t: {name: string}) => t.name));
  ext.disconnect();
  await until(() => !server.status().connected);
  expect(await status(server)).toMatchObject({ connected: false, extensionVersion: null });
});

test("reject mismatched credentials, web origins, unknown endpoints and URL tokens", async () => {
  const server = start();
  for (const auth of ["", "Bearer " + pairingKey, "Bearer " + nonce()]) {
    expect((await post(server, {}, { Authorization: auth })).status).toBe(401);
  }
  expect((await post(server, {}, { Origin: "https://example.org" })).status).toBe(403);
  expect((await post(server, {}, { Host: "example.org" })).status).toBe(403);
  expect((await post(server, {}, {}, "/bridge")).status).toBe(403);
  expect((await post(server, {}, { Origin: "https://example.org" }, "/bridge")).status).toBe(403);
  expect((await post(server, {}, {}, "/mcp?token=ignored")).status).toBe(403);
  expect((await post(server, {}, {}, "/other")).status).toBe(404);
});

test("reject ambiguous client names and shared credentials; restricted tokens cannot request changes", async () => {
  const scoped = { clientId: "inbox", token: nonce(), accountIds: ["only"] };
  expect(() => start({ clients: [scoped, { ...scoped, clientId: "INBOX", token: nonce() }] })).toThrow();
  expect(() => start({ clients: [{ ...scoped, clientId: "Default" }] })).toThrow();
  expect(() => start({ clients: [{ ...scoped, token }] })).toThrow();
  const server = start({ clients: [scoped] });
  const res = await postMcp(server.port, scoped.token, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const names = parseMcpResponse(await res.text()).result.tools.map((t: {name: string}) => t.name);
  expect(names).toContain("mail_read");
  for (const tool of ["mail_send", "mail_move", "mail_create_draft", "mail_mark_read", "mail_tags", "mail_trash_request",
    "mail_delete_permanently_request", "mail_empty_trash_request"]) {
    expect(names).not.toContain(tool);
  }
});

test("emptying Trash requires an allowed account even for a write-enabled client", async () => {
  const restricted = nonce();
  const server = start({ clients: [{ clientId: "limited", accountIds: ["acct"], token: restricted, allowChanges: true }] });
  const response = await postMcp(server.port, restricted, { jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "mail_empty_trash_request", arguments: { operationId: crypto.randomUUID(), accountId: "other" } } });
  const result = parseMcpResponse(await response.text()).result;
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("FORBIDDEN");
});

test("wrong pairing key cannot claim the connection, second profile cannot displace it", async () => {
  const server = start();
  const bad = client(server, nonce(), "moz-extension://" + crypto.randomUUID());
  await until(() => bad.state === "auth_failed");
  expect(server.status().connected).toBe(false);
  const active = client(server);
  await until(() => active.state === "connected");
  const second = client(server, pairingKey, "moz-extension://" + crypto.randomUUID());
  await until(() => second.state === "in_use");
  expect(active.state).toBe("connected");
  expect(server.status().connected).toBe(true);
});

test("scoped clients, out-of-order responses, offline errors and timeout cancellation", async () => {
  const restricted = nonce();
  const server = start({ clients: [{ clientId: "limited", accountIds: ["acct"], token: restricted }],
    timing: { requestMs: 200, heartbeatMs: 1000, handshakeMs: 2000 } });
  async function call(key: string, name: string, args = {}) {
    const response = await postMcp(server.port, key, { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name, arguments: args } });
    return parseMcpResponse(await response.text()).result;
  }
  expect((await call(token, "mail_list_accounts")).content[0].text).toContain("BRIDGE_OFFLINE");
  let aborted = false, calls = 0;
  const ext = client(server, pairingKey, origin, () => ({
    dispose() {},
    async execute(req, signal) {
      calls++;
      if (req.method === "messages.search") {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => { aborted = true; resolve(); }));
        return { messages: [], nextCursor: null };
      }
      if (req.clientId === "default") await Bun.sleep(30);
      return { accounts: [{ id: "acct", name: req.clientId, type: "imap" }] };
    },
  }));
  await until(() => ext.state === "connected");
  const [a, b] = await Promise.all([token, restricted].map((key) => call(key, "mail_list_accounts")));
  expect(a.structuredContent.accounts[0].name).toBe("default");
  expect(b.structuredContent.accounts[0].name).toBe("limited");
  const denied = await call(restricted, "mail_list_folders", { accountId: "other" });
  expect(denied.content[0].text).toContain("FORBIDDEN");
  expect(calls).toBe(2);
  const timed = await call(token, "mail_search", { accountId: "acct", folderId: "folder" });
  expect(timed.content[0].text).toContain("TIMEOUT");
  await until(() => aborted);
  expect(ext.state).toBe("connected");
});

test("extension reconnects automatically when the server restarts", async () => {
  const first = start();
  const ext = client(first);
  await until(() => ext.state === "connected");
  await first.stop();
  servers.delete(first);
  await until(() => ext.state === "retrying");
  const next = start({ port: first.port });
  await until(() => ext.state === "connected");
  expect(next.status().connected).toBe(true);
});

function closeCode(server: Server, frame?: object) {
  return new Promise<number>((resolve, reject) => {
    const ws = new WebSocket("ws://127.0.0.1:" + server.port + "/bridge", { headers: { Origin: origin } });
    ws.onopen = () => { if (frame) ws.send(JSON.stringify(frame)); };
    ws.onerror = () => reject(new Error("Failed to open test connection"));
    ws.onclose = (event) => resolve(event.code);
  });
}

test("invalid handshake order, incompatible protocol and unresponsive clients", async () => {
  const server = start({ timing: { handshakeMs: 150, heartbeatMs: 100 } });
  expect(await closeCode(server, { type: "authenticate", proof: nonce() })).toBe(4400);
  expect(await closeCode(server, { type: "hello", ...versions, clientNonce: nonce(), version: PROTOCOL_VERSION + 1 })).toBe(4406);
  expect(server.status().reason).toBe("VERSION_MISMATCH");
  expect(await closeCode(server)).toBe(4408);
  const ext = client(server);
  await until(() => ext.state === "connected");
  await Bun.sleep(350);
  expect(server.status().connected).toBe(true);
  expect(server.status().reason).toBeNull();
});

test("server rejects invalid proofs and expires a paired extension that stops responding", async () => {
  const server = start({ timing: { handshakeMs: 1500, heartbeatMs: 100 } });
  async function silentPeer(key: string) {
    const ws = new WebSocket("ws://127.0.0.1:" + server.port + "/bridge", { headers: { Origin: origin } });
    const hello: Hello = { type: "hello", ...versions, version: PROTOCOL_VERSION, clientNonce: nonce() };
    let ready = false;
    ws.onopen = () => ws.send(JSON.stringify(hello));
    ws.onmessage = async (event) => {
      const frame = JSON.parse(event.data);
      if (frame.type === "challenge") {
        const proof = await makeProof(key, "extension", hello, frame.serverNonce);
        ws.send(JSON.stringify({ type: "authenticate", proof }));
      }
      if (frame.type === "ready") ready = true;
    };
    const code = await new Promise<number>((resolve) => {
      ws.onclose = (event) => resolve(event.code);
    });
    return { code, ready };
  }
  expect(await silentPeer(nonce())).toEqual({ code: 4401, ready: false });
  expect(await silentPeer(pairingKey)).toEqual({ code: 4408, ready: true });
  expect(server.status().connected).toBe(false);
});

test("setup never replaces existing credentials and the first verified origin survives restart", async () => {
  const base = realpathSync(tmpdir());
  const dir = mkdtempSync(join(base, "thunder-mcp-config-"));
  try {
    const { path, created } = setup(dir);
    expect(created).toBe(true);
    const config = loadConfig(dir);
    expect(config.token).not.toBe(config.pairingKey);
    expect(setup(dir).created).toBe(false);
    expect(loadConfig(dir)).toEqual(config);
    const pinFile = join(dir, "extension.origin");
    const server = start({ pinFile });
    const ext = client(server);
    await until(() => ext.state === "connected");
    expect(readFileSync(pinFile, "utf8").trim()).toBe(origin);
    ext.disconnect();
    await server.stop();
    servers.delete(server);
    const next = start({ pinFile });
    const other = client(next, pairingKey, "moz-extension://" + crypto.randomUUID());
    await until(() => other.state === "auth_failed");
    expect(next.status().connected).toBe(false);
    writeFileSync(path, "broken config");
    expect(() => setup(dir)).toThrow();
    expect(readFileSync(path, "utf8")).toBe("broken config");
  } finally {
    if (dirname(dir) !== base || realpathSync(dir) !== dir) throw new Error("Unexpected test directory");
    rmSync(dir, { recursive: true, force: true });
  }
});
