import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { nonce, type AdminCommand } from "@thunder-mcp/protocol";
import { Access } from "../../packages/server/src/access";
import manifest from "../../packages/extension/manifest.json";
import { OPTIONS_PAGE, type OperationLogAction, type OperationLogItem } from "../../packages/extension/src/settings";
import { ActivityArchive } from "../../packages/extension/src/operations/history";
import { connectionTemplate } from "../../packages/extension/src/ui/options/templates";

test("initial pairing contains a single explicit action with no fields or file upload", async () => {
  const html = await Bun.file(join(import.meta.dir, "../../packages/extension/src/ui/options/index.html")).text();
  const pairing = html.slice(html.indexOf('<div id="settings"'), html.indexOf('<p id="error"'));
  expect(pairing.match(/<button\b/g)).toHaveLength(1);
  expect(pairing).toContain('id="service-address"');
  expect(pairing).toContain('id="sharing"');
  expect(pairing).toContain("允许配对");
  expect(pairing).toContain("AI 服务");
  expect(pairing).not.toMatch(/<input|<form|pairingKey|config\.json/);
});

test("local setup snippets use the active port, no credentials and unambiguous variable names", () => {
  const format = (id: string, name = "default") => connectionTemplate(id, 43210, name).text;
  const url = "http://127.0.0.1:43210/mcp";
  expect(format("codex")).toBe("codex mcp add thunder_mcp --url " + url + " --bearer-token-env-var THUNDER_MCP_TOKEN");
  expect(format("opencode")).toContain("'Authorization=Bearer {env:THUNDER_MCP_TOKEN}'");
  expect(format("dsh")).toContain("Bearer ${credential:THUNDER_MCP_TOKEN}");
  for (const [platform, auth] of [
    ["cursor", "${env:THUNDER_MCP_TOKEN}"], ["vscode", "${THUNDER_MCP_TOKEN}"], ["generic", "<TOKEN>"],
  ] as const) {
    const config = JSON.parse(format(platform)).mcpServers.thunder_mcp;
    expect(config.url).toBe(url);
    expect(config.headers.Authorization).toBe("Bearer " + auth);
  }
  expect(format("codex", "work-1")).not.toBe(format("codex", "work_1"));
  expect(() => format("opencode", "bad name")).toThrow();
});

class Node {
  listeners: Record<string, (event: { isTrusted: boolean }) => void> = {};
  dataset: Record<string, string> = {};
  disabled = false;
  hidden = false;
  checked = false;
  value = "";
  private text = "";
  get textContent(): string { return this.text + this.children.map(node => node.textContent).join(""); }
  set textContent(value: string) { this.text = value; this.children = []; }
  children: Node[] = [];
  files: File[] = [];
  append(...items: Node[]) { this.children.push(...items); }
  prepend(...items: Node[]) { this.children.unshift(...items); }
  replaceChildren(...items: Node[]) { this.text = ""; this.children = items; }
  querySelectorAll() { return this.children.map(row => row.children[0]!).filter(box => box.checked); }
  toggleAttribute() {}
  hasAttribute() { return false; }
  focus() {}
  reset() {}
  addEventListener(name: string, fn: (event: { isTrusted: boolean }) => void) { this.listeners[name] = fn; }
}

