import { expect, test } from "bun:test";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { REVIEW_PAGE, type ReviewAction, type ReviewItem } from "../src/review";
import { defaultConfirmations } from "../src/confirmation";
import manifest from "../manifest.json";
import { OPTIONAL_PERMISSIONS, OPTIONS_PAGE, type SettingsAction, type SettingsStatus } from "../src/settings";

async function bundle(page: string) {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "../src/ui", page, "index.ts")],
    target: "browser", format: "iife", throw: true,
  });
  return build.outputs[0]!.text();
}
const script = await bundle("review");

test("the review header always links to settings in the same tab, even without pending requests", async () => {
  const html = await Bun.file(join(import.meta.dir, "../src/ui", REVIEW_PAGE)).text();
  const header = html.match(/<header>([\s\S]*?)<\/header>/)?.[1] ?? "";
  const link = header.match(/<a\b[^>]*id="back-to-settings"[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";
  const href = link.match(/href="([^"]+)"/)?.[1];
  const origin = "moz-extension://fixture/";
  expect(new URL(href ?? "", origin + REVIEW_PAGE).href).toBe(origin + OPTIONS_PAGE);
  expect(link).not.toMatch(/\s(?:hidden|target|onclick)\b/);
  expect(link).toContain('data-en="Back to settings">返回设置');
});

// No browser or real mailbox involved. Only the two extension tabs' event surface is modeled.
class Element {
  lang = "";
  title = "";
  tabIndex = -1;
  ariaChecked = "";
  ariaSelected = "";
  focused = false;
  focus() { this.focused = true; }
  listeners: Record<string, (event: object) => void> = {};
  attributes = new Set<string>();
  dataset: Record<string, string> = {};
  textContent = "";
  value = "";
  disabled = false;
  checked = false;
  hidden = false;
  parentElement = { hidden: false };
  children: Element[] = [];
  addEventListener(name: string, listener: (event: object) => void) { this.listeners[name] = listener; }
  replaceChildren(...children: Element[]) { this.children = children; }
  append(...children: Element[]) { this.children.push(...children); }
  prepend(...children: Element[]) { this.children.unshift(...children); }
  add() {}
  toggleAttribute(key: string, value: boolean) {
    if (value) this.attributes.add(key);
    else this.attributes.delete(key);
  }
  hasAttribute(key: string) { return this.attributes.has(key); }
  reset() {}
}

function fakeDocument() {
  const nodes: Record<string, Element> = {};
  const node = (id: string) => nodes[id] ??= new Element();
  const document = {
    documentElement: new Element(),
    querySelectorAll: () => [],
    getElementById: node,
    querySelector: (selector: string) => node(selector.slice(1)),
    createElement: () => new Element(),
    addEventListener() {},
    hidden: false,
  };
  return { document, node };
}

function fakeWindow(language?: string) {
  const storage = new Map<string, string>();
  if (language) storage.set("thunder-mcp.ui.language", language);
  const events: Record<string, (event: object) => void> = {};
  const window = {
    top: {} as object,
    confirm: () => true,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    events,
    addEventListener(name: string, listener: (event: object) => void) { events[name] = listener; },
  };
  window.top = window;
  return window;
}

async function fixture(expiresAt: number, overrides: Partial<ReviewItem> = {}, more: Partial<ReviewItem>[] = [],
  language?: string, empty = false) {
  const item: ReviewItem = {
    reviewId: "private-id", clientId: "client", kind: "trash",
    operationId: "public-id", accountName: "test", folderName: "Inbox",
    destinationName: "Trash", expiresAt,
    messages: [{ subject: "<b>subject</b>", author: "a@example.invalid", date: "2026-12-01T00:00:00Z" }],
    ...overrides,
  };
  const sent: ReviewAction[] = [];
  const { document, node } = fakeDocument();
  const messenger = { runtime: { async sendMessage(action: ReviewAction) {
    sent.push(action);
    if (action.type === "review.list") return empty ? [] : [item, ...more.map(extra => ({ ...item, ...extra }))];
    return { submitted: true };
  } } };
  const window = fakeWindow(language);
  const userActivation = { isActive: true };
  runInNewContext(script, {
    messenger, window, document, Option: class {}, navigator: { userActivation }, setInterval() {},
  });
  await Bun.sleep(0);
  return { node, sent, userActivation, document, window };
}

test("an empty review explains where new requests appear and never offers a decision", async () => {
  const { node, sent } = await fixture(0, {}, [], "zh-CN", true);
  expect(node("status-panel").dataset.state).toBe("empty");
  expect(node("status-detail").textContent).toContain("自动打开");
  expect(node("review").hidden).toBe(true);
  expect(node("pending-note").hidden).toBe(true);
  node("language").listeners.click!({});
  expect(node("status").textContent).toBe("No requests to review");
  expect(sent).toEqual([{ type: "review.list" }]);
});

test("saving a draft explains the separate send request without promising another prompt", async () => {
  const { node } = await fixture(Date.now() + 60_000, { kind: "reply",
    compose: { from: "from@example.invalid", to: ["to@example.invalid"], cc: [], subject: "reply", body: "ok" } });
  expect(node("approve").textContent).toBe("保存回复草稿");
  expect(node("notice").textContent).toContain("必须另发请求");
  expect(node("messages-heading").textContent).toBe("原邮件");
  node("language").listeners.click!({});
  expect(node("notice").textContent).toContain("request sending separately");
  node("reject").listeners.click!({ isTrusted: true });
  await Bun.sleep(0);
  expect(node("status-panel").dataset.state).toBe("rejected");
  expect(node("operation").textContent).toBe("");
  expect(node("body").textContent).not.toContain("ok");
});

test("review uses the saved locale, keeps mail intact and never approves on a language change", async () => {
  const { node, sent, document, window } = await fixture(Date.now() + 60_000, {
    kind: "delete", messages: [{ subject: "不能翻译 Subject", author: "Alice", date: "invalid" }],
  }, [], "en");
  expect(document.documentElement.lang).toBe("en");
  expect(node("language").textContent).toBe("简体中文");
  expect(node("title").textContent).toContain("Delete permanently");
  expect(node("delete-warning").textContent).toContain("cannot be undone");
  expect(node("messages").children[0]!.children[0]!.textContent).toBe("不能翻译 Subject");
  expect(node("approve").disabled).toBe(true);
  window.events.storage!({ key: "thunder-mcp.ui.language", newValue: "zh-CN" });
  expect(node("title").textContent).toContain("永久删除邮件");
  expect(node("delete-warning").textContent).toContain("无法撤销");
  expect(node("approve").disabled).toBe(true);
  expect(node("confirm-delete").checked).toBe(false);
  expect(sent).toEqual([{ type: "review.list" }]);
});

test("approval requires a visible, activated tab and a genuine click; no headers become markup", async () => {
  const { node, sent, userActivation, document } = await fixture(Date.now() + 60_000);
  expect(node("messages").children[0]!.children[0]!.textContent).toBe("<b>subject</b>");
  const click = node("approve").listeners.click!;
  click({ isTrusted: false });
  userActivation.isActive = false;
  click({ isTrusted: true });
  userActivation.isActive = true;
  document.hidden = true;
  click({ isTrusted: true });
  expect(sent).toEqual([{ type: "review.list" }]);
  document.hidden = false;
  click({ isTrusted: true });
  click({ isTrusted: true });
  await Bun.sleep(0);
  expect(sent.slice(1)).toEqual([{ type: "review.decide", decision: "approve", reviewId: "private-id" }]);
  expect(node("review").hidden).toBe(true);
});

test("expired reviews disable decisions", async () => {
  const { node, sent } = await fixture(Date.now() - 1);
  expect(node("timer").textContent).toBe("已过期");
  expect(node("expiry").hidden).toBe(false);
  expect(node("reject").disabled).toBe(true);
  expect(node("approve").disabled).toBe(true);
  node("approve").listeners.click!({ isTrusted: true });
  expect(sent).toHaveLength(1);
});

test("multiple reviews require an explicit selection and approve only the displayed request", async () => {
  const { node, sent } = await fixture(Date.now() + 60_000, {}, [
    { reviewId: "other-private-id", operationId: "other-operation", kind: "archive" },
  ]);
  const picker = node("requests");
  const approve = node("approve");
  const click = () => approve.listeners.click!({ isTrusted: true });
  expect(node("picker").hidden).toBe(false);
  expect(picker.value).toBe("");
  expect(node("review").hidden).toBe(true);
  expect(approve.disabled).toBe(true);
  expect(node("reject").disabled).toBe(true);
  click();
  picker.value = "private-id";
  picker.listeners.change!({ isTrusted: false });
  click();
  expect(sent).toHaveLength(1);

  picker.value = "other-private-id";
  picker.listeners.change!({ isTrusted: true });
  expect(node("review").hidden).toBe(false);
  expect(node("operation").textContent).toBe("other-operation");
  expect(approve.disabled).toBe(false);
  node("refresh").listeners.click!({ isTrusted: true });
  await Bun.sleep(0);
  expect(picker.value).toBe("");
  expect(node("review").hidden).toBe(true);
  picker.value = "other-private-id";
  picker.listeners.change!({ isTrusted: true });
  click();
  expect(sent.slice(2)).toEqual([{ type: "review.decide", decision: "approve", reviewId: "other-private-id" }]);
});

test("sending needs a complete preview and separate acknowledgement, even with an active tab", async () => {
  const expires = Date.now() + 60_000;
  const incomplete = await fixture(expires, { kind: "send" });
  incomplete.node("confirm-send").checked = true;
  incomplete.node("confirm-send").listeners.change!({ isTrusted: true });
  expect(incomplete.node("approve").disabled).toBe(true);

  const compose = {
    from: "sender@example.invalid", to: ["first@example.invalid", "second@example.invalid"],
    cc: ["cc@example.invalid"], subject: "<b>Hello</b>", body: "Hello\n\n" + "<img>".repeat(2000),
  };
  const { node, sent } = await fixture(expires, { kind: "send", compose });
  expect(node("to").textContent).toBe(compose.to.join("\n"));
  expect(node("cc").textContent).toBe(compose.cc[0]!);
  expect(node("body").textContent).toBe(compose.body);
  expect(node("subject").textContent).toBe(compose.subject);
  expect(node("approve").disabled).toBe(true);
  node("approve").listeners.click!({ isTrusted: true });
  expect(sent).toHaveLength(1);
  node("confirm-send").checked = true;
  node("confirm-send").listeners.change!({ isTrusted: false });
  expect(node("approve").disabled).toBe(true);
  expect(node("confirm-send").checked).toBe(false);
  node("confirm-send").checked = true;
  node("confirm-send").listeners.change!({ isTrusted: true });
  expect(node("approve").disabled).toBe(false);
  node("approve").listeners.click!({ isTrusted: true });
  expect(sent[1]).toEqual({ type: "review.decide", decision: "approve", reviewId: "private-id" });
});

test("permanent deletion requires a trusted acknowledgement and a separate genuine approval", async () => {
  const { node, sent } = await fixture(Date.now() + 60_000, { kind: "delete", destinationName: "" });
  const approve = node("approve");
  const checkbox = node("confirm-delete");
  const click = () => approve.listeners.click!({ isTrusted: true });
  expect(node("account").textContent).toBe("test");
  expect(node("folder").textContent).toBe("Inbox");
  expect(node("delete-warning").hidden).toBe(false);
  expect(node("delete-warning").textContent).toContain("无法撤销");
  expect(node("delete-confirmation").hidden).toBe(false);
  expect(node("send-confirmation").hidden).toBe(true);
  expect(approve.textContent).toContain("永久删除");
  expect(approve.hasAttribute("data-caution")).toBe(true);
  expect(approve.disabled).toBe(true);
  click();
  let canceled = false;
  checkbox.listeners.click!({ isTrusted: false, preventDefault() { canceled = true; } });
  expect(canceled).toBe(true);
  checkbox.checked = true;
  checkbox.listeners.change!({ isTrusted: false });
  click();
  expect(approve.disabled).toBe(true);
  checkbox.checked = true;
  checkbox.listeners.change!({ isTrusted: true });
  expect(approve.disabled).toBe(false);
  approve.listeners.click!({ isTrusted: false });
  checkbox.checked = false;
  checkbox.listeners.change!({ isTrusted: true });
  click();
  expect(sent).toHaveLength(1);
  checkbox.checked = true;
  checkbox.listeners.change!({ isTrusted: true });
  click();
  expect(sent.slice(1)).toEqual([{ type: "review.decide", decision: "approve", reviewId: "private-id" }]);
});

test("empty trash always shows the full count, limits the preview, and resets consent on selection", async () => {
  const messages = Array.from({ length: 27 }, (_, i) => ({
    subject: "mail-" + i, author: "a@example.invalid", date: "2026-12-01T00:00:00Z",
  }));
  const { node, sent } = await fixture(Date.now() + 60_000, {
    kind: "emptyTrash", folderName: "Trash", destinationName: "", total: 27, messages,
  }, [
    { reviewId: "second", operationId: "other-operation", messages: messages.slice(0, 20) },
    { reviewId: "third", operationId: "small", total: 1, messages: messages.slice(0, 1) },
  ]);
  const select = (id: string) => {
    node("requests").value = id;
    node("requests").listeners.change!({ isTrusted: true });
  };
  const checkbox = node("confirm-delete");
  const approve = node("approve");
  select("private-id");
  expect(node("messages").children).toHaveLength(20);
  expect(node("messages").children[19]!.children[0]!.textContent).toBe("mail-19");
  expect(node("title").textContent).toContain("清空垃圾箱 · 27 封");
  expect(node("delete-warning").textContent).toContain("全部 27 封");
  expect(node("notice").textContent).toContain("前 20 封");
  expect(approve.textContent).toContain("27 封");
  expect(approve.disabled).toBe(true);
  checkbox.checked = true;
  checkbox.listeners.change!({ isTrusted: true });
  expect(approve.disabled).toBe(false);
  select("third");
  expect(node("notice").textContent).toContain("全部 1 封");
  expect(checkbox.checked).toBe(false);
  expect(approve.disabled).toBe(true);
  select("second");
  expect(approve.disabled).toBe(true);
  checkbox.checked = true;
  checkbox.listeners.change!({ isTrusted: true });
  approve.listeners.click!({ isTrusted: true });
  expect(sent.slice(1)).toEqual([{ type: "review.decide", decision: "approve", reviewId: "second" }]);
});

test("an incomplete deletion preview can only be rejected", async () => {
  const invalid: Partial<ReviewItem>[] = [
    { kind: "delete", messages: [] }, { kind: "delete", accountName: "" }, { kind: "delete", folderName: "" },
    { kind: "emptyTrash" }, { kind: "emptyTrash", total: 0 }, { kind: "emptyTrash", total: 23 },
  ];
  for (const item of invalid) {
    const { node, sent } = await fixture(Date.now() + 60_000, item);
    const checkbox = node("confirm-delete");
    expect(checkbox.disabled).toBe(true);
    checkbox.checked = true;
    checkbox.listeners.change!({ isTrusted: true });
    expect(node("approve").disabled).toBe(true);
    node("approve").listeners.click!({ isTrusted: true });
    node("reject").listeners.click!({ isTrusted: true });
    expect(sent.slice(1)).toEqual([{ type: "review.decide", decision: "reject", reviewId: "private-id" }]);
  }
});

test("automatic discovery can pair only through one trusted foreground click without any credentials", async () => {
  const { document, node } = fakeDocument();
  const userActivation = { isActive: true };
  const window = fakeWindow();
  const actions: SettingsAction[] = [];
  const response: SettingsStatus = {
    paired: false, state: "disconnected", needsNewConsent: false, discovery: "searching", port: 43210,
    confirmations: defaultConfirmations(),
  };
  const complete = Promise.withResolvers<void>();
  let unavailable = false;
  const messenger = {
    permissions: { getAll: async () => ({ permissions: [] }) },
    runtime: {
      getManifest: () => manifest,
      async sendMessage(action: SettingsAction) {
        actions.push(action);
        if (unavailable) throw new Error("offline");
        if (action.type === "pair") {
          await complete.promise;
          return { ...response, state: "connecting", paired: true };
        }
        return { ...response };
      },
    },
  };
  let tick!: () => void;
  runInNewContext(await bundle("options"), {
    document, window, messenger, navigator: { userActivation }, setTimeout, clearTimeout,
    setInterval(callback: () => void, ms: number) { if (ms === 2000) tick = callback; },
  });
  const pair = node("pair");
  const click = (isTrusted = true) => pair.listeners.click!({ isTrusted });
  const refresh = async () => { tick(); await Bun.sleep(0); };
  await Bun.sleep(0);
  expect(pair.disabled).toBe(true);
  for (const state of ["missing", "offline", "mismatch", "untrusted", "in_use"] as const) {
    response.discovery = state;
    await refresh();
    expect(node("status").dataset.discovery).toBe(state);
    expect(node("service-address").hidden).toBe(true);
    expect(pair.disabled).toBe(true);
    click();
  }
  response.discovery = "ready";
  response.port = 80;
  await refresh();
  expect(pair.disabled).toBe(true);
  response.port = 43210;
  await refresh();
  expect(node("service-address").textContent).toBe("127.0.0.1:43210");
  expect(node("service-address").hidden).toBe(false);
  expect(pair.disabled).toBe(false);
  expect(document.documentElement.lang).toBe("zh-CN");
  expect(node("status").textContent).toBe("等待配对");
  const switchLanguage = () => node("language").listeners.click!({ isTrusted: true });
  const count = actions.length;
  switchLanguage();
  expect(node("status").textContent).toBe("Ready to pair");
  expect(pair.textContent).toBe("Allow pairing");
  expect(pair.disabled).toBe(false);
  expect(window.localStorage.getItem("thunder-mcp.ui.language")).toBe("en");
  expect(actions).toHaveLength(count);
  unavailable = true;
  await refresh();
  expect(pair.disabled).toBe(true);
  expect(node("service-address").hidden).toBe(true);
  expect(node("error").hidden).toBe(false);
  expect(node("error").textContent).toContain("Retrying automatically");
  switchLanguage();
  expect(node("error").textContent).toContain("正在自动重试");
  expect(pair.disabled).toBe(true);
  unavailable = false;
  response.port = 38174;
  await refresh();
  expect(node("error").hidden).toBe(true);
  expect(node("service-address").textContent).toBe("127.0.0.1:38174");
  click(false);
  document.hidden = true;
  click();
  document.hidden = false;
  userActivation.isActive = false;
  click();
  userActivation.isActive = true;
  window.top = {};
  click();
  window.top = window;
  expect(actions.every(action => action.type === "status")).toBe(true);
  const start = actions.length;
  click();
  switchLanguage();
  expect(pair.textContent).toBe("Pairing…");
  click();
  await refresh();
  expect(pair.disabled).toBe(true);
  expect(actions.slice(start)).toEqual([{ type: "pair" }]);
  complete.resolve();
  await Bun.sleep(0);
  expect(node("settings").hidden).toBe(true);
  expect(node("actions").hidden).toBe(false);
  expect(node("status").dataset.discovery).toBeUndefined();
  click();
  expect(actions.slice(start)).toEqual([{ type: "pair" }]);
  node("tab-access").listeners.keydown!({ key: "ArrowLeft", preventDefault() {} });
  expect(node("tab-connection").focused).toBe(true);
  expect(node("tab-connection").ariaSelected).toBe("true");
  expect(node("view-connection").hidden).toBe(false);
  expect(node("paired-address").textContent).toBe("127.0.0.1:38174");
  expect(node("tab-access").tabIndex).toBe(-1);
  node("tab-connection").listeners.keydown!({ key: "Home", preventDefault() {} });
  expect(node("tab-access").tabIndex).toBe(0);
  expect(node("offline").hidden).toBe(false);
  node("go-connection").listeners.click!({ isTrusted: true });
  expect(node("offline").hidden).toBe(true);
  window.confirm = () => false;
  node("disconnect").listeners.click!({ isTrusted: true });
  window.confirm = () => true;
  node("disconnect").listeners.click!({ isTrusted: false });
  expect(actions.slice(start)).toEqual([{ type: "pair" }]);
  node("disconnect").listeners.click!({ isTrusted: true });
  await Bun.sleep(0);
  expect(node("settings").hidden).toBe(false);
  expect(node("view-access").hidden).toBe(false);
  expect(node("view-connection").hidden).toBe(true);
  expect(pair.disabled).toBe(false);
  expect(actions.slice(start)).toEqual([{ type: "pair" }, { type: "disconnect" }]);
});

test("settings only requests a specific optional permission on a genuine button click", async () => {
  expect(manifest.optional_permissions).toEqual([...OPTIONAL_PERMISSIONS]);
  for (const permission of OPTIONAL_PERMISSIONS) expect(manifest.permissions).not.toContain(permission);
  expect(manifest.permissions).not.toContain("messagesDelete");
  const { document, node } = fakeDocument();
  const granted = new Set<string>();
  const messenger = {
    runtime: {
      getManifest: () => manifest,
      sendMessage: async () => ({ paired: true, state: "connected", port: 38173 }),
    },
    permissions: {
      getAll: async () => ({ permissions: [...granted] }),
      request: async ({ permissions }: { permissions: string[] }) => permissions.forEach(p => granted.add(p)),
      remove: async ({ permissions }: { permissions: string[] }) => permissions.forEach(p => granted.delete(p)),
    },
  };
  runInNewContext(await bundle("options"), { document, window: fakeWindow(), messenger, setTimeout, clearTimeout, setInterval() {} });
  await Bun.sleep(0);
  node("tab-permissions").listeners.click!({ isTrusted: true });
  expect(node("view-permissions").hidden).toBe(false);
  expect(node("view-access").hidden).toBe(true);
  for (const [id, permission] of [
    ["move", "messagesMove"], ["update", "messagesUpdate"], ["delete", "messagesDelete"],
  ] as const) {
    const click = node("toggle-" + id).listeners.click!;
    click({ isTrusted: false });
    expect(granted.size).toBe(0);
    click({ isTrusted: true });
    await Bun.sleep(0);
    expect(node("toggle-" + id).ariaChecked).toBe("true");
    expect([...granted]).toEqual([permission]);
    click({ isTrusted: true });
    await Bun.sleep(0);
    expect(node("toggle-" + id).ariaChecked).toBe("false");
    expect(granted.size).toBe(0);
  }
  const toggleSend = node("toggle-send");
  const toggleDraft = node("toggle-draft");
  expect(toggleSend.disabled).toBe(true);
  node("go-confirmation").listeners.click!({ isTrusted: true });
  expect(node("view-confirmation").hidden).toBe(false);
  expect(node("tab-confirmation").focused).toBe(true);
  node("tab-permissions").listeners.click!({ isTrusted: true });
  toggleSend.listeners.click!({ isTrusted: true });
  expect(granted.size).toBe(0);
  toggleDraft.listeners.click!({ isTrusted: true });
  await Bun.sleep(0);
  expect([...granted]).toEqual(["compose", "compose.save"]);
  expect(toggleSend.disabled).toBe(false);
  toggleSend.listeners.click!({ isTrusted: true });
  await Bun.sleep(0);
  expect(granted.has("compose.send")).toBe(true);
  toggleDraft.listeners.click!({ isTrusted: true });
  await Bun.sleep(0);
  expect(granted.size).toBe(0);
  expect(toggleSend.disabled).toBe(true);
});
