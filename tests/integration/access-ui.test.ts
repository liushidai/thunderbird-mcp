import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { nonce, type AdminCommand } from "@thunder-mcp/protocol";
import { Access } from "../../packages/server/src/access";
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

test("paired settings gate credential access and can edit, pause, rotate and remove real client records", async () => {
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
  const messenger = {
    permissions: { getAll: async () => ({ permissions: [] }) },
    accounts: { list: async () => [{ id: "account1", name: "Sample" }] },
    runtime: {
      getManifest: () => ({ version: "1.1.0" }),
      sendMessage: async (action: {type: string; command: AdminCommand}) => {
        if (action.type === "status") return { paired: true, port: options.port, state: "connected" };
        if (action.type !== "access") throw new Error("Unexpected settings message");
        commands.push(action.command);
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
    window, document, messenger, navigator, setInterval() {}, clearTimeout() {}, setTimeout() {},
  });
  const click = async (id: string, isTrusted = true) => {
    node(id).listeners.click!({ isTrusted });
    await Bun.sleep(0);
  };
  await Bun.sleep(0);
  expect(commands).toEqual([{ action: "list" }]);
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
  expect(commands).toEqual([{ action: "list" }]);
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
  await click("copy-setup");
  expect(copied.pop()).toContain("<TOKEN>");
  node("setup-format").value = "codex";
  node("setup-format").listeners.change!({ isTrusted: true });
  expect(node("snippet-type").textContent).toBe("CLI");
  expect(node("copy-setup-label").textContent).toBe("复制命令");
  await click("copy-setup");
  expect(copied.pop()).toBe(connectionTemplate("codex", options.port, "default").text);
  expect([...nodes.values()].some(n => (n.textContent + n.value).includes(options.token))).toBe(false);
  await click("new-client");
  expect(node("client-danger").hidden).toBe(true);
  expect(node("selected-client").hidden).toBe(true);
  expect(node("client-writes").checked).toBe(false);
  expect(node("scope-all").checked).toBe(false);
  node("client-id").value = "work";
  node("account-list").children[0]!.children[0]!.checked = true;
  const before = commands.length;
  const template = node("setup-preview").textContent;
  await click("tab-permissions");
  await click("language");
  await click("tab-access");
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
  const prior = service.clients[1]!.token;
  expect(node("setup-preview").textContent).toContain("THUNDER_MCP_TOKEN_WORK");
  await click("edit-client");
  expect(node("client-danger").hidden).toBe(false);
  expect(node("client-id").disabled).toBe(true);
  expect(node("account-list").children[0]!.children[0]!.checked).toBe(true);
  node("client-writes").checked = true;
  await click("save-client");
  expect(service.clients[1]!.allowChanges).toBe(true);
  await click("edit-client");
  window.confirm = () => false;
  await click("rotate-token");
  expect(service.clients[1]!.token === prior).toBe(true);
  window.confirm = () => true;
  await click("rotate-token");
  expect(service.clients[1]!.token !== prior).toBe(true);
  await click("toggle-access");
  expect(service.enabled).toBe(false);
  expect(node("access-notice").hidden).toBe(false);
  expect(node("toggle-access").textContent).toBe("恢复接入");
  await click("toggle-access");
  expect(service.enabled).toBe(true);
  expect(node("access-notice").hidden).toBe(true);
  await click("edit-client");
  await click("remove-client");
  expect(service.clients).toHaveLength(1);
  expect(node("remove-client").hidden).toBe(true);
});
