import {
  DEFAULT_PORT, NATIVE_HOST, PROTOCOL_VERSION, nativeReplySchema, pairingKeySchema,
  type NativeReply, type NativeRequest,
} from "@thunder-mcp/protocol";
import { BridgeClient } from "./bridge/client";
import { createMailSession } from "./mail";
import { confirmations } from "./confirmation";
import { operations } from "./operations/manager";
import { REVIEW_PAGE } from "./review";
import {
  CONSENT_VERSION, DRAFT_PERMISSIONS, OPTIONAL_PERMISSIONS, OPTIONS_PAGE,
  type Pairing, type SettingsAction, type SettingsStatus,
} from "./settings";

const { runtime, storage } = messenger;
let client: BridgeClient;
let pairing: Pairing | undefined;
let needsNewConsent = false;
let discovery: Exclude<NativeReply, { state: "paired" }> | undefined;
let refreshAt = 0;
let browserVersion: string;

async function askHelper(action: { type: "discover" } | { type: "pair"; port: number }): Promise<NativeReply> {
  const request: NativeRequest = {
    ...action, version: PROTOCOL_VERSION, origin: runtime.getURL("").replace(/\/$/, ""),
    extensionVersion: runtime.getManifest().version, thunderbirdVersion: browserVersion,
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      runtime.sendNativeMessage(NATIVE_HOST, request),
      new Promise(resolve => { timer = setTimeout(() => resolve({ state: "offline" }), 5000); }),
    ]);
    return nativeReplySchema.safeParse(response).data ?? { state: "untrusted" };
  } catch {
    return { state: "missing" };
  } finally {
    clearTimeout(timer);
  }
}

async function discover() {
  if (discovery && Date.now() < refreshAt) return;
  const result = await askHelper({ type: "discover" });
  // Cache only a public endpoint or a failure. Each approval rechecks the server.
  discovery = result.state === "paired" ? { state: "untrusted" } : result;
  refreshAt = Date.now() + (discovery.state === "ready" ? 10_000 : 3000);
}

function isPairing(value: unknown): value is Pairing {
  if (typeof value !== "object" || !value) return false;
  const { port, pairingKey, consent, consentVersion } = value as Partial<Pairing>;
  return consent === true && consentVersion === CONSENT_VERSION &&
    typeof port === "number" && Number.isInteger(port) &&
    port >= 1024 && port <= 65535 && pairingKeySchema.safeParse(pairingKey).success;
}

async function initialize() {
  browserVersion = (await runtime.getBrowserInfo()).version;
  client = new BridgeClient({
    thunderbirdVersion: browserVersion,
    extensionVersion: runtime.getManifest().version,
  }, undefined, createMailSession);
  const saved = await storage.local.get("pairing");
  if (isPairing(saved.pairing)) {
    await checkSendPermission();
    await confirmations.load();
    pairing = saved.pairing;
    client.connect(pairing);
  } else if (saved.pairing !== undefined) {
    // Do not upgrade a previous consent to cover new data access.
    needsNewConsent = true;
    await unpair();
  } else {
    await confirmations.reset();
  }
}

async function unpair() {
  discovery = undefined;
  client.disconnect();
  await storage.local.remove("pairing");
  pairing = undefined;
  await confirmations.reset();
  // Keep grants across transient reconnects, but not across a change of owner.
  const optional = runtime.getManifest().optional_permissions ?? [];
  const granted = (await messenger.permissions.getAll()).permissions;
  const permissions = OPTIONAL_PERMISSIONS.filter(p => optional.includes(p) && granted.includes(p));
  if (permissions.length) await messenger.permissions.remove({ permissions });
}

// Handle changes made directly in Thunderbird's Add-ons Manager as well.
async function checkSendPermission() {
  if (!runtime.getManifest().optional_permissions?.includes("compose.send")) return;
  const { permissions } = await messenger.permissions.getAll();
  if (permissions.includes("compose.send") && !DRAFT_PERMISSIONS.every(p => permissions.includes(p))) {
    await messenger.permissions.remove({ permissions: ["compose.send"] });
  }
}

