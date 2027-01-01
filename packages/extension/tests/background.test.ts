import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { makeProof, nonce, NATIVE_HOST, PROTOCOL_VERSION, type AdminResult, type NativeRequest } from "@thunder-mcp/protocol";
import type { AccessAction, OperationLogAction, OperationLogPage, SettingsAction, SettingsStatus } from "../src/settings";
import type { ReviewAction, ReviewItem } from "../src/review";
import manifest from "../manifest.json";

const build = await Bun.build({
  entrypoints: [join(import.meta.dir, "../src/background.ts")],
  format: "iife",
  target: "browser",
  throw: true,
});
const background = await build.outputs[0]!.text();

test("existing v1.1 consent reconnects without a helper and a failed new approval never saves credentials", async () => {
  const origin = "moz-extension://" + crypto.randomUUID();
  const sender = { id: "test", url: origin + "/options/index.html" };
  const port = 42123;
  const saved = { port, pairingKey: nonce(), consent: true, consentVersion: 4 };
  const storage: Record<string, unknown> = { pairing: saved };
  const calls: string[] = [];
  const sockets: string[] = [];
  let receive!: (action: SettingsAction, from: typeof sender) => Promise<SettingsStatus>;
  let now = 0;
  let reply: unknown;
  const messenger = {
    runtime: {
      id: sender.id,
      getURL: (path: string) => origin + "/" + path,
      getManifest: () => manifest,
      getBrowserInfo: async () => ({ version: "162.0" }),
      sendNativeMessage: async (_name: string, request: NativeRequest) => {
        calls.push(request.type);
        if (!reply) throw new Error("not installed");
        return reply;
      },
      onInstalled: { addListener() {} },
      onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
    },
    permissions: {
      getAll: async () => ({ permissions: [] }),
      onAdded: { addListener() {} }, onRemoved: { addListener() {} },
    },
    storage: { local: {
      get: async () => storage,
      set: async (data: object) => Object.assign(storage, data),
      remove: async (key: string) => delete storage[key],
    } },
  };
  runInNewContext(background, {
    messenger, crypto, TextEncoder, AbortController, setTimeout, clearTimeout, setInterval, clearInterval,
    Date: class extends Date { static now() { return now; } },
    WebSocket: class { constructor(url: string) { sockets.push(url); } close() {} },
  });
  const status = () => receive({ type: "status" }, sender);
  const pair = () => receive({ type: "pair" }, sender);
  expect(await status()).toMatchObject({ paired: true, port, state: "connecting" });
  expect(calls).toEqual([]);
  expect(sockets).toEqual([`ws://127.0.0.1:${port}/bridge`]);
  await receive({ type: "disconnect" }, sender);
  expect((await status()).discovery).toBe("missing");
  await expect(pair()).rejects.toThrow();
  reply = { state: "paired", port, pairingKey: saved.pairingKey };
  now += 5000;
  expect((await status()).discovery).toBe("untrusted");
  expect(JSON.stringify(await status())).not.toContain(saved.pairingKey);
  await expect(pair()).rejects.toThrow();
  for (const invalid of [
    { state: "paired", port: port + 1, pairingKey: saved.pairingKey },
    { state: "paired", port, pairingKey: "bad" },
    { state: "paired", port, pairingKey: saved.pairingKey, token: nonce() },
    { state: "offline" },
  ]) {
    now += 5000;
    reply = { state: "ready", port };
    expect((await status()).discovery).toBe("ready");
    reply = invalid;
    await expect(pair()).rejects.toThrow();
    await expect(pair()).rejects.toThrow();
    expect(storage.pairing).toBeUndefined();
    expect(sockets.length).toBe(1);
  }
});

