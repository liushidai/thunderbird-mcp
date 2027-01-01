import { expect, test } from "bun:test";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { ConfirmationAction, ConfirmationPolicy } from "../src/confirmation";

const bundle = await Bun.build({
  entrypoints: [join(import.meta.dir, "../src/ui/options/confirmation.ts")],
  target: "browser", format: "cjs", throw: true,
});
const source = await bundle.outputs[0]!.text();

class Element {
  id = "";
  ariaExpanded: string | null = null;
  focused = false;
  textContent = "";
  disabled = false;
  checked = false;
  hidden = false;
  children: Element[] = [];
  attributes = new Set<string>();
  events: Record<string, (event: object) => void> = {};
  parent?: Element;
  append(...items: Element[]) {
    for (const item of items) {
      if (item.parent) item.parent.children = item.parent.children.filter(child => child !== item);
      item.parent = this;
      this.children.push(item);
    }
  }
  prepend(...items: Element[]) { this.children.unshift(...items); }
  toggleAttribute(name: string, value: boolean) {
    if (value) this.attributes.add(name);
    else this.attributes.delete(name);
  }
  focus() { this.focused = true; }
  addEventListener(type: string, fn: (event: object) => void) { this.events[type] = fn; }
  emit(type: string, isTrusted = true) {
    let canceled = false;
    this.events[type]!({ isTrusted, preventDefault() { canceled = true; } });
    return canceled;
  }
}

function fixture() {
  const root = new Element();
  const elements: Element[] = [];
  const document = {
    hidden: false,
    getElementById: () => root,
    createElement() { const node = new Element(); elements.push(node); return node; },
  };
  const node = (id: string) => elements.find(e => e.id === "confirmation-" + id)!;
  const sent: ConfirmationAction[] = [];
  const policy: ConfirmationPolicy = { trash: true, delete: true, emptyTrash: true };
  const module = { exports: {} as {
    createConfirmationControls(send: (action: ConfirmationAction) => Promise<void>): {
      render(result: { paired: boolean; confirmations: ConfirmationPolicy }): void;
      setGrants(grants: Set<string>): void;
    };
  } };
  const userActivation = { isActive: true };
  const window = {};
  Object.assign(window, { top: window });
  runInNewContext(source, { module, document, window, navigator: { userActivation } });
  const controls = module.exports.createConfirmationControls(async action => {
    sent.push(action);
    policy[action.kind] = action.required;
    controls.render({ paired: true, confirmations: { ...policy } });
  });
  controls.render({ paired: true, confirmations: { ...policy } });
  return { controls, node, sent, document, userActivation, banner: root.children[0]! };
}

test("confirmation rows identify missing permissions and keep the warning with the selected action", () => {
  const { controls, node, sent } = fixture();
  expect(node("status-trash").textContent).toContain("移动邮件");
  for (const kind of ["delete", "emptyTrash"]) expect(node("status-" + kind).textContent).toContain("永久删除");
  controls.setGrants(new Set(["messagesDelete", "messagesMove"]));
  const warning = node("warning");
  node("delete").emit("click");
  expect(node("delete").ariaExpanded).toBe("true");
  expect(warning.parent).toBe(node("delete").parent!.parent!);
  node("trash").emit("click");
  expect(node("delete").ariaExpanded).toBe("false");
  expect(warning.parent).toBe(node("trash").parent!.parent!);
  expect(warning.children[0]!.textContent).toContain("移入垃圾箱");
  warning.events.keydown!({ key: "Escape" });
  expect(warning.hidden).toBe(true);
  expect(node("trash").focused).toBe(true);
  expect(node("trash").ariaExpanded).toBe("false");
  node("emptyTrash").emit("click");
  node("emptyTrash").emit("click");
  expect(warning.hidden).toBe(true);
  expect(sent).toEqual([]);
});

