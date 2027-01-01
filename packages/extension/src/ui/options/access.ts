import type { AdminCommand, AdminResult } from "@thunder-mcp/protocol";
import type { SettingsStatus } from "../../settings";
import { connectionTemplate } from "./templates";

type Overview = Omit<Extract<AdminResult, { ok: true }>, "token" | "detail">;
const errorMessages = {
  UNAVAILABLE: "未能核实操作结果，请检查接入设置后再试。",
  NOT_FOUND: "客户端不存在，请重新加载。",
  INVALID: "请检查客户端名称是否重复，账户数量是否超出限制。",
  STALE: "接入设置已更改，请重新加载后核对。",
  SAVE_FAILED: "未能保存。请检查配置文件是否已被其他程序修改，必要时重启本机服务。",
  TOO_LARGE: "接入设置过大，请减少账户数量。",
};

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => el<HTMLInputElement>(id);
const button = (id: string) => el<HTMLButtonElement>(id);

export function createAccessControls() {
  const panel = el("access-panel");
  const controls = el<HTMLFieldSetElement>("access-controls");
  const toggle = button("toggle-access");
  const clients = el<HTMLSelectElement>("client-list");
  const format = el<HTMLSelectElement>("setup-format");
  const editor = el("client-editor");
  const accountList = el("account-list");
  const name = input("client-id");
  const all = input("scope-all");
  const writable = input("client-writes");
  const reload = button("reload-access");
  const state = el("access-state");
  const feedback = el("access-message");
  let data: Overview | undefined;
  let port = 0;
  let online = false;
  let busy = false;
  let generation = 0;

  function message(text = "", failed = false) {
    feedback.textContent = text;
    feedback.toggleAttribute("data-error", failed);
  }

  function refreshButtons() {
    controls.disabled = busy || !data;
    toggle.disabled = busy || !data;
    reload.disabled = busy;
    button("new-client").disabled = !editor.hidden || !data || data.clients.length >= 33;
    clients.disabled = !editor.hidden;
  }

  function showTemplate() {
    const config = connectionTemplate(format.value, port, clients.value);
    el("setup-hint").textContent = config.hint;
    el("setup-preview").textContent = config.text;
  }

  function selectClient() {
    const client = data?.clients.find(c => c.clientId === clients.value);
    if (!client) return;
    const count = client.accountCount;
    el("client-summary").textContent = (client.allowChanges ? "允许修改" : "只读") + " · " +
      (count === null ? "全部账户" : count + " 个账户");
    button("remove-client").hidden = client.clientId === "default";
    editor.hidden = true;
    accountList.replaceChildren();
    el("selected-client").hidden = false;
    showTemplate();
    refreshButtons();
    message();
  }

  function overview(result: Overview, selected: string) {
    data = { ok: true, enabled: result.enabled, revision: result.revision, clients: result.clients };
    toggle.textContent = data.enabled ? "暂停接入" : "恢复接入";
    state.toggleAttribute("data-paused", !data.enabled);
    state.textContent = data.enabled ? "已开启。建议每个应用使用独立令牌。" : "已暂停。所有 MCP 客户端均无法访问，仍可在此管理令牌。";
    reload.hidden = true;
    clients.replaceChildren(...data.clients.map(client => {
      const item = document.createElement("option");
      item.value = client.clientId;
      item.textContent = client.clientId === "default" ? "default（主令牌）" : client.clientId;
      return item;
    }));
    clients.value = data.clients.some(c => c.clientId === selected) ? selected : "default";
    selectClient();
  }

  async function request(command: AdminCommand) {
    const current = generation;
    const result = await messenger.runtime.sendMessage({ type: "access", command });
    if (!online || current !== generation) return;
    if (!result?.ok) {
      const code = result?.code ?? "UNAVAILABLE";
      if (code !== "INVALID" && code !== "TOO_LARGE") {
        data = undefined;
        reload.hidden = false;
      }
      message(errorMessages[code], true);
      return;
    }
    return result;
  }

  async function run(fn: () => Promise<void>) {
    if (!online || busy) return;
    const current = generation;
    busy = true;
    refreshButtons();
    message();
    try {
      await fn();
    } catch {
      if (current === generation) {
        reload.hidden = false;
        message(errorMessages.UNAVAILABLE, true);
      }
    } finally {
      if (current === generation) {
        busy = false;
        refreshButtons();
      }
    }
  }

  async function load() {
    const result = await request({ action: "list" });
    if (result) overview(result, clients.value);
  }

  function action(id: string, handler: (active: Overview, clientId: string) => Promise<void>) {
    button(id).addEventListener("click", event => {
      const active = data;
      if (!event.isTrusted || !active || panel.hidden || document.hidden || window.top !== window ||
          !navigator.userActivation.isActive || button(id).disabled) return;
      const clientId = clients.value;
      void run(() => handler(active, clientId));
    });
  }

  async function copy(value: string, label: string) {
    if (!online || document.hidden || !document.hasFocus()) return;
    try {
      await navigator.clipboard.writeText(value);
      message(label + "已复制。");
    } catch {
      // Some Thunderbird installations disallow the clipboard API. Provide
      // a local, user-initiated fallback without storing credentials in the DOM.
      if (!document.hidden && document.hasFocus()) window.prompt("无法自动复制，请手动复制" + label, value);
    }
  }

  async function edit(active: Overview, id?: string) {
    const current = generation;
    const accounts = await messenger.accounts.list(false);
    if (current !== generation) return;
    const detail = id ? (await request({ action: "detail", revision: active.revision, clientId: id }))?.detail : undefined;
    if (id && !detail) return;
    name.disabled = !!id;
    name.value = id ?? "";
    all.checked = detail?.accountIds === null;
    writable.checked = active.clients.find(c => c.clientId === id)?.allowChanges ?? false;
    const names = new Map(accounts.map(a => [a.id, a.name]));
    for (const missing of detail?.accountIds ?? []) {
      if (!names.has(missing)) names.set(missing, "当前不可用");
    }
    accountList.replaceChildren(...Array.from(names, ([accountId, label]) => {
      const row = document.createElement("label");
      row.className = "consent";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = accountId;
      check.checked = detail?.accountIds?.includes(accountId) ?? false;
      const text = document.createElement("bdi");
      text.textContent = label + " (" + accountId + ")";
      row.append(check, text);
      return row;
    }));
    accountList.hidden = all.checked;
    editor.hidden = false;
    el("selected-client").hidden = true;
  }

  const resetNotice = "保存后，已有邮件引用和所有待确认的操作都会失效。";
  action("toggle-access", async ({ revision, enabled }, clientId) => {
    if (!window.confirm((enabled ? "暂停所有客户端的 MCP 接入？" : "恢复所有已授权客户端的 MCP 接入？") + resetNotice)) return;
    const result = await request({ action: "enable", enabled: !enabled, revision });
    if (result) overview(result, clientId);
  });
  action("new-client", async active => edit(active));
  action("edit-client", edit);
  action("cancel-client", async () => selectClient());
  action("save-client", async ({ revision }, selected) => {
    const clientId = name.disabled ? selected : name.value.trim();
    const allowChanges = writable.checked;
    const accountIds = all.checked ? null :
      Array.from(accountList.querySelectorAll<HTMLInputElement>("input:checked"), check => check.value);
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(clientId) || (!name.disabled && clientId.toLowerCase() === "default")) {
      return message("请使用 1 到 64 个英文字母、数字、短横线或下划线。default 为保留名称。", true);
    }
    if (accountIds && accountIds.length > 100) return message("最多可指定 100 个账户。", true);
    const scope = accountIds === null ? "全部账户（含未来新增）" : "指定的 " + accountIds.length + " 个账户";
    const rights = allowChanges ? "允许修改。若删除确认已关闭，客户端可直接删除邮件。" : "只读，包含附件下载。";
    if (!window.confirm("允许客户端 " + clientId + " 访问" + scope + "？" + rights + resetNotice)) return;
    const result = await request({ action: name.disabled ? "update" : "create", revision, clientId, accountIds, allowChanges });
    if (result) {
      overview(result, clientId);
      message("已保存 " + clientId + " 的接入设置。");
    }
  });
  for (const operation of ["rotate", "remove"] as const) {
    action(operation === "rotate" ? "rotate-token" : "remove-client", async ({ revision }, clientId) => {
      const rotate = operation === "rotate";
      if (!rotate && clientId === "default") return;
      const warning = rotate ? "重置 " + clientId + " 的令牌？旧令牌立即失效。" : "移除客户端 " + clientId + " 并撤销其令牌？";
      if (!window.confirm(warning + resetNotice)) return;
      const result = await request({ action: operation, clientId, revision });
      if (result) {
        overview(result, clientId);
        message(rotate ? "令牌已重置。请复制新令牌并更新客户端凭据。" : "已撤销该客户端的访问。");
      }
    });
  }
  for (const id of ["copy-token", "copy-bearer"]) {
    action(id, async ({ revision }, clientId) => {
      const result = await request({ action: "token", revision, clientId });
      if (result?.token) {
        const raw = id === "copy-token";
        await copy((raw ? "" : "Bearer ") + result.token, clientId + (raw ? " 的令牌" : " 的 Bearer 值"));
      }
    });
  }
  action("copy-url", () => copy(el("endpoint").textContent!, "地址"));
  action("copy-setup", () => copy(el("setup-preview").textContent!, "接入配置"));
  reload.addEventListener("click", event => { if (event.isTrusted) void run(load); });
  clients.addEventListener("change", selectClient);
  format.addEventListener("change", showTemplate);
  all.addEventListener("change", () => { accountList.hidden = all.checked; });

  return {
    render(result: SettingsStatus) {
      const connected = result.paired && result.state === "connected";
      if (!connected || port !== result.port) {
        generation++;
        data = undefined;
        online = busy = false;
        panel.hidden = true;
        accountList.replaceChildren();
        clients.replaceChildren();
        reload.hidden = true;
        message();
      }
      if (!connected) return;
      port = result.port;
      panel.hidden = false;
      el("endpoint").textContent = "http://127.0.0.1:" + port + "/mcp";
      if (!online) {
        online = true;
        state.textContent = "正在读取接入设置…";
        void run(load);
      } else if (!busy && data && result.accessRevision && result.accessRevision !== data.revision) {
        data = undefined;
        reload.hidden = false;
        refreshButtons();
        message("接入设置已在其他页面修改，请重新加载。", true);
      }
    },
  };
}