async function setupAccessPage(legacy = false, inTab = false) {
  const script = await Bun.build({ entrypoints: [
    join(import.meta.dir, "../../packages/extension/src/ui/options/index.ts"),
  ], format: "iife", target: "browser", throw: true });
  const nodes = new Map<string, Node>();
  const node = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new Node());
    return nodes.get(id)!;
  };
  const document = {
    documentElement: { lang: "" }, querySelectorAll: () => [],
    hidden: false, hasFocus: () => true, createElement: () => new Node(), getElementById: node,
    querySelector: (selector: string) => node(selector.slice(1)), addEventListener() {},
  };
  const window = { confirm: () => true, addEventListener() {} };
  Object.assign(window, { top: window });
  const options = { port: 43210, token: nonce(), pairingKey: nonce() };
  const service = new Access(options);
  const commands: AdminCommand[] = [];
  const opened: string[] = [];
  const history = { load: async (): Promise<OperationLogItem[]> => [] };
  const archive = new ActivityArchive();
  const db = { get: async () => ({}), set: async () => {} };
  const messenger = {
    tabs: {
      getCurrent: async () => inTab ? { id: 42 } : undefined,
      create: async ({ url }: { url: string }) => { opened.push(url); },
    },
    permissions: { getAll: async () => ({ permissions: [] }) },
    accounts: { list: async () => [{ id: "account1", name: "Sample" }] },
    runtime: {
      getManifest: () => ({ version: "1.1.0" }),
      getURL: (path: string) => "moz-extension://fixture/" + path,
      sendMessage: async (action: OperationLogAction | { type: "access"; command: AdminCommand } | { type: "status" }) => {
        if (action.type === "history.list") return archive.page(db, await history.load(), action);
        if (action.type === "history.retention") {
          await archive.update(db, Date.now(), [], {}, action.retention);
          return archive.page(db, [], { type: "history.list" });
        }
        if (action.type === "status") return { paired: true, port: options.port, state: "connected" };
        if (action.type !== "access") throw new Error("Unexpected settings message");
        commands.push(action.command);
        if (legacy && action.command.action === "listTokens") return { ok: false, code: "INVALID" };
        return service.execute(action.command);
      },
    },
  };
  const copied: string[] = [];
  const navigator = {
    platform: "Win32",
    userActivation: { isActive: true }, clipboard: { writeText: async (text: string) => { copied.push(text); } },
  };
  runInNewContext(await script.outputs[0]!.text(), {
    window, document, messenger, navigator, setInterval() {}, clearTimeout() {},
    setTimeout(fn: () => void, ms: number) { if (ms === 180) fn(); },
  });
  const click = async (id: string, isTrusted = true) => {
    node(id).listeners.click!({ isTrusted });
    await Bun.sleep(0);
  };
  await Bun.sleep(0);
  return { nodes, node, commands, click, copied, options, service, document, window, navigator, opened, history };
}

test("activity log filters and pages local receipts, switches language and discards stale replies", async () => {
  const { node, click, history, commands } = await setupAccessPage();
  const data: OperationLogItem[] = Array.from({ length: 11 }, (_, i) => ({
    created: Date.now() - i * 1000, clientId: i ? "default" : "work", operationId: crypto.randomUUID(),
    mode: i ? "manual" : "automatic", state: i ? "completed" : "partial",
    kind: i ? "move" : "delete", total: 3, succeeded: i ? 3 : 1,
  }));
  history.load = async () => data;
  await click("tab-history");
  const list = node("history-list");
  expect(list.children).toHaveLength(10);
  expect(list.textContent).toContain("自动执行");
  expect(list.textContent).toContain("1 / 3");
  await click("history-next");
  expect(list.children).toHaveLength(1);
  expect(list.textContent).toContain(data[10]!.operationId);
  const search = node("history-search");
  const filter = async (value: string) => {
    search.value = value;
    search.listeners.input!({ isTrusted: true });
    await Bun.sleep(0);
  };
  await filter("WORK");
  expect(list.children).toHaveLength(1);
  await click("language");
  expect(list.textContent).toContain("Automatic");
  expect(list.textContent).toContain("Partial");
  await filter(data[10]!.operationId);
  expect(list.children).toHaveLength(1);
  const state = node("history-state");
  state.value = "partial";
  state.listeners.change!({ isTrusted: true });
  await Bun.sleep(0);
  expect(node("history-message").textContent).toContain("No matching");
  await filter("Delete");
  expect(list.textContent).toContain(data[0]!.operationId);
  history.load = async () => { throw new Error("sensitive detail"); };
  await click("history-refresh");
  expect(node("history-message").textContent).toContain("Couldn’t update");
  expect(node("history-message").textContent).not.toContain("sensitive detail");
  expect(node("history-retention").value).toBe("");
  expect(node("history-retention").disabled).toBe(true);
  const pending = Promise.withResolvers<OperationLogItem[]>();
  history.load = () => pending.promise;
  await click("history-refresh");
  await click("tab-access");
  pending.resolve(data);
  await Bun.sleep(0);
  expect(list.children).toHaveLength(0);
  expect(search.value).toBe("");
  expect(commands).toEqual([{ action: "listTokens" }]);
});

