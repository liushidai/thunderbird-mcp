import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { nonce, type AdminCommand } from "@thunder-mcp/protocol";
import { Access } from "../../packages/server/src/access";
import { connectionTemplate, readPairingFile } from "../../packages/extension/src/ui/options/templates";

test("import extracts only local pairing fields and rejects invalid ports and keys", () => {
  const values = { port: 43010, pairingKey: nonce() };
  expect(readPairingFile("\uFEFF" + JSON.stringify({ ...values, token: nonce(), clients: [] }))).toEqual(values);
  for (const data of [{ ...values, port: 80 }, { ...values, pairingKey: "wrong" }, { token: nonce() }]) {
    expect(() => readPairingFile(JSON.stringify(data))).toThrow();
  }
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
  textContent = "";
  children: Node[] = [];
  files: File[] = [];
  append(...items: Node[]) { this.children.push(...items); }
  prepend(...items: Node[]) { this.children.unshift(...items); }
  replaceChildren(...items: Node[]) { this.children = items; }
  querySelectorAll() { return this.children.map(row => row.children[0]!).filter(box => box.checked); }
  toggleAttribute() {}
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
    hidden: false, hasFocus: () => true, createElement: () => new Node(), getElementById: node,
    querySelector: (selector: string) => node(selector.slice(1)), addEventListener() {},
  };
  const window = { confirm: () => true };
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
    userActivation: { isActive: true }, clipboard: { writeText: async (text: string) => { copied.push(text); } },
  };
  runInNewContext(await script.outputs[0]!.text(), { window, document, messenger, navigator, setInterval() {} });
  const click = async (id: string, isTrusted = true) => {
    node(id).listeners.click!({ isTrusted });
    await Bun.sleep(0);
  };
  await Bun.sleep(0);
  expect(commands).toEqual([{ action: "list" }]);
  expect(node("client-list").value).toBe("default");
  expect(node("endpoint").textContent).toBe("http://127.0.0.1:43210/mcp");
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
  expect([...nodes.values()].some(n => (n.textContent + n.value).includes(options.token))).toBe(false);
  await click("new-client");
  expect(node("client-writes").checked).toBe(false);
  expect(node("scope-all").checked).toBe(false);
  node("client-id").value = "work";
  node("account-list").children[0]!.children[0]!.checked = true;
  await click("save-client");
  expect(service.clients[1]).toMatchObject({ clientId: "work", accountIds: ["account1"], allowChanges: false });
  expect(node("client-list").value).toBe("work");
  const prior = service.clients[1]!.token;
  await click("edit-client");
  expect(node("client-id").disabled).toBe(true);
  expect(node("account-list").children[0]!.children[0]!.checked).toBe(true);
  node("client-writes").checked = true;
  await click("save-client");
  expect(service.clients[1]!.allowChanges).toBe(true);
  window.confirm = () => false;
  await click("rotate-token");
  expect(service.clients[1]!.token === prior).toBe(true);
  window.confirm = () => true;
  await click("rotate-token");
  expect(service.clients[1]!.token !== prior).toBe(true);
  await click("toggle-access");
  expect(service.enabled).toBe(false);
  await click("toggle-access");
  expect(service.enabled).toBe(true);
  await click("remove-client");
  expect(service.clients).toHaveLength(1);
  expect(node("remove-client").hidden).toBe(true);
});
