import type { AdminCommand, AdminResult } from "@thunder-mcp/protocol";
import type { SettingsStatus } from "../../settings";
import { onLanguageChange, t } from "../language";
import { connectionTemplate, setupPrompt, templateParts } from "./templates";
import { createTokenView } from "./tokens";

type Overview = Omit<Extract<AdminResult, { ok: true }>, "token" | "detail">;
type Label = readonly [zh: string, en: string];
const errorMessages = {
  UNAVAILABLE: ["无法确认结果，请重新加载并核对设置。", "Reload your settings to check whether the change took effect."],
  NOT_FOUND: ["客户端不存在，请重新加载。", "Client not found. Reload the access settings."],
  INVALID: ["请检查客户端名称是否重复，账户数量是否超出限制。", "Check for duplicate client names or too many accounts."],
  STALE: ["接入设置已更改，请重新加载后核对。", "Access settings changed. Reload and review them."],
  SAVE_FAILED: ["未能保存。请检查配置文件是否已被其他程序修改，必要时重启本机服务。",
    "Couldn’t save. Check whether another app changed the configuration file. Restart the local service if needed."],
  TOO_LARGE: ["接入设置过大，请减少账户数量。", "Access settings are too large. Select fewer accounts."],
} as const;

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => el<HTMLInputElement>(id);
const button = (id: string) => el<HTMLButtonElement>(id);