test("retention changes require a local action and confirmation before losing old entries", async () => {
  const { node, click, window } = await setupAccessPage();
  const select = node("history-retention");
  const change = async (value: string, isTrusted = true) => {
    select.value = value;
    select.listeners.change!({ isTrusted });
    await Bun.sleep(0);
    return select.value;
  };
  await click("tab-history");
  expect(select.value).toBe("90");
  expect(await change("0", false)).toBe("90");
  expect(await change("invalid")).toBe("90");
  window.confirm = () => false;
  expect(await change("7")).toBe("90");
  expect(await change("forever")).toBe("forever");
  expect(await change("0")).toBe("forever");
  window.confirm = () => true;
  expect(await change("30")).toBe("30");
  expect(await change("0")).toBe("0");
  expect(node("history-filters").hidden).toBe(true);
  expect(node("history-retention-help").textContent).toContain("防止重复执行");
  expect(await change("1")).toBe("1");
  expect(node("history-filters").hidden).toBe(false);
});

test("the Add-ons Manager has an inline options tab and a shortcut to the same standalone page", async () => {
  expect(manifest.options_ui).toMatchObject({ page: OPTIONS_PAGE, open_in_tab: false });
  const inline = await setupAccessPage();
  expect(inline.node("open-in-tab").hidden).toBe(false);
  await inline.click("open-in-tab", false);
  expect(inline.opened).toEqual([]);
  await inline.click("open-in-tab");
  expect(inline.opened).toEqual(["moz-extension://fixture/options/index.html"]);
  expect(inline.commands).toEqual([{ action: "listTokens" }]);
  const tab = await setupAccessPage(false, true);
  expect(tab.node("open-in-tab").hidden).toBe(true);
  await tab.click("open-in-tab");
  expect(tab.opened).toEqual([]);
});