function permissionsChanged({ permissions }: { permissions?: string[] }) {
  if (permissions?.some(p => p.startsWith("compose"))) {
    void checkSendPermission().catch(() => console.error("请检查 Thunderbird 的起草与发送权限。"));
  }
}
messenger.permissions.onAdded.addListener(permissionsChanged);
messenger.permissions.onRemoved.addListener(change => {
  permissionsChanged(change);
  void confirmations.revoke(change.permissions ?? []).catch(() => console.error("请检查操作确认设置。"));
});

async function handle(action: SettingsAction): Promise<SettingsStatus> {
  switch (action.type) {
    case "status":
      if (!pairing) await discover();
      break;
    case "pair": {
      if (pairing || Object.keys(action).length !== 1 || discovery?.state !== "ready") {
        throw new Error("请先发现本机服务");
      }
      const { port } = discovery;
      discovery = undefined;
      const result = await askHelper({ type: "pair", port });
      if (result.state !== "paired" || result.port !== port) throw new Error("无法确认本机服务身份");
      const next: Pairing = { port, pairingKey: result.pairingKey, consent: true, consentVersion: CONSENT_VERSION };
      await confirmations.reset();
      await storage.local.set({ pairing: next });
      pairing = next;
      needsNewConsent = false;
      client.connect(pairing);
      break;
    }
    case "disconnect":
      await unpair();
      break;
    case "reconnect":
      if (pairing) client.connect(pairing);
      break;
    case "confirmation":
    case "confirmation.reset":
      if (!pairing) throw new Error("请先配对");
      if (action.type === "confirmation.reset") await confirmations.reset();
      else await confirmations.set(action.kind, action.required);
      break;
  }

  // Never return a saved key to the settings page.
  const port = pairing?.port ?? (discovery?.state === "ready" ? discovery.port : DEFAULT_PORT);
  return { port, paired: !!pairing, discovery: pairing ? undefined : discovery?.state ?? "searching",
    needsNewConsent, state: client.state,
    confirmations: confirmations.current(), accessRevision: client.accessRevision,
    historyRetention: pairing ? operations.historyRetention : undefined };
}

// Serialize startup and changes from multiple settings tabs.
let queue = initialize().catch(() => {
  console.error("Thunder MCP 无法载入本地配置，请重新加载扩展。");
});
// Enforce retention even if nobody opens the activity tab or sends a request.
const prune = () => void operations.prune().catch(() => console.error("无法清理过期的操作记录。"));
void queue.then(prune);
setInterval(prune, 60 * 60_000);
runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== runtime.id || (sender.frameId ?? 0) !== 0 || !message) return;
  if (message.type === "review.list" || message.type === "review.decide") {
    if (sender.url !== runtime.getURL(REVIEW_PAGE) || client?.state !== "connected") return;
    if (message.type === "review.list") return operations.listPending();
    const { reviewId, decision } = message;
    if (typeof reviewId !== "string" || (decision !== "approve" && decision !== "reject")) return;
    return operations.decide(reviewId, decision).then(() => ({ submitted: true }));
  }
  if (sender.url !== runtime.getURL(OPTIONS_PAGE)) return;
  if (message.type === "history.list" || message.type === "history.retention") {
    // The local journal remains available when the paired service is offline.
    return queue.then(() => {
      if (!pairing) throw new Error("请先配对");
      return operations.history(message);
    });
  }
  if (message.type === "access") {
    const result = queue.then(async () => {
      if (!pairing || client?.state !== "connected") return { ok: false, code: "UNAVAILABLE" } as const;
      return client.admin(message.command);
    });
    queue = result.then(() => {}, () => {});
    return result;
  }
  const result = queue.then(() => handle(message));
  queue = result.then(() => {}, () => {});
  return result;
});
runtime.onInstalled.addListener(({ reason }) => {
  void queue.then(() => {
    if (reason === "install" || (reason === "update" && !pairing)) {
      return runtime.openOptionsPage();
    }
  });
});
