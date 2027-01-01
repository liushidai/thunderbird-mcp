import type { BridgeState } from "../../bridge/client";
import {
  DRAFT_PERMISSIONS, OPTIONS_PAGE, type OptionalPermission, type SettingsAction, type SettingsStatus,
} from "../../settings";
import { notifyReview } from "../../review";
import { createAccessControls } from "./access";
import { createConfirmationControls } from "./confirmation";
import { createHistory } from "./history";
import { initLanguage, onLanguageChange, t } from "../language";

initLanguage();

type Description = [title: string, detail: string, titleEn: string, detailEn: string];
const descriptions: Record<BridgeState, Description> = {
  disconnected: ["未连接", "正在等待本机 Thunder MCP 服务。",
    "Disconnected", "Waiting for the local Thunder MCP service."],
  connecting: ["连接中", "正在验证本机服务与扩展的身份。",
    "Connecting", "Verifying the local service and the extension."],
  connected: ["已连接", "Thunderbird 已连接到这台电脑上的 Thunder MCP。",
    "Connected", "Thunderbird is connected to Thunder MCP on this computer."],
  retrying: ["等待服务", "请启动本机服务。扩展会自动重连。",
    "Waiting for service", "Start the local service. The extension will reconnect automatically."],
  auth_failed: ["验证失败", "请核对已绑定的 Thunderbird 配置文件。如需重新配对，请先解除配对。",
    "Verification failed", "Check the paired Thunderbird profile. To pair again, unpair first."],
  version_mismatch: ["版本不兼容", "请将扩展和本机服务更新到兼容的版本。",
    "Incompatible versions", "Update the extension and local service to compatible versions."],
  in_use: ["连接已占用", "已有扩展连接到此服务，正在自动重试。",
    "Connection in use", "An extension is already connected to this service. Retrying automatically."],
  protocol_error: ["连接异常", "请检查本机端口是否允许连接，并确认此端口运行的是 Thunder MCP。",
    "Connection error", "Check that the local port accepts connections and is running Thunder MCP."],
};

type Discovery = NonNullable<SettingsStatus["discovery"]>;
const discoveryMessages: Record<Discovery, Description> = {
  searching: ["正在查找", "正在查找本机 Thunder MCP 服务。",
    "Searching", "Looking for the local Thunder MCP service."],
  ready: ["等待配对", "已验证本机服务，配对后即可接入客户端。",
    "Ready to pair", "Local service verified. Pair to connect your MCP clients."],
  missing: ["未找到服务", "请安装或更新 Thunder MCP 配对助手。Windows 用户请运行安装包中的 Install.cmd。",
    "Service not found", "Install or update the Thunder MCP pairing helper. On Windows, run Install.cmd from the package."],
  offline: ["服务未启动", "请启动本机 Thunder MCP 服务，扩展将自动重试。",
    "Service offline", "Start the local Thunder MCP service. The extension will retry automatically."],
  mismatch: descriptions.version_mismatch,
  untrusted: ["验证失败", "无法验证本机服务，请检查安装来源。",
    "Verification failed", "Could not verify the local service. Check where you installed it from."],
  in_use: ["已被占用", "服务已绑定其他 Thunderbird 配置文件，请切回原配置文件。",
    "Already paired", "This service is paired with another Thunderbird profile. Switch back to that profile."],
};

const settings = document.getElementById("settings")!;
const serviceAddress = document.getElementById("service-address")!;
const actions = document.getElementById("actions")!;
const status = document.getElementById("status")!;
const detail = document.getElementById("detail")!;
const access = createAccessControls();
const confirmationControls = createConfirmationControls(send);
const pair = document.querySelector<HTMLButtonElement>("#pair")!;
const reconnect = document.querySelector<HTMLButtonElement>("#reconnect")!;
const disconnect = document.querySelector<HTMLButtonElement>("#disconnect")!;
const error = document.getElementById("error")!;
const review = document.querySelector<HTMLButtonElement>("#review")!;
const offline = document.getElementById("offline")!;
const historyPanel = createHistory();
const panels = ["access", "tokens", "permissions", "confirmation", "history", "connection"] as const;
type Panel = typeof panels[number];
let currentPanel: Panel = "access";
const accessPages = document.getElementById("access-pages")!;

function selectPanel(name: Panel, focus = false) {
  currentPanel = name;
  for (const panel of panels) {
    const active = panel === name;
    const tab = document.getElementById("tab-" + panel)!;
    tab.ariaSelected = String(active);
    tab.tabIndex = active ? 0 : -1;
    document.getElementById("view-" + panel)!.hidden = !active;
    if (active && focus) tab.focus();
  }
  accessPages.hidden = name !== "access" && name !== "tokens";
  offline.hidden = accessPages.hidden || status.dataset.state === "connected";
  historyPanel.setActive(name === "history");
}

