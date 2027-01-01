import type { BridgeState } from "../../bridge/client";
import {
  CONSENT_VERSION, DRAFT_PERMISSIONS, type OptionalPermission, type SettingsAction, type SettingsStatus,
} from "../../settings";
import { notifyReview } from "../../review";
import { createAccessControls } from "./access";
import { createConfirmationControls } from "./confirmation";
import { readPairingFile } from "./templates";

const descriptions: Record<BridgeState, [string, string]> = {
  disconnected: ["未配对", "启动本机 Thunder MCP 服务，输入安装时生成的扩展配对密钥。"],
  connecting: ["连接中", "正在验证本机服务与扩展的身份。"],
  connected: ["已连接", "已连接到本机服务。可以管理客户端、令牌和邮件权限。"],
  retrying: ["等待服务", "正在自动重试。请检查本机服务是否已启动，端口是否一致。"],
  auth_failed: ["验证失败", "请核对配对密钥及已绑定的 Thunderbird 配置文件。要重新输入，请先解除配对。"],
  version_mismatch: ["版本不兼容", "请将扩展和本机服务更新到兼容的版本。"],
  in_use: ["连接已占用", "已有扩展连接到此服务，正在自动重试。"],
  protocol_error: ["连接异常", "请检查本机端口是否允许连接，并确认此端口运行的是 Thunder MCP。"],
};

const form = document.querySelector<HTMLFormElement>("#settings")!;
const actions = document.getElementById("actions")!;
const status = document.getElementById("status")!;
const detail = document.getElementById("detail")!;
const access = createAccessControls();
const confirmationControls = createConfirmationControls(send);
const port = document.querySelector<HTMLInputElement>("#port")!;
const key = document.querySelector<HTMLInputElement>("#key")!;
const consent = document.querySelector<HTMLInputElement>("#consent")!;
const pair = document.querySelector<HTMLButtonElement>("#pair")!;
const reconnect = document.querySelector<HTMLButtonElement>("#reconnect")!;
const disconnect = document.querySelector<HTMLButtonElement>("#disconnect")!;
const error = document.getElementById("error")!;
const review = document.querySelector<HTMLButtonElement>("#review")!;

document.getElementById("version")!.textContent = `v${messenger.runtime.getManifest().version}`;

function render(result: SettingsStatus): void {
  if (status.dataset.state !== result.state) {
    status.dataset.state = result.state;
    [status.textContent, detail.textContent] = descriptions[result.state];
    if (result.needsNewConsent) {
      detail.textContent = "新版本支持下载附件。旧配对已失效，请确认下方数据共享范围后重新配对。";
    }
  }
  if (result.paired) {
    form.reset();
    void refreshGrants();
  } else if (form.hidden) {
    port.value = String(result.port);
  }
  actions.hidden = !result.paired;
  form.hidden = result.paired;
  access.render(result);
  confirmationControls.render(result);
}

function permissionControl(id: string, label: string, permissions: OptionalPermission[]) {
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
      error.textContent = "无法更改权限，请在扩展管理器中核对。";
      error.hidden = false;
    } finally {
      changingGrant = false;
      await refreshGrants();
    }
  });
  return { id, label, permissions, button, description };
}

let changingGrant = false;
let granted = new Set<string>();
let grantRevision = 0;
const permissionControls = [
  permissionControl("move", "移动", ["messagesMove"]),
  permissionControl("update", "标记", ["messagesUpdate"]),
  permissionControl("draft", "起草", [...DRAFT_PERMISSIONS]),
  permissionControl("send", "发送", ["compose.send"]),
  permissionControl("delete", "永久删除", ["messagesDelete"]),
];

async function refreshGrants() {
  if (changingGrant) return;
  const revision = ++grantRevision;
  try {
    const result = await messenger.permissions.getAll();
    if (revision !== grantRevision || changingGrant) return;
    granted = new Set(result.permissions);
    confirmationControls.setGrants(granted);
    const drafts = DRAFT_PERMISSIONS.every(p => granted.has(p));
    for (const { id, label, permissions, button, description } of permissionControls) {
      const enabled = permissions.every(p => granted.has(p));
      button.toggleAttribute("data-enabled", enabled);
      button.textContent = (enabled ? "关闭" : "开启") + label;
      button.disabled = id === "send" && !drafts && !enabled;
      description.toggleAttribute("data-enabled", enabled);
      description.textContent = button.disabled ? "请先开启起草" : enabled ? "已开启" : "未开启";
    }
  } catch {
    confirmationControls.setGrants(new Set());
    for (const { button, description } of permissionControls) {
      button.disabled = true;
      description.textContent = "权限检查失败，请在扩展管理器中核对。";
    }
  }
}

let busy = false;
let revision = 0;

async function send(action: SettingsAction): Promise<void> {
  if (busy) return;
  const latest = ++revision;
  if (action.type !== "status") {
    busy = true;
    pair.disabled = disconnect.disabled = reconnect.disabled = true;
    error.hidden = true;
  }
  try {
    const result = await messenger.runtime.sendMessage(action);
    if (latest === revision) render(result);
  } catch {
    if (latest === revision) {
      error.textContent = "无法更新连接设置，请重新打开此页面或重新加载扩展。";
      error.hidden = false;
    }
  } finally {
    if (latest === revision) {
      busy = false;
      pair.disabled = disconnect.disabled = reconnect.disabled = false;
    }
  }
}

const importFile = document.querySelector<HTMLInputElement>("#pairing-file")!;
document.getElementById("import-pairing")!.addEventListener("click", event => {
  if (event.isTrusted && !busy && !form.hidden) importFile.click();
});
importFile.addEventListener("change", async event => {
  const file = importFile.files?.[0];
  importFile.value = "";
  if (!event.isTrusted || !file || form.hidden || busy) return;
  key.value = "";
  consent.checked = false;
  try {
    if (file.size > 4 * 1024 * 1024) throw new Error();
    const info = readPairingFile(await file.text());
    if (form.hidden || busy) return;
    port.value = String(info.port);
    key.value = info.pairingKey;
    error.hidden = true;
  } catch {
    error.textContent = "请在本机选择 Thunder MCP 生成的有效 config.json。";
    error.hidden = false;
  }
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!consent.checked || !form.reportValidity()) return;
  void send({
    type: "pair",
    pairing: {
      port: port.valueAsNumber,
      pairingKey: key.value,
      consent: true,
      consentVersion: CONSENT_VERSION,
    },
  });
});
reconnect.addEventListener("click", () => void send({ type: "reconnect" }));
disconnect.addEventListener("click", () => void send({ type: "disconnect" }));
review.addEventListener("click", () => {
  void notifyReview().catch(() => {
    error.textContent = "无法打开确认页面，请重新加载扩展。";
    error.hidden = false;
  });
});

function refresh() {
  if (!document.hidden) void send({ type: "status" });
}
document.addEventListener("visibilitychange", refresh);
setInterval(refresh, 2000);
void send({ type: "status" });
