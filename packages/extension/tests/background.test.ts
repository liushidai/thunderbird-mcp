import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { makeProof, nonce, type AdminResult } from "@thunder-mcp/protocol";
import type { AccessAction, SettingsAction, SettingsStatus } from "../src/settings";
import type { ReviewAction, ReviewItem } from "../src/review";
import manifest from "../manifest.json";

const build = await Bun.build({
  entrypoints: [join(import.meta.dir, "../src/background.ts")],
  format: "iife",
  target: "browser",
  throw: true,
});
const background = await build.outputs[0]!.text();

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
  const sender = { id: "test", url: "moz-extension://test/options/index.html" };
  const legacyPairing = { port: 38173, pairingKey: "aa".repeat(32), consent: true } as const;
  const pairing = { ...legacyPairing, consentVersion: 4 } as const;
  const oldReadOnly = { ...legacyPairing, consentVersion: 2 };
  const storage: Record<string, unknown> = { pairing: oldReadOnly };
  type Sender = typeof sender & { frameId?: number };
  let receive!: {
    (action: AccessAction, from: Sender): Promise<AdminResult> | undefined;
    (action: SettingsAction, from: Sender): Promise<SettingsStatus> | undefined;
    (action: ReviewAction, from: Sender): Promise<ReviewItem[] | { submitted: boolean }> | undefined;
  };
  const grants = new Set(manifest.optional_permissions);
  let onRemoved!: (value: { permissions: string[] }) => void;
  const messenger = {
    runtime: {
      id: sender.id,
      getURL: (path: string) => "moz-extension://test/" + path,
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
    messenger, WebSocket: MockSocket, crypto, TextEncoder, AbortController,
    setTimeout, clearTimeout, setInterval, clearInterval,
  });
  const status = () => receive({ type: "status" }, sender)!;
  const pair: SettingsAction = { type: "pair", pairing };
  try {
    expect(await status()).toMatchObject({ paired: false, needsNewConsent: true });
    expect(storage.pairing).toBeUndefined();
    expect(grants.size).toBe(0);
    for (const rejected of [legacyPairing, oldReadOnly, { ...pairing, consent: false }]) {
      await expect(receive({ type: "pair", pairing: rejected } as SettingsAction, sender)!).rejects.toThrow();
    }
    expect(receive(pair, { ...sender, url: "https://example.com/" })).toBeUndefined();
    expect(receive(pair, { ...sender, id: "other" })).toBeUndefined();
    expect(sockets).toHaveLength(0);
    await receive(pair, sender);
    expect((await status()).needsNewConsent).toBe(false);
    expect(storage.pairing).toEqual(pairing);
    for (const permission of manifest.optional_permissions) grants.add(permission);
    const automatic = { type: "confirmation", kind: "delete", required: false } as const;
    expect(receive(automatic, { ...sender, url: "moz-extension://test/review/index.html" })).toBeUndefined();
    expect(receive(automatic, { ...sender, frameId: 1 })).toBeUndefined();
    expect((await status()).confirmations).toEqual({ trash: true, delete: true, emptyTrash: true });
    expect((await receive(automatic, sender)!).confirmations.delete).toBe(false);
    grants.delete("messagesDelete");
    onRemoved({ permissions: ["messagesDelete"] });
    expect((await status()).confirmations.delete).toBe(true);
    await expect(receive(automatic, sender)!).rejects.toThrow();
    await receive({ ...automatic, kind: "trash" }, sender);
    grants.delete("compose.save");
    onRemoved({ permissions: ["compose.save"] });
    await Bun.sleep(0);
    expect(grants.has("compose.send")).toBe(false);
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
    const review = { ...sender, url: "moz-extension://test/review/index.html" };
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
    }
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
  expect(grants.size).toBe(0);
});