test("only the settings page can pair, invalid server proofs disclose nothing, disconnect forgets keys", async () => {
  const sockets: MockSocket[] = [];
  class MockSocket {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = 1;
    sent: string[] = [];
    onopen!: () => void;
    onmessage!: (event: { data: string }) => Promise<void>;
    onclose!: (event: { code: number }) => void;
    constructor(public url: string) { sockets.push(this); }
    send(frame: string) { this.sent.push(frame); }
    close(code: number) {
      this.readyState = 3;
      this.onclose({ code });
    }
  }
  const origin = "moz-extension://" + crypto.randomUUID();
  const sender = { id: "test", url: origin + "/options/index.html" };
  const nativeCalls: NativeRequest[] = [];
  const legacyPairing = { port: 38173, pairingKey: "aa".repeat(32), consent: true } as const;
  const pairing = { ...legacyPairing, consentVersion: 4 } as const;
  const oldReadOnly = { ...legacyPairing, consentVersion: 2 };
  const storage: Record<string, unknown> = { pairing: oldReadOnly };
  type Sender = typeof sender & { frameId?: number };
  let receive!: {
    (action: OperationLogAction, from: Sender): Promise<OperationLogPage> | undefined;
    (action: AccessAction, from: Sender): Promise<AdminResult> | undefined;
    (action: SettingsAction, from: Sender): Promise<SettingsStatus> | undefined;
    (action: ReviewAction, from: Sender): Promise<ReviewItem[] | { submitted: boolean }> | undefined;
  };
  const grants = new Set(manifest.optional_permissions);
  let onRemoved!: (value: { permissions: string[] }) => void;
  const messenger = {
    runtime: {
      id: sender.id,
      getURL: (path: string) => origin + "/" + path,
      sendNativeMessage: async (name: string, message: NativeRequest) => {
        if (name !== NATIVE_HOST) throw new Error();
        nativeCalls.push(message);
        if (message.type === "discover") return { state: "ready", port: pairing.port };
        return { state: "paired", port: pairing.port, pairingKey: pairing.pairingKey };
      },
      getManifest: () => manifest,
      getBrowserInfo: async () => ({ version: "162.0" }),
      onInstalled: { addListener() {} },
      onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
    },
    permissions: {
      getAll: async () => ({ permissions: [...grants] }),
      onAdded: { addListener() {} },
      onRemoved: { addListener: (listener: typeof onRemoved) => { onRemoved = listener; } },
      contains: async ({ permissions }: { permissions: string[] }) => permissions.every(p => grants.has(p)),
      remove: async ({ permissions }: { permissions: string[] }) => permissions.every(p => grants.delete(p)),
    },
    storage: {
      local: {
        get: async () => storage,
        set: async (data: object) => Object.assign(storage, data),
        remove: async (key: string) => delete storage[key],
      },
    },
    accounts: {
      list: async () => [
        { id: "a", name: "Allowed", type: "imap" },
        { id: "b", name: "Hidden", type: "pop3" },
      ],
    },
  };
  runInNewContext(background, {
    messenger, WebSocket: MockSocket, crypto, TextEncoder, AbortController, structuredClone,
    setTimeout, clearTimeout, setInterval, clearInterval,
  });
  const status = () => receive({ type: "status" }, sender)!;
  const pair: SettingsAction = { type: "pair" };
  const history: OperationLogAction = { type: "history.list" };
  const operationId = crypto.randomUUID();
  storage.operationJournal = [{
    created: Date.now(), key: JSON.stringify(["work", ["private-account"], operationId]), digest: "private-digest",
    receipt: { kind: "move", operationId, results: ["moved"], state: "completed" },
  }];
  try {
    await expect(receive(history, sender)!).rejects.toThrow();
    await expect(receive(pair, sender)!).rejects.toThrow();
    expect(await status()).toMatchObject({ paired: false, discovery: "ready", port: pairing.port, needsNewConsent: true });
    expect(JSON.stringify(await status())).not.toContain(pairing.pairingKey);
    expect(storage.pairing).toBeUndefined();
    expect(grants.size).toBe(0);
    for (const rejected of [legacyPairing, oldReadOnly, pairing, { ...pairing, consent: false }]) {
      await expect(receive({ type: "pair", pairing: rejected } as SettingsAction, sender)!).rejects.toThrow();
    }
    expect(receive(pair, { ...sender, url: "https://example.com/" })).toBeUndefined();
    expect(receive(pair, { ...sender, id: "other" })).toBeUndefined();
    expect(receive(pair, { ...sender, frameId: 1 })).toBeUndefined();
    expect(nativeCalls).toEqual([{ type: "discover", version: PROTOCOL_VERSION, origin,
      extensionVersion: manifest.version, thunderbirdVersion: "162.0" }]);
    expect(sockets).toHaveLength(0);
    await receive(pair, sender);
    // Read locally even while reconnecting. No approval rights or account IDs leave the journal.
    expect(await receive(history, sender)).toEqual({ retention: 90, total: 1, items: [{
      created: expect.any(Number), clientId: "work", operationId, kind: "move", total: 1, succeeded: 1,
      mode: "unknown", state: "completed",
    }] });
    expect((await status()).needsNewConsent).toBe(false);
    expect(storage.pairing).toEqual(pairing);
    expect(nativeCalls).toHaveLength(2);
    expect(nativeCalls[1]).toEqual({ ...nativeCalls[0]!, type: "pair", port: pairing.port });
    await expect(receive(pair, sender)!).rejects.toThrow();
    for (const permission of manifest.optional_permissions) grants.add(permission);
    const automatic = { type: "confirmation", kind: "delete", required: false } as const;
    expect(receive(automatic, { ...sender, url: origin + "/review/index.html" })).toBeUndefined();
    expect(receive(automatic, { ...sender, frameId: 1 })).toBeUndefined();
    expect((await status()).confirmations).toEqual({
      move: true, archive: true, mark: true, tags: true, draft: true, reply: true, send: true,
      trash: true, delete: true, emptyTrash: true,
    });
    expect((await receive(automatic, sender)!).confirmations.delete).toBe(false);
    await receive({ ...automatic, kind: "mark" }, sender);
    const reset = { type: "confirmation.reset" } as const;
    expect(receive(reset, { ...sender, url: origin + "/review/index.html" })).toBeUndefined();
    expect((await receive(reset, sender)!).confirmations).toMatchObject({ mark: true, delete: true });
    expect(storage.deletionConfirmations).toBeUndefined();
    await receive(automatic, sender);
    grants.delete("messagesDelete");
    onRemoved({ permissions: ["messagesDelete"] });
    expect((await status()).confirmations.delete).toBe(true);
    await expect(receive(automatic, sender)!).rejects.toThrow();
    await receive({ ...automatic, kind: "trash" }, sender);
    await receive({ ...automatic, kind: "send" }, sender);
    expect((await status()).confirmations).toMatchObject({ send: false, draft: true, reply: true });
    grants.delete("compose.save");
    onRemoved({ permissions: ["compose.save"] });
    await Bun.sleep(0);
    expect(grants.has("compose.send")).toBe(false);
    expect((await status()).confirmations).toMatchObject({ send: true, trash: false });
    grants.add("compose.save");
    grants.add("compose.send");
    const first = sockets[0]!;
    expect(first.url).toBe("ws://127.0.0.1:38173/bridge");
    first.onopen();
    await first.onmessage({ data: JSON.stringify({
      type: "challenge", serverNonce: "bb".repeat(32), proof: "cc".repeat(32),
    }) });
    expect(first.sent).toHaveLength(1);
    expect(JSON.parse(first.sent[0]!).type).toBe("hello");
    expect(first.sent[0]).not.toContain(pairing.pairingKey);
    expect((await status()).state).toBe("auth_failed");
    expect(JSON.stringify(await status())).not.toContain(pairing.pairingKey);

    await receive({ type: "reconnect" }, sender);
    expect(sockets).toHaveLength(2);
    first.onclose({ code: 4406 });
    expect((await status()).state).toBe("connecting");

    const second = sockets[1]!;
    second.onopen();
    const serverNonce = nonce();
    const proof = await makeProof(pairing.pairingKey, "server", JSON.parse(second.sent[0]!), serverNonce);
    await second.onmessage({ data: JSON.stringify({ type: "challenge", serverNonce, proof }) });
    await second.onmessage({ data: JSON.stringify({ type: "ready" }) });
    expect((await status()).state).toBe("connected");
    const review = { ...sender, url: origin + "/review/index.html" };
    const list = { type: "review.list" } as const;
    expect(receive(list, sender)).toBeUndefined();
    expect(receive(pair, review)).toBeUndefined();
    expect(receive(list, { ...review, frameId: 1 })).toBeUndefined();
    expect(receive(list, { ...review, id: "untrusted" })).toBeUndefined();
    expect(receive(list, { ...review, url: review.url + "?approve=1" })).toBeUndefined();
    expect(await receive(list, review)).toEqual([]);
    const approve = { type: "review.decide", reviewId: nonce(), decision: "approve" } as const;
    expect(receive(approve, sender)).toBeUndefined();
    await expect(receive(approve, review)!).rejects.toThrow();
    const requestId = crypto.randomUUID();
    await second.onmessage({ data: JSON.stringify({
      type: "request", requestId, clientId: "default", accountIds: ["a"], method: "accounts.list", params: {},
    }) });
    expect(JSON.parse(second.sent[2]!)).toEqual({
      type: "result", requestId, method: "accounts.list",
      result: { accounts: [{ id: "a", name: "Allowed", type: "imap" }] },
    });
    const revision = crypto.randomUUID();
    const token = nonce();
    const access: AccessAction = { type: "access", command: { action: "token", clientId: "default", revision } };
    for (const other of [review, { ...sender, id: "other" }, { ...sender, frameId: 1 },
      { ...sender, url: sender.url + "?token" }]) {
      expect(receive(access, other)).toBeUndefined();
      expect(receive(history, other)).toBeUndefined();
      expect(receive({ type: "history.retention", previous: 90, retention: 0 }, other)).toBeUndefined();
    }
    expect(await receive({ type: "history.retention", previous: 90, retention: 0 }, sender))
      .toEqual({ retention: 0, total: 0, items: [] });
    expect((await status()).historyRetention).toBe(0);
    expect((await receive({ type: "history.retention", previous: 0, retention: 7 }, sender))?.total).toBe(0);
    expect((await status()).historyRetention).toBe(7);
    const request = receive(access, sender);
    await Bun.sleep(0);
    const frame = JSON.parse(second.sent[3]!);
    expect(frame).toMatchObject({ type: "admin", command: access.command });
    const result: AdminResult = { ok: true, revision, enabled: true, token,
      clients: [{ clientId: "default", allowChanges: true, accountCount: null }] };
    await second.onmessage({ data: JSON.stringify({ type: "adminResult", requestId: frame.requestId, result }) });
    expect(await request).toEqual(result);
    expect(JSON.stringify(await status())).not.toContain(token);
    expect(JSON.stringify(storage)).not.toContain(token);
    expect(JSON.stringify(second.sent)).not.toContain(token);
  } finally {
    await receive({ type: "disconnect" }, sender);
  }
  expect(sockets[1]!.readyState).toBe(3);
  expect((await status()).paired).toBe(false);
  expect(storage.pairing).toBeUndefined();
  expect(storage.deletionConfirmations).toBeUndefined();
  await expect(receive(history, sender)!).rejects.toThrow();
  expect(grants.size).toBe(0);
});