test("paired settings gate credential access and can edit, pause, rotate and remove real client records", async () => {
  const { nodes, node, commands, click, copied, options, service, document, window, navigator } = await setupAccessPage();
  expect(commands).toEqual([{ action: "listTokens" }]);
  expect(node("client-list").value).toBe("default");
  expect(node("endpoint").textContent).toBe("http://127.0.0.1:43210/mcp");
  expect(node("access-notice").hidden).toBe(true);
  expect(node("client-editor").hidden).toBe(true);
  expect(node("setup-preview").children.some(part => part.textContent === "<TOKEN>")).toBe(true);
  expect(node("scope-project").checked).toBe(true);
  const prompt = node("setup-prompt").textContent;
  expect(prompt).toContain("只在当前项目");
  expect(prompt).toContain("mcp-config default");
  expect(prompt).toContain("mail_status");
  expect(prompt).not.toContain(options.token);
  expect(prompt).not.toContain(options.pairingKey);
  await click("copy-prompt", false);
  expect(copied).toHaveLength(0);
  await click("copy-prompt");
  expect(copied.pop()).toBe(prompt);
  expect(node("access-message").textContent).toContain("项目配置提示词已复制");
  node("scope-global").checked = true;
  node("scope-project").checked = false;
  node("scope-global").listeners.change!({ isTrusted: true });
  expect(node("setup-prompt").textContent).toContain("所有项目");
  expect(node("access-message").textContent).toBe("");
  await click("copy-prompt");
  expect(copied.pop()).toBe(node("setup-prompt").textContent);
  expect(node("access-message").textContent).toContain("全局配置提示词已复制");
  expect(commands).toEqual([{ action: "listTokens" }]);
  expect(node("view-tokens").hidden).toBe(true);
  await click("copy-token");
  await click("go-tokens");
  expect(node("view-tokens").hidden).toBe(false);
  expect(node("token-name").textContent).toBe("default");
  expect(node("remove-client").hidden).toBe(true);
  expect(node("token-delete").hidden).toBe(true);
  await click("remove-client");
  await click("copy-token", false);
  navigator.userActivation.isActive = false;
  await click("copy-token");
  navigator.userActivation.isActive = true;
  document.hidden = true;
  await click("rotate-token");
  document.hidden = false;
  expect(commands).toHaveLength(1);
  await click("copy-token");
  expect(copied.pop() === options.token).toBe(true);
  await click("copy-bearer");
  expect(copied.pop() === "Bearer " + options.token).toBe(true);
  await click("tab-access");
  await click("copy-setup");
  expect(copied.pop()).toContain("<TOKEN>");
  node("setup-format").value = "codex";
  node("setup-format").listeners.change!({ isTrusted: true });
  expect(node("snippet-type").textContent).toBe("CLI");
  expect(node("copy-setup-label").textContent).toBe("复制命令");
  await click("copy-setup");
  expect(copied.pop()).toBe(connectionTemplate("codex", options.port, "default").text);
  expect([...nodes.values()].some(n => (n.textContent + n.value).includes(options.token))).toBe(false);
  await click("tab-tokens");
  await click("new-client");
  expect(node("token-manager").hidden).toBe(true);
  expect(node("client-writes").checked).toBe(false);
  expect(node("scope-all").checked).toBe(false);
  node("client-id").value = "work";
  node("account-list").children[0]!.children[0]!.checked = true;
  const before = commands.length;
  const template = node("setup-preview").textContent;
  await click("tab-permissions");
  await click("language");
  await click("tab-tokens");
  expect(node("client-editor").hidden).toBe(false);
  expect(node("copy-setup-label").textContent).toBe("Copy command");
  expect(document.documentElement.lang).toBe("en");
  expect(node("status").textContent).toBe("Connected");
  expect(node("client-id").value).toBe("work");
  expect(node("account-list").children[0]!.children[0]!.checked).toBe(true);
  expect(node("toggle-access").textContent).toBe("Pause access");
  expect(node("setup-preview").textContent).toBe(template);
  expect(node("setup-prompt").textContent).toContain("global MCP settings for all projects");
  expect(node("setup-hint").textContent).not.toMatch(/[\u4e00-\u9fff]/);
  expect(commands).toHaveLength(before);
  await click("save-client");
  expect(service.clients[1]).toMatchObject({ clientId: "work", accountIds: ["account1"], allowChanges: false });
  expect(node("client-summary").textContent).toBe("Read-only · 1 account");
  expect(node("setup-prompt").textContent).toContain("mcp-config work");
  expect(node("setup-prompt").textContent).not.toContain(service.clients[1]!.token);
  node("scope-project").checked = true;
  node("scope-global").checked = false;
  node("scope-project").listeners.change!({ isTrusted: true });
  expect(node("setup-prompt").textContent).toContain("current project only");
  await click("language");
  expect(node("client-summary").textContent).toBe("只读 · 1 个账户");
  expect(node("client-list").value).toBe("work");
  expect(node("token-name").textContent).toBe("work");
  expect(node("remove-client").hidden).toBe(false);
  expect(node("default-protected").hidden).toBe(true);
  const prior = service.clients[1]!.token;
  expect(node("setup-preview").textContent).toContain("THUNDER_MCP_TOKEN_WORK");
  await click("edit-client");
  expect(node("token-manager").hidden).toBe(true);
  expect(node("client-id").disabled).toBe(true);
  expect(node("account-list").children[0]!.children[0]!.checked).toBe(true);
  node("client-writes").checked = true;
  await click("save-client");
  expect(service.clients[1]!.allowChanges).toBe(true);
  expect(node("token-manager").hidden).toBe(false);
  window.confirm = () => false;
  await click("rotate-token");
  expect(service.clients[1]!.token === prior).toBe(true);
  window.confirm = () => true;
  await click("rotate-token");
  expect(service.clients[1]!.token !== prior).toBe(true);
  await click("tab-access");
  await click("toggle-access");
  expect(service.enabled).toBe(false);
  expect(node("access-notice").hidden).toBe(false);
  expect(node("toggle-access").textContent).toBe("恢复接入");
  await click("toggle-access");
  expect(service.enabled).toBe(true);
  expect(node("access-notice").hidden).toBe(true);
  await click("go-tokens");
  window.confirm = () => false;
  await click("remove-client");
  expect(service.clients).toHaveLength(2);
  window.confirm = () => true;
  await click("remove-client");
  expect(service.clients).toHaveLength(1);
  expect(node("token-name").textContent).toBe("default");
  expect(node("remove-client").hidden).toBe(true);
});

