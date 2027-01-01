import { DEFAULT_PORT, pairingKeySchema } from "@thunder-mcp/protocol";
import { BridgeClient } from "./bridge/client";
import { createMailSession } from "./mail";
import { confirmations } from "./confirmation";
import { operations } from "./operations/manager";
import { REVIEW_PAGE } from "./review";
import {
  CONSENT_VERSION, DRAFT_PERMISSIONS, OPTIONAL_PERMISSIONS,
  type Pairing, type SettingsAction, type SettingsStatus,
} from "./settings";

const { runtime, storage } = messenger;
let client: BridgeClient;
let pairing: Pairing | undefined;
let needsNewConsent = false;

function isPairing(value: unknown): value is Pairing {
  if (typeof value !== "object" || !value) return false;
  const { port, pairingKey, consent, consentVersion } = value as Partial<Pairing>;
  return consent === true && consentVersion === CONSENT_VERSION &&
    typeof port === "number" && Number.isInteger(port) &&
    port >= 1024 && port <= 65535 && pairingKeySchema.safeParse(pairingKey).success;
}

async function initialize() {
  client = new BridgeClient({
    thunderbirdVersion: (await runtime.getBrowserInfo()).version,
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
  void confirmations.revoke(change.permissions ?? []).catch(() => console.error("请检查删除确认设置。"));
});

async function handle(action: SettingsAction): Promise<SettingsStatus> {
  switch (action.type) {
    case "pair":
      if (pairing || !isPairing(action.pairing)) throw new Error("配对参数无效或已配对");
      await confirmations.reset();
      await storage.local.set({ pairing: action.pairing });
      pairing = action.pairing;
      needsNewConsent = false;
      client.connect(pairing);
      break;
    case "disconnect":
      await unpair();
      break;
    case "reconnect":
      if (pairing) client.connect(pairing);
      break;
    case "confirmation":
      if (!pairing) throw new Error("请先配对");
      await confirmations.set(action.kind, action.required);
      break;
  }

  // Never return a saved key to the settings page.
  return { port: pairing?.port ?? DEFAULT_PORT, paired: !!pairing, needsNewConsent, state: client.state,
    confirmations: confirmations.current(), accessRevision: client.accessRevision };
}

// Serialize startup and changes from multiple settings tabs.
let queue = initialize().catch(() => {
  console.error("Thunder MCP 无法载入本地配置，请重新加载扩展。");
});
runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== runtime.id || (sender.frameId ?? 0) !== 0 || !message) return;
  if (message.type === "review.list" || message.type === "review.decide") {
    if (sender.url !== runtime.getURL(REVIEW_PAGE) || client?.state !== "connected") return;
    if (message.type === "review.list") return operations.listPending();
    const { reviewId, decision } = message;
    if (typeof reviewId !== "string" || (decision !== "approve" && decision !== "reject")) return;
    return operations.decide(reviewId, decision).then(() => ({ submitted: true }));
  }
  if (sender.url !== runtime.getURL("options/index.html")) return;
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
    if (reason === "install" || (reason === "update" && needsNewConsent)) {
      return runtime.openOptionsPage();
    }
  });
});