export function createAccessControls() {
  const panel = el("access-panel");
  const controls = el<HTMLFieldSetElement>("access-controls");
  const toggle = button("toggle-access");
  const clients = el<HTMLSelectElement>("client-list");
  const format = el<HTMLSelectElement>("setup-format");
  const project = input("scope-project");
  const global = input("scope-global");
  project.checked = true;
  const editor = el("client-editor");
  const accountList = el("account-list");
  const name = input("client-id");
  const all = input("scope-all");
  const writable = input("client-writes");
  const reload = button("reload-access");
  const state = el("access-state");
  const feedback = el("access-message");
  const notice = el("access-notice");
  const tokenPanel = el("view-tokens");
  const manager = el("token-manager");
  const tokens = createTokenView(label, id => {
    if (!data || busy || !editor.hidden || tokenPanel.hidden) return;
    clients.value = id;
    selectClient();
  });
  let dismiss: ReturnType<typeof setTimeout> | undefined;
  let data: Overview | undefined;
  let port = 0;
  let online = false;
  let busy = false;
  let generation = 0;

  // Keep only translated UI text. Switching languages must not re-fetch a
  // token, rebuild the editor, or discard a pending change or error.
  const labels = new Map<HTMLElement, Label>();
  function label(node: HTMLElement, text: Label) {
    labels.set(node, text);
    node.textContent = t(...text);
  }

  function replaceRows(container: HTMLElement, rows: HTMLElement[] = []) {
    container.replaceChildren(...rows);
    for (const node of labels.keys()) if (node.isConnected === false) labels.delete(node);
  }

  function message(text: Label = ["", ""], failed = false) {
    clearTimeout(dismiss);
    label(feedback, text);
    feedback.toggleAttribute("data-error", failed);
    if (!failed && text[0]) dismiss = setTimeout(() => message(), 3000);
  }

  onLanguageChange(() => {
    for (const [node, text] of labels) node.textContent = t(...text);
    if (online && clients.value) {
      showPrompt();
      el("setup-hint").textContent = connectionTemplate(format.value, port, clients.value, t).hint;
    }
  });

  function refreshButtons() {
    controls.disabled = busy || !data;
    toggle.disabled = busy || !data || !editor.hidden;
    reload.disabled = busy;
    button("new-client").disabled = !editor.hidden || !data || data.clients.length >= 33;
    clients.disabled = !editor.hidden;
    notice.hidden = reload.hidden && data?.enabled === true;
    state.hidden = !reload.hidden;
    controls.hidden = !data && editor.hidden;
  }

  function showPrompt() {
    el("setup-prompt").textContent = button("copy-prompt").disabled
      ? t("此令牌已禁用。请在「令牌管理」中启用，或选择其他客户端。",
        "This token is disabled. Enable it in Tokens or select another client.")
      : setupPrompt(global.checked ? "global" : "project", clients.value, navigator.platform, t);
  }

  function showTemplate() {
    const config = connectionTemplate(format.value, port, clients.value, t);
    el("setup-hint").textContent = config.hint;
    const cli = format.value === "codex" || format.value === "opencode";
    el("snippet-type").textContent = cli ? "CLI" : format.value === "dsh" ? "YAML" : "JSON";
    el("connection-setup").toggleAttribute("data-cli", cli);
    label(el("copy-setup-label"), cli ? ["复制命令", "Copy command"] : ["复制配置", "Copy configuration"]);
    const preview = el("setup-preview");
    preview.replaceChildren(...templateParts(config.text).map(part => {
      const span = document.createElement("span");
      span.className = "syntax-" + part.kind;
      span.textContent = part.text;
      return span;
    }));
    preview.scrollTop = preview.scrollLeft = 0;
  }

  function selectClient() {
    const client = data?.clients.find(c => c.clientId === clients.value);
    if (!client) return;
    const available = tokens.select(client);
    button("copy-prompt").disabled = button("copy-setup").disabled = !available;
    project.disabled = global.disabled = !available;
    editor.hidden = true;
    manager.hidden = false;
    replaceRows(accountList);
    showPrompt();
    showTemplate();
    refreshButtons();
    message();
  }

  function overview(result: Overview, selected: string) {
    data = { ok: true, enabled: result.enabled, revision: result.revision, clients: result.clients };
    label(toggle, data.enabled ? ["暂停接入", "Pause access"] : ["恢复接入", "Resume access"]);
    state.toggleAttribute("data-paused", !data.enabled);
    label(state, data.enabled ? ["", ""] :
      ["MCP 接入已暂停，所有客户端暂时无法访问邮件。", "MCP access is paused for all clients."]);
    reload.hidden = true;
    tokens.list(data.clients);
    replaceRows(clients, data.clients.map(client => {
      const item = document.createElement("option");
      item.value = client.clientId;
      if (client.clientId === "default") label(item, ["default（主令牌）", "default (primary token)"]);
      else item.textContent = client.clientId;
      return item;
    }));
    clients.value = data.clients.some(c => c.clientId === selected) ? selected : "default";
    selectClient();
  }

  async function request(command: AdminCommand): Promise<Extract<AdminResult, { ok: true }> | undefined> {
    const current = generation;
    const result = await messenger.runtime.sendMessage({ type: "access", command });
    if (!online || current !== generation) return;
    if (!result?.ok) {
      const code = result?.code ?? "UNAVAILABLE";
      // Older v6 servers reject unknown commands without closing the bridge.
      if (command.action === "listTokens" && code === "INVALID") return request({ action: "list" });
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
    const editorWasHidden = editor.hidden;
    try {
      await fn();
    } catch {
      if (current === generation) {
        data = undefined;
        reload.hidden = false;
        message(errorMessages.UNAVAILABLE, true);
      }
    } finally {
      if (current === generation) {
        busy = false;
        refreshButtons();
        if (editorWasHidden !== editor.hidden && !document.hidden && !tokenPanel.hidden) {
          if (editor.hidden) tokens.focus(clients.value);
          else (name.disabled ? all : name).focus();
        }
      }
    }
  }

  async function load() {
    const result = await request({ action: "listTokens" });
    if (result) overview(result, clients.value);
  }

  // The v6 mutation replies omit token state. Re-read the public summary
  // rather than assuming a reset or permission edit enabled the token.
  async function change(command: Exclude<AdminCommand, { action: "token" | "detail" | "list" | "listTokens" }>, selected: string) {
    const current = generation;
    const result = await request(command);
    if (!result) return false;
    const summary = command.action === "setTokenEnabled" ? result : await request({ action: "listTokens" });
    if (!summary) {
      if (online && generation === current) {
        data = undefined;
        reload.hidden = false;
      }
      return false;
    }
    overview(summary, selected);
    return true;
  }

  function action(view: HTMLElement, id: string, handler: (active: Overview, clientId: string) => Promise<void>) {
    const control = button(id);
    control.addEventListener("click", event => {
      const active = data;
      if (!event.isTrusted || !active || panel.hidden || view.hidden || control.hidden || control.disabled ||
          document.hidden || !document.hasFocus() || window.top !== window || !navigator.userActivation.isActive) return;
      const clientId = clients.value;
      void run(() => handler(active, clientId));
    });
  }
  const setupAction = action.bind(null, el("view-access"));
  const tokenAction = action.bind(null, tokenPanel);

  async function copy(value: string, [zh, en]: Label) {
    if (!online || document.hidden || !document.hasFocus()) return;
    try {
      await navigator.clipboard.writeText(value);
      message([zh + "已复制。", en + " copied."]);
    } catch {
      // Some Thunderbird installations disallow the clipboard API. Provide
      // a local, user-initiated fallback without storing credentials in the DOM.
      if (!document.hidden && document.hasFocus()) {
        window.prompt(t("无法自动复制，请手动复制" + zh, "Automatic copy failed. Copy this value manually.\n" + en), value);
      }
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
    label(el("editor-heading"), id ? ["编辑权限", "Edit permissions"] : ["新增客户端", "Add client"]);
    all.checked = detail?.accountIds === null;
    writable.checked = active.clients.find(c => c.clientId === id)?.allowChanges ?? false;
    const names = new Map<string, string | undefined>(accounts.map(a => [a.id, a.name]));
    for (const missing of detail?.accountIds ?? []) {
      if (!names.has(missing)) names.set(missing, undefined);
    }
    replaceRows(accountList, Array.from(names, ([accountId, accountName]) => {
      const row = document.createElement("label");
      row.className = "consent";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = accountId;
      check.checked = detail?.accountIds?.includes(accountId) ?? false;
      const text = document.createElement("bdi");
      const suffix = " (" + accountId + ")";
      if (accountName === undefined) label(text, ["当前不可用" + suffix, "Unavailable" + suffix]);
      else text.textContent = accountName + suffix;
      row.append(check, text);
      return row;
    }));
    accountList.hidden = all.checked;
    editor.hidden = false;
    manager.hidden = true;
  }

  const resetNotice = () => t("\n\n保存后，待确认的操作会失效，客户端需要重新获取邮件。",
    "\n\nPending requests will expire. Clients will need to fetch fresh message references.");
  setupAction("toggle-access", async ({ revision, enabled }, clientId) => {
    const question = enabled ? t("暂停所有客户端的 MCP 接入？", "Pause MCP access for all clients?")
      : t("恢复所有已授权客户端的 MCP 接入？", "Resume MCP access for all authorized clients?");
    if (!window.confirm(question + resetNotice())) return;
    await change({ action: "enable", enabled: !enabled, revision }, clientId);
  });
  tokenAction("new-client", async active => edit(active));
  tokenAction("edit-client", edit);
  tokenAction("cancel-client", async () => selectClient());
  tokenAction("save-client", async ({ revision }, selected) => {
    const clientId = name.disabled ? selected : name.value.trim();
    const allowChanges = writable.checked;
    const accountIds = all.checked ? null :
      Array.from(accountList.querySelectorAll<HTMLInputElement>("input:checked"), check => check.value);
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(clientId) || (!name.disabled && clientId.toLowerCase() === "default")) {
      return message(["请使用 1 到 64 个英文字母、数字、短横线或下划线。default 为保留名称。",
        "Use 1–64 English letters, digits, hyphens or underscores. The name “default” is reserved."], true);
    }
    if (accountIds && accountIds.length > 100) return message(["最多可指定 100 个账户。", "Select up to 100 accounts."], true);
    const scope = accountIds === null ? t("全部账户（含未来新增）", "all current and future accounts")
      : t("指定的 " + accountIds.length + " 个账户", accountIds.length === 1 ? "the selected account" : accountIds.length + " selected accounts");
    const rights = allowChanges
      ? t("允许修改。设为自动执行的操作将不再询问你，包括已设为自动的发送或删除。",
        "This client can make changes. Actions set to automatic, including sending or deleting mail, will run without asking.")
      : t("只读，包含附件下载。", "Read-only access includes attachment downloads.");
    const question = t("允许客户端 " + clientId + " 访问" + scope + "？", "Allow " + clientId + " to access " + scope + "?\n");
    if (!window.confirm(question + rights + resetNotice())) return;
    if (await change({ action: name.disabled ? "update" : "create", revision, clientId, accountIds, allowChanges }, clientId)) {
      message(["已保存 " + clientId + " 的设置", "Saved settings for " + clientId + "."]);
    }
  });
  tokenAction("toggle-token", async ({ clients, revision }, clientId) => {
    const enabled = clients.find(c => c.clientId === clientId)?.tokenEnabled;
    if (enabled === undefined) return;
    const question = enabled
      ? t("禁用 " + clientId + " 的令牌？此客户端将立即失去访问权限。", "Disable the token for " + clientId + "? This client will lose access immediately.")
      : t("启用 " + clientId + " 的令牌？已持有此令牌的工具将恢复原有权限。", "Enable the token for " + clientId + "? Existing holders will regain their previous permissions.");
    if (!window.confirm(question + resetNotice())) return;
    if (await change({ action: "setTokenEnabled", clientId, revision, enabled: !enabled }, clientId)) {
      message(enabled ? [clientId + " 的令牌已禁用。", "Token disabled for " + clientId + "."]
        : [clientId + " 的令牌已启用。", "Token enabled for " + clientId + "."]);
    }
  });
  tokenAction("rotate-token", async ({ revision }, clientId) => {
    const question = t("重置 " + clientId + " 的令牌？旧令牌立即失效，启用状态不变。",
      "Reset the token for " + clientId + "? The old token will stop working immediately. Its enabled status will not change.");
    if (!window.confirm(question + resetNotice())) return;
    if (await change({ action: "rotate", clientId, revision }, clientId)) {
      message(["令牌已重置。请重新配置客户端。", "Token reset. Set up your client again."]);
    }
  });
  tokenAction("remove-client", async ({ revision }, clientId) => {
    if (clientId === "default") return;
    const question = t("删除 " + clientId + " 的令牌并移除此客户端及其权限？此操作无法撤销，不会删除邮件。",
      "Delete the token for " + clientId + " and remove this client and its permissions? This cannot be undone. Your mail is unaffected.");
    if (!window.confirm(question + resetNotice())) return;
    if (await change({ action: "remove", clientId, revision }, "default")) {
      message(["已删除令牌并移除客户端 " + clientId + "。", "Deleted the token and removed " + clientId + "."]);
    }
  });
  for (const id of ["copy-token", "copy-bearer"]) {
    tokenAction(id, async ({ revision }, clientId) => {
      const result = await request({ action: "token", revision, clientId });
      if (result?.token && !tokenPanel.hidden) {
        const raw = id === "copy-token";
        await copy((raw ? "" : "Bearer ") + result.token, raw
          ? [clientId + " 的令牌", "Token for " + clientId]
          : [clientId + " 的 Bearer 值", "Bearer value for " + clientId]);
      }
    });
  }
  setupAction("copy-url", () => copy(el("endpoint").textContent!, ["地址", "Address"]));
  setupAction("copy-prompt", () => copy(el("setup-prompt").textContent!,
    global.checked ? ["全局配置提示词", "Global setup prompt"] : ["项目配置提示词", "Project setup prompt"]));
  setupAction("copy-setup", () => copy(el("setup-preview").textContent!,
    el("snippet-type").textContent === "CLI" ? ["命令", "Command"] : ["配置", "Configuration"]));
  reload.addEventListener("click", event => { if (event.isTrusted) void run(load); });
  clients.addEventListener("change", selectClient);
  for (const radio of [project, global]) radio.addEventListener("change", () => {
    showPrompt();
    message();
  });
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
        editor.hidden = true;
        manager.hidden = false;
        tokens.list([]);
        replaceRows(accountList);
        replaceRows(clients);
        reload.hidden = true;
        message();
      }
      if (!connected) return;
      port = result.port;
      panel.hidden = false;
      el("endpoint").textContent = "http://127.0.0.1:" + port + "/mcp";
      if (!online) {
        online = true;
        label(state, ["正在读取接入设置…", "Loading access settings…"]);
        void run(load);
      } else if (!busy && data && result.accessRevision && result.accessRevision !== data.revision) {
        data = undefined;
        reload.hidden = false;
        refreshButtons();
        message(["接入设置已在其他页面修改，请重新加载。", "Access settings changed in another tab. Reload to see the changes."], true);
      }
    },
  };
}
