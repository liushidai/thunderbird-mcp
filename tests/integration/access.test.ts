import { afterEach, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { nonce, type AdminCommand } from "@thunder-mcp/protocol";
import { BridgeClient } from "../../packages/extension/src/bridge/client";
import type { MailSession } from "../../packages/extension/src/bridge/dispatch";
import { loadConfig, setup } from "../../packages/server/src/config";
import { startServer } from "../../packages/server/src/http";
import { parseMcpResponse, postMcp } from "../mcp";

const origin = "moz-extension://" + crypto.randomUUID();
const versions = { extensionVersion: "1.0.0", thunderbirdVersion: "162.0" };
const servers = new Set<ReturnType<typeof startServer>>();
const clients = new Set<BridgeClient>();
const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

afterEach(async () => {
  for (const client of clients) client.disconnect();
  for (const server of servers) await server.stop();
  servers.clear();
  clients.clear();
});

async function connect(options: Partial<Parameters<typeof startServer>[0]> = {}, session?: () => MailSession) {
  const config = { token: nonce(), pairingKey: nonce(), ...options, port: 0 };
  const server = startServer(config);
  servers.add(server);
  const ext = new BridgeClient(versions, url => new WebSocket(url, { headers: { Origin: origin } }), session);
  clients.add(ext);
  ext.connect({ port: server.port, pairingKey: config.pairingKey });
  for (let i = 0; i < 150 && ext.state !== "connected"; i++) await Bun.sleep(10);
  expect(ext.state).toBe("connected");

  async function manage(command: AdminCommand) {
    const result = await ext.admin(command);
    if (!result.ok) throw new Error(command.action + " failed " + result.code);
    if (command.action !== "token") expect(result.token).toBeUndefined();
    if (command.action !== "detail") expect(result.detail).toBeUndefined();
    const tokenState = command.action === "listTokens" || command.action === "setTokenEnabled";
    for (const client of result.clients) {
      if (tokenState) expect(typeof client.tokenEnabled).toBe("boolean");
      else expect("tokenEnabled" in client).toBe(false); // Strict v6 clients reject extra fields.
    }
    return result;
  }
  const post = (key: string, body: object = list) => postMcp(server.port, key, body);
  async function tools(key: string) {
    const response = await post(key);
    expect(response.status).toBe(200);
    const text = await response.text();
    for (const secret of [key, config.token, config.pairingKey]) expect(text.includes(secret)).toBe(false);
    return parseMcpResponse(text).result.tools.map((tool: { name: string }) => tool.name);
  }
  return { server, ext, manage, post, tools, token: config.token };
}

test("only the authenticated extension can manage credentials, and disabling MCP leaves it connected", async () => {
  const { server, ext, manage, post, tools, token } = await connect();
  const initial = await manage({ action: "list" });
  expect(initial.enabled).toBe(true);
  expect(initial.clients).toEqual([{ clientId: "default", accountCount: null, allowChanges: true }]);
  const { revision } = initial;
  const clientId = "default";
  const scope = { revision, clientId };
  expect((await manage({ action: "token", ...scope })).token === token).toBe(true);
  expect(await ext.admin({ action: "remove", ...scope })).toEqual({ ok: false, code: "INVALID" });

  expect(await tools(token)).toHaveLength(19);
  for (const path of ["/admin", "/mcp/admin", "/access"]) {
    expect((await postMcp(server.port, token, list, {}, path)).status).toBe(404);
  }
  const forged = { type: "admin", requestId: crypto.randomUUID(), command: { action: "token", ...scope } };
  const rpc = await post(token, { jsonrpc: "2.0", method: "tools/call", id: 1,
    params: { name: "admin", arguments: forged } });
  const text = await rpc.text();
  expect(text.includes(token)).toBe(false);
  expect(parseMcpResponse(text).error).toBeDefined();

  const wrong = new WebSocket("ws://127.0.0.1:" + server.port + "/bridge", { headers: { Origin: origin } });
  const refused = await new Promise<number>(resolve => {
    wrong.onopen = () => wrong.send(JSON.stringify(forged));
    wrong.onmessage = () => resolve(-1);
    wrong.onclose = e => resolve(e.code);
  });
  expect(refused).toBe(4400);

  const disabled = await manage({ action: "enable", revision, enabled: false });
  expect(disabled.enabled).toBe(false);
  expect((await post(token)).status).toBe(403);
  expect((await post(nonce())).status).toBe(403);
  expect(await ext.admin({ action: "token", ...scope })).toEqual({ ok: false, code: "STALE" });
  const rotated = await manage({ action: "rotate", clientId, revision: disabled.revision });
  const fresh = await manage({ action: "token", clientId, revision: rotated.revision });
  expect(fresh.token !== token).toBe(true);
  expect((await post(fresh.token!)).status).toBe(403);
  await manage({ action: "enable", revision: rotated.revision, enabled: true });
  expect((await post(token)).status).toBe(401);
  expect(await tools(fresh.token!)).toContain("mail_send");
});

test("secondary tokens honor live account and write scopes, revision checks and deletion", async () => {
  const { ext, manage, tools, post } = await connect();
  const { revision } = await manage({ action: "list" });
  const clientId = "work";
  const create = { action: "create" as const, revision, clientId, allowChanges: false, accountIds: ["acct"] };
  expect(await ext.admin({ ...create, clientId: "Default" })).toEqual({ ok: false, code: "INVALID" });
  expect(await ext.admin({ ...create, accountIds: ["a", "a"] })).toEqual({ ok: false, code: "INVALID" });
  const created = await manage(create);
  expect(created.clients[1]).toEqual({ clientId, allowChanges: false, accountCount: 1 });
  expect(await ext.admin({ ...create, revision: created.revision, clientId: "WORK" }))
    .toEqual({ ok: false, code: "INVALID" });
  expect(await ext.admin({ action: "remove", revision, clientId })).toEqual({ ok: false, code: "STALE" });
  const detail = await manage({ action: "detail", revision: created.revision, clientId });
  expect(detail.detail).toEqual({ clientId, accountIds: ["acct"] });
  const key = (await manage({ action: "token", revision: created.revision, clientId })).token!;
  expect(await tools(key)).not.toContain("mail_send");

  const updated = await manage({ action: "update", clientId, revision: created.revision, allowChanges: true, accountIds: [] });
  expect(await tools(key)).toContain("mail_send");
  const denied = await post(key, { jsonrpc: "2.0", method: "tools/call", id: 1,
    params: { name: "mail_list_folders", arguments: { accountId: "acct" } } });
  expect(parseMcpResponse(await denied.text()).result.content[0].text).toContain("FORBIDDEN");
  const rotated = await manage({ action: "rotate", revision: updated.revision, clientId });
  expect((await post(key)).status).toBe(401);
  const replacement = (await manage({ action: "token", revision: rotated.revision, clientId })).token!;
  expect((await post(replacement)).status).toBe(200);
  const removed = await manage({ action: "remove", revision: rotated.revision, clientId });
  expect((await post(replacement)).status).toBe(401);
  expect(await ext.admin({ action: "token", revision: removed.revision, clientId }))
    .toEqual({ ok: false, code: "NOT_FOUND" });
});

test("disabling the default token cancels in-flight work and survives a global pause without deleting it", async () => {
  const pending = Promise.withResolvers<void>();
  let aborted = false;
  const other = { clientId: "other", token: nonce(), accountIds: [] };
  const { ext, manage, post, token } = await connect({ clients: [other] }, () => ({
    dispose() {},
    async execute(_request, signal) {
      pending.resolve();
      await new Promise<void>(resolve => signal.addEventListener("abort", () => { aborted = true; resolve(); }));
      return { accounts: [{ id: "old", name: "before-disable", type: "imap" }] };
    },
  }));
  const { revision } = await manage({ action: "list" });
  const request = post(token, { jsonrpc: "2.0", method: "tools/call", id: 1,
    params: { name: "mail_list_accounts", arguments: {} } }).then(r => r.text());
  await pending.promise;
  const initial = await manage({ action: "listTokens" });
  expect(initial.revision).toBe(revision);
  expect(initial.clients.map(c => c.tokenEnabled)).toEqual([true, true]);
  expect(aborted).toBe(false);
  const clientId = "default";
  const toggle = { action: "setTokenEnabled", clientId, enabled: false, revision } as const;
  expect(await ext.admin({ ...toggle, clientId: "unknown" })).toEqual({ ok: false, code: "NOT_FOUND" });
  const disabled = await manage(toggle);
  expect(aborted).toBe(true);
  expect(await request).not.toContain("before-disable");
  expect(disabled.enabled).toBe(true);
  expect(disabled.clients.map(c => c.tokenEnabled)).toEqual([false, true]);
  expect((await post(token)).status).toBe(401);
  expect((await post(other.token)).status).toBe(200);
  expect(await ext.admin({ ...toggle, enabled: true })).toEqual({ ok: false, code: "STALE" });
  expect(await ext.admin({ action: "remove", clientId, revision: disabled.revision })).toEqual({ ok: false, code: "INVALID" });
  const paused = await manage({ action: "enable", enabled: false, revision: disabled.revision });
  expect((await post(token)).status).toBe(403);
  expect((await post(other.token)).status).toBe(403);
  const resumed = await manage({ action: "enable", enabled: true, revision: paused.revision });
  expect((await post(token)).status).toBe(401);
  const restored = await manage({ ...toggle, enabled: true, revision: resumed.revision });
  expect(restored.clients.map(c => c.tokenEnabled)).toEqual([true, true]);
  expect((await post(token)).status).toBe(200);
});

test("disabled secondary tokens stay disabled through edits and resets, and can be removed", async () => {
  const clientId = "work";
  const client = { clientId, token: nonce(), accountIds: ["account1"], allowChanges: false };
  const { ext, manage, post, tools, token } = await connect({ clients: [client] });
  const { revision } = await manage({ action: "listTokens" });
  const disable = { action: "setTokenEnabled", clientId, enabled: false } as const;
  const disabled = await manage({ ...disable, revision });
  expect(disabled.clients.map(c => c.tokenEnabled)).toEqual([true, false]);
  expect((await post(client.token)).status).toBe(401);
  expect((await post(token)).status).toBe(200);
  const edited = await manage({ action: "update", clientId, revision: disabled.revision,
    accountIds: [], allowChanges: false });
  const reset = await manage({ action: "rotate", clientId, revision: edited.revision });
  const replacement = (await manage({ action: "token", clientId, revision: reset.revision })).token!;
  expect(replacement !== client.token).toBe(true);
  expect((await post(replacement)).status).toBe(401);
  const current = await manage({ action: "listTokens" });
  expect(current.clients[1]).toEqual({ clientId, allowChanges: false, accountCount: 0, tokenEnabled: false });
  const restored = await manage({ ...disable, enabled: true, revision: current.revision });
  expect((await post(client.token)).status).toBe(401);
  expect(await tools(replacement)).not.toContain("mail_send");
  const again = await manage({ ...disable, revision: restored.revision });
  const removed = await manage({ action: "remove", clientId, revision: again.revision });
  expect(await ext.admin({ ...disable, enabled: true, revision: removed.revision })).toEqual({ ok: false, code: "NOT_FOUND" });
  expect((await post(replacement)).status).toBe(401);
});

test("a scope change cancels the old gateway and old handlers cannot follow up", async () => {
  const pending = Promise.withResolvers<void>();
  let aborted = false;
  const { manage, post, token, tools } = await connect({}, () => ({
    dispose() {},
    async execute(_request, signal) {
      pending.resolve();
      await new Promise<void>(resolve => signal.addEventListener("abort", () => { aborted = true; resolve(); }));
      return { accounts: [{ id: "old", name: "private-before-change", type: "imap" }] };
    },
  }));
  const { revision } = await manage({ action: "list" });
  const request = post(token, { jsonrpc: "2.0", method: "tools/call", id: 1,
    params: { name: "mail_list_accounts", arguments: {} } }).then(r => r.text());
  await pending.promise;
  await manage({ action: "update", clientId: "default", accountIds: [], allowChanges: false, revision });
  expect(aborted).toBe(true);
  expect(await request).not.toContain("private-before-change");
  expect(await tools(token)).not.toContain("mail_send");
});

test("disk changes survive restart and external edits never update running access", async () => {
  const base = realpathSync(tmpdir());
  const dir = mkdtempSync(join(base, "thunder-mcp-access-"));
  try {
    const { path: configFile } = setup(dir);
    const config = loadConfig(dir);
    const { manage, ext, post, token } = await connect({ ...config, configFile });
    const { revision } = await manage({ action: "list" });
    const rotated = await manage({ action: "rotate", clientId: "default", revision });
    expect((await post(token)).status).toBe(401);
    const disk = loadConfig(dir);
    expect(disk.port).toBe(config.port);
    expect(disk.token !== token).toBe(true);
    const toggle = { action: "setTokenEnabled", enabled: false } as const;
    const created = await manage({ action: "create", revision: rotated.revision, clientId: "work", accountIds: [], allowChanges: false });
    const primary = await manage({ ...toggle, clientId: "default", revision: created.revision });
    const secondary = await manage({ ...toggle, clientId: "work", revision: primary.revision });
    const disabled = await manage({ action: "enable", revision: secondary.revision, enabled: false });
    const restarted = await connect({ ...loadConfig(dir), configFile });
    expect((await restarted.post(disk.token)).status).toBe(403);
    const persisted = await restarted.manage({ action: "listTokens" });
    expect(persisted.clients.map(c => c.tokenEnabled)).toEqual([false, false]);
    expect(loadConfig(dir).token === disk.token).toBe(true);

    // Even a formatting-only edit belongs to the user.
    const edit = readFileSync(configFile, "utf8") + "\n";
    writeFileSync(configFile, edit);
    expect(await ext.admin({ action: "enable", revision: disabled.revision, enabled: true }))
      .toEqual({ ok: false, code: "SAVE_FAILED" });
    expect(await restarted.ext.admin({ ...toggle, clientId: "default", revision: persisted.revision, enabled: true }))
      .toEqual({ ok: false, code: "SAVE_FAILED" });
    expect(await restarted.manage({ action: "listTokens" })).toEqual(persisted);
    expect((await manage({ action: "list" })).revision).toBe(disabled.revision);
    expect((await post(disk.token)).status).toBe(403);
    expect(readFileSync(configFile, "utf8") === edit).toBe(true);
  } finally {
    if (dirname(dir) !== base || realpathSync(dir) !== dir) throw new Error("Unexpected temporary directory");
    rmSync(dir, { recursive: true, force: true });
  }
});