panels.forEach((name, index) => {
  const tab = document.getElementById("tab-" + name)!;
  tab.addEventListener("click", () => selectPanel(name));
  tab.addEventListener("keydown", event => {
    const next = event.key === "Home" ? 0 : event.key === "End" ? panels.length - 1
      : event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    selectPanel(panels[(next + panels.length) % panels.length]!, true);
  });
});
selectPanel("access");
document.getElementById("go-connection")!.addEventListener("click", () => selectPanel("connection", true));
document.getElementById("go-tokens")!.addEventListener("click", () => selectPanel("tokens", true));
document.getElementById("go-confirmation")!.addEventListener("click", () => selectPanel("confirmation", true));

document.getElementById("version")!.textContent = `v${messenger.runtime.getManifest().version}`;

let connection: Description | undefined;
let needsConsent = false;
let pairing = false;
let errorText: [string, string] | undefined;

function showError(zh: string, en: string) {
  errorText = [zh, en];
  error.textContent = t(zh, en);
  error.hidden = false;
}

// Thunderbird's Add-ons Manager hosts the options page outside a normal tab.
// Keep the same extension URL and sender checks for both ways of opening it.
const openInTab = document.querySelector<HTMLButtonElement>("#open-in-tab")!;
void messenger.tabs?.getCurrent().then(tab => {
  openInTab.hidden = !!tab;
}).catch(() => { /* The inline settings still work without this shortcut. */ });
openInTab.addEventListener("click", async event => {
  if (!event.isTrusted || openInTab.hidden || openInTab.disabled || document.hidden || window.top !== window) return;
  openInTab.disabled = true;
  try {
    await messenger.tabs.create({ url: messenger.runtime.getURL(OPTIONS_PAGE) });
  } catch {
    showError("无法打开新标签页。仍可在此处修改设置。", "Couldn’t open a new tab. You can still use these settings here.");
  } finally {
    openInTab.disabled = false;
  }
});

function renderConnectionText() {
  if (!connection) return;
  const [title, message, titleEn, messageEn] = connection;
  const label = t(title, titleEn);
  if (status.textContent !== label) status.textContent = label;
  const prefix = needsConsent ? t("旧配对已失效，请重新授权。", "Your previous pairing has expired. Please pair again. ") : "";
  detail.textContent = prefix + t(message, messageEn);
  document.getElementById("offline-detail")!.textContent = detail.textContent;
  document.getElementById("service-detail")!.textContent = detail.textContent;
}

function render(result: SettingsStatus): void {
  const validPort = Number.isInteger(result.port) && result.port >= 1024 && result.port <= 65535;
  const discovery = result.discovery === "ready" && !validPort ? "untrusted" : result.discovery ?? "searching";
  const ready = !result.paired && discovery === "ready";
  connection = result.paired ? descriptions[result.state] : discoveryMessages[discovery];
  needsConsent = !result.paired && result.needsNewConsent;
  status.dataset.state = result.state;
  if (result.paired) delete status.dataset.discovery;
  else status.dataset.discovery = discovery;
  renderConnectionText();
  serviceAddress.hidden = !ready;
  serviceAddress.textContent = ready ? "127.0.0.1:" + result.port : "";
  pair.disabled = !ready || document.hidden;
  if (result.paired) {
    document.getElementById("paired-address")!.textContent = "127.0.0.1:" + result.port;
    historyPanel.sync(result.historyRetention);
    void refreshGrants();
  } else if (currentPanel !== "access") selectPanel("access");
  review.hidden = !result.paired;
  offline.hidden = accessPages.hidden || result.state === "connected";
  actions.hidden = !result.paired;
  settings.hidden = result.paired;
  access.render(result);
  confirmationControls.render(result);
}

function permissionControl(id: string, permissions: OptionalPermission[]) {
  const button = document.querySelector<HTMLButtonElement>("#toggle-" + id)!;
  const description = document.getElementById(id + "-status")!;
  button.addEventListener("click", async (event) => {
    if (!event.isTrusted || button.disabled || actions.hidden || busy || changingGrant) return;
    changingGrant = true;
    for (const control of permissionControls) control.button.disabled = true;
    try {
      // Request inside the trusted click, before any await, to preserve user activation.
      if (button.hasAttribute("data-enabled")) {
        const revoke = [...permissions];
        if (id === "draft" && granted.has("compose.send")) revoke.push("compose.send");
        await messenger.permissions.remove({ permissions: revoke });
      } else {
        if (id === "send" && !DRAFT_PERMISSIONS.every(p => granted.has(p))) return;
        await messenger.permissions.request({ permissions });
      }
    } catch {
      showError("无法更改权限，请在扩展管理器中核对。", "Could not change permissions. Check the Add-ons Manager.");
    } finally {
      changingGrant = false;
      await refreshGrants();
    }
  });
  return { id, permissions, button, description };
}

let changingGrant = false;
let granted = new Set<string>();
let grantRevision = 0;
let grantState: "loading" | "ready" | "error" = "loading";
const permissionControls = [
  permissionControl("move", ["messagesMove"]),
  permissionControl("update", ["messagesUpdate"]),
  permissionControl("draft", [...DRAFT_PERMISSIONS]),
  permissionControl("send", ["compose.send"]),
  permissionControl("delete", ["messagesDelete"]),
];