test("turning off review needs a real local click, explicit risk acknowledgement, and a second click", async () => {
  const { controls, node, sent, document, userActivation } = fixture();
  for (const kind of ["trash", "delete", "emptyTrash"]) expect(node(kind).disabled).toBe(true);
  controls.setGrants(new Set(["messagesDelete"]));
  expect(node("trash").disabled).toBe(true);
  expect(node("delete").disabled).toBe(false);
  const warning = node("warning");
  const risk = node("risk");
  const commit = node("commit");
  node("delete").emit("click", false);
  userActivation.isActive = false;
  node("delete").emit("click");
  expect(warning.hidden).toBe(true);
  userActivation.isActive = true;
  node("delete").emit("click");
  expect(warning.hidden).toBe(false);
  expect(warning.children[1]!.textContent).toContain("无法撤销");
  expect(commit.disabled).toBe(true);
  expect(risk.emit("click", false)).toBe(true);
  risk.checked = true;
  risk.emit("change", false);
  expect(risk.checked).toBe(false);
  commit.emit("click");
  expect(sent).toHaveLength(0);
  risk.checked = true;
  risk.emit("change");
  expect(commit.disabled).toBe(false);
  node("emptyTrash").emit("click");
  expect(risk.checked).toBe(false);
  expect(commit.disabled).toBe(true);
  expect(commit.textContent).toContain("清空垃圾箱");
  risk.checked = true;
  risk.emit("change");
  commit.emit("click", false);
  document.hidden = true;
  commit.emit("click");
  expect(sent).toHaveLength(0);
  document.hidden = false;
  commit.emit("click");
  await Bun.sleep(0);
  expect(sent).toEqual([{ type: "confirmation", kind: "emptyTrash", required: false }]);
  expect(warning.hidden).toBe(true);
  expect(node("summary").attributes.has("data-direct")).toBe(true);
  expect(node("summary").textContent).toContain("清空垃圾箱");
  expect(node("status-delete").textContent).toBe("每批确认");
  expect(node("emptyTrash").textContent).toBe("恢复确认");
  node("emptyTrash").emit("click");
  await Bun.sleep(0);
  expect(sent[1]).toEqual({ type: "confirmation", kind: "emptyTrash", required: true });
  expect(node("summary").attributes.has("data-direct")).toBe(false);
});

test("canceling, losing permission or unpairing closes an open confirmation warning", () => {
  const { controls, node, sent } = fixture();
  controls.setGrants(new Set(["messagesMove"]));
  const toggle = node("trash");
  const warning = node("warning");
  toggle.emit("click");
  expect(warning.hidden).toBe(false);
  node("cancel").emit("click");
  expect(warning.hidden).toBe(true);
  toggle.emit("click");
  controls.setGrants(new Set());
  expect(warning.hidden).toBe(true);
  expect(toggle.disabled).toBe(true);
  controls.setGrants(new Set(["messagesMove"]));
  toggle.emit("click");
  controls.render({ paired: false, confirmations: { trash: true, delete: true, emptyTrash: true } });
  node("commit").emit("click");
  expect(warning.hidden).toBe(true);
  expect(sent).toEqual([]);
});

test("a persistent top-level warning restores all disabled confirmations in a single user action", async () => {
  const { controls, node, sent, banner } = fixture();
  expect(banner.hidden).toBe(true);
  controls.render({ paired: true, confirmations: { trash: false, delete: true, emptyTrash: false } });
  expect(banner.hidden).toBe(false);
  expect(banner.children[0]!.textContent).toContain("移入垃圾箱、清空垃圾箱");
  node("restore-all").emit("click", false);
  expect(sent).toEqual([]);
  node("restore-all").emit("click");
  await Bun.sleep(0);
  expect(sent).toEqual([
    { type: "confirmation", kind: "trash", required: true },
    { type: "confirmation", kind: "emptyTrash", required: true },
  ]);
  expect(banner.hidden).toBe(true);
});
