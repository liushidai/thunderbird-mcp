import { expect, test } from "bun:test";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { ReviewAction, ReviewItem } from "../src/review";
import manifest from "../manifest.json";
import { OPTIONAL_PERMISSIONS } from "../src/settings";

async function bundle(page: string) {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "../src/ui", page, "index.ts")],
    target: "browser", format: "iife", throw: true,
  });
  return build.outputs[0]!.text();
}
const script = await bundle("review");

// No browser or real mailbox involved. Only the two extension tabs' event surface is modeled.
class Element {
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
    getElementById: node,
    querySelector: (selector: string) => node(selector.slice(1)),
    createElement: () => new Element(),
    addEventListener() {},
    hidden: false,
  };
  return { document, node };
}

async function fixture(expiresAt: number, overrides: Partial<ReviewItem> = {}, more: Partial<ReviewItem>[] = []) {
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
    return action.type === "review.list" ? [item, ...more.map(extra => ({ ...item, ...extra }))] : { submitted: true };
  } } };
  const window = {};
  Object.assign(window, { top: window });
  const userActivation = { isActive: true };
  runInNewContext(script, {
    messenger, window, document, Option: class {}, navigator: { userActivation }, setInterval() {},
  });
  await Bun.sleep(0);
  return { node, sent, userActivation, document };
}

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
  incomplete.node("confirm-send").listeners.change!({});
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
  node("confirm-send").listeners.change!({});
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
  runInNewContext(await bundle("options"), { document, messenger, setInterval() {} });
  await Bun.sleep(0);
  for (const [id, permission] of [
    ["move", "messagesMove"], ["update", "messagesUpdate"], ["delete", "messagesDelete"],
  ] as const) {
    const click = node("toggle-" + id).listeners.click!;
    click({ isTrusted: false });
    expect(granted.size).toBe(0);
    click({ isTrusted: true });
    await Bun.sleep(0);
    expect([...granted]).toEqual([permission]);
    click({ isTrusted: true });
    await Bun.sleep(0);
    expect(granted.size).toBe(0);
  }
  const toggleSend = node("toggle-send");
  const toggleDraft = node("toggle-draft");
  expect(toggleSend.disabled).toBe(true);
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