function renderGrantText() {
  if (grantState === "loading") return;
  for (const { id, button, description } of permissionControls) {
    const enabled = button.hasAttribute("data-enabled");
    description.textContent = grantState === "error"
      ? t("无法读取权限", "Permission unknown")
      : id === "send" && !enabled && !DRAFT_PERMISSIONS.every(p => granted.has(p))
        ? t("先开启起草", "Enable drafting first")
        : enabled ? t("已开启", "Enabled") : t("未开启", "Disabled");
  }
}

async function refreshGrants() {
  if (changingGrant) return;
  const revision = ++grantRevision;
  try {
    const result = await messenger.permissions.getAll();
    if (revision !== grantRevision || changingGrant) return;
    granted = new Set(result.permissions);
    grantState = "ready";
    confirmationControls.setGrants(granted);
    const drafts = DRAFT_PERMISSIONS.every(p => granted.has(p));
    for (const { id, permissions, button, description } of permissionControls) {
      const enabled = permissions.every(p => granted.has(p));
      button.ariaChecked = String(enabled);
      button.toggleAttribute("data-enabled", enabled);
      button.disabled = id === "send" && !drafts && !enabled;
      description.toggleAttribute("data-enabled", enabled);
    }
  } catch {
    if (revision !== grantRevision || changingGrant) return;
    grantState = "error";
    confirmationControls.setGrants(new Set());
    for (const { button } of permissionControls) button.disabled = true;
  }
  renderGrantText();
}

function renderPairButton() {
  pair.textContent = pairing ? t("正在配对…", "Pairing…") : t("允许配对", "Allow pairing");
}

onLanguageChange(() => {
  renderConnectionText();
  renderGrantText();
  renderPairButton();
  if (errorText && !error.hidden) error.textContent = t(...errorText);
});

let busy = false;
let polling = false;
let statusFailed = false;
let revision = 0;

async function send(action: SettingsAction): Promise<void> {
  if (busy || (action.type === "status" && polling)) return;
  const latest = ++revision;
  if (action.type === "status") {
    polling = true;
  } else {
    busy = true;
    pair.disabled = disconnect.disabled = reconnect.disabled = true;
    pairing = action.type === "pair";
    renderPairButton();
    error.hidden = true;
  }
  try {
    const result = await messenger.runtime.sendMessage(action);
    if (latest === revision) {
      render(result);
      if (statusFailed) error.hidden = true;
      statusFailed = false;
    }
  } catch {
    if (latest === revision) {
      pair.disabled = true;
      statusFailed = action.type === "status";
      if (statusFailed && actions.hidden) {
        status.dataset.discovery = "searching";
        needsConsent = false;
        connection = ["正在重试", "暂时无法获取本机服务状态。", "Retrying", "The local service status is temporarily unavailable."];
        renderConnectionText();
        settings.hidden = false;
        serviceAddress.hidden = true;
        serviceAddress.textContent = "";
      }
      if (statusFailed) showError("正在自动重试。如果问题持续，请重新加载扩展。",
        "Retrying automatically. If the problem continues, reload the extension.");
      else if (action.type === "pair") showError("配对未完成。请确认本机服务正在运行，再次点击允许配对。",
        "Pairing failed. Check that the local service is running, then click Allow pairing again.");
      else if (action.type === "confirmation" || action.type === "confirmation.reset") {
        showError("操作确认设置未能保存。请检查邮件权限和本机存储空间后重试。",
          "Couldn’t save approvals. Check mail permissions and free space, then try again.");
      }
      else showError("无法更新连接设置，请重新打开此页面或重新加载扩展。",
        "Could not update connection settings. Reopen this page or reload the extension.");
    }
  } finally {
    if (action.type === "status") polling = false;
    if (latest === revision) {
      busy = false;
      disconnect.disabled = reconnect.disabled = false;
      if (pairing) {
        pairing = false;
        renderPairButton();
      }
    }
  }
}

pair.addEventListener("click", event => {
  if (!event.isTrusted || !navigator.userActivation.isActive || document.hidden || window.top !== window) return;
  if (busy || settings.hidden || pair.disabled || status.dataset.discovery !== "ready") return;
  void send({ type: "pair" });
});
reconnect.addEventListener("click", () => void send({ type: "reconnect" }));
disconnect.addEventListener("click", event => {
  if (!event.isTrusted || busy || actions.hidden || disconnect.disabled) return;
  if (window.confirm(t("解除配对并撤销所有可选权限？已下载的附件会保留。",
    "Unpair and revoke all optional permissions? Downloaded files will stay on this computer."))) {
    void send({ type: "disconnect" });
  }
});
review.addEventListener("click", () => {
  void notifyReview().catch(() => {
    showError("无法打开确认页面，请重新加载扩展。", "Could not open the review page. Reload the extension.");
  });
});

function refresh() {
  if (document.hidden) pair.disabled = true;
  else void send({ type: "status" });
}
document.addEventListener("visibilitychange", refresh);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && currentPanel === "history") void historyPanel.refresh();
});
setInterval(refresh, 2000);
void send({ type: "status" });