test("token controls preserve selection, independent disabled states and the default token", async () => {
  const { node, commands, click, copied, window, options, service } = await setupAccessPage();
  await click("tab-tokens");
  expect(node("token-state").textContent).toBe("已启用");
  expect(node("toggle-token").textContent).toBe("禁用令牌");
  await click("toggle-token", false);
  window.confirm = () => false;
  await click("toggle-token");
  expect(commands).toHaveLength(1);
  window.confirm = () => true;
  await click("toggle-token");
  expect(service.enabledClients).toHaveLength(0);
  expect(service.enabled).toBe(true);
  expect(node("token-state").textContent).toBe("已禁用");
  expect(node("access-token-state").textContent).toBe("已禁用");
  expect(node("toggle-token").textContent).toBe("启用令牌");
  expect(node("copy-prompt").disabled).toBe(true);
  expect(node("setup-prompt").textContent).not.toContain("mcp-config");
  expect(node("token-list").textContent).not.toContain(options.token);
  await click("copy-token");
  expect(copied.pop() === options.token).toBe(true);
  await click("language");
  expect(node("token-state").textContent).toBe("Disabled");
  expect(node("toggle-token").textContent).toBe("Enable token");
  expect(commands.filter(c => c.action === "token")).toHaveLength(1);
  await click("toggle-token");
  expect(service.enabledClients[0]!.token === options.token).toBe(true);
  expect(node("copy-prompt").disabled).toBe(false);
  await click("new-client");
  node("client-id").value = "work";
  await click("save-client");
  expect(node("token-list").children).toHaveLength(2);
  await click("toggle-token");
  await click("rotate-token");
  expect(node("token-name").textContent).toBe("work");
  expect(node("token-state").textContent).toBe("Disabled");
  expect(service.enabledClients.map(c => c.clientId)).toEqual(["default"]);
  node("token-list").children[0]!.listeners.click!({ isTrusted: true });
  expect(node("token-state").textContent).toBe("Enabled");
  expect(node("remove-client").hidden).toBe(true);
  expect(node("client-list").value).toBe("default");
  node("token-list").children[1]!.listeners.click!({ isTrusted: true });
  expect(node("client-list").value).toBe("work");
  expect(node("token-state").textContent).toBe("Disabled");
  await click("tab-access");
  await click("copy-prompt");
  await click("copy-setup");
  expect(copied).toHaveLength(0);
  await click("toggle-access");
  await click("toggle-access");
  await click("go-tokens");
  expect(node("token-state").textContent).toBe("Disabled");
  await click("remove-client");
  expect(node("token-list").children).toHaveLength(1);
  expect(node("token-name").textContent).toBe("default");
});

test("legacy v6 servers keep the existing actions and request an upgrade for token toggles", async () => {
  const { node, click, commands, copied, options } = await setupAccessPage(true);
  expect(commands).toEqual([{ action: "listTokens" }, { action: "list" }]);
  await click("tab-tokens");
  expect(node("token-toggle-help").textContent).toContain("更新本机服务");
  expect(node("token-state").textContent).toBe("状态未知");
  expect(node("toggle-token").hidden).toBe(true);
  await click("toggle-token");
  expect(commands).toHaveLength(2);
  await click("copy-token");
  expect(copied.pop() === options.token).toBe(true);
});
