import {
  confirmationGrants, confirmationKinds,
  type ConfirmationAction, type ConfirmationKind, type ConfirmationPolicy,
} from "../../confirmation";
import type { SettingsStatus } from "../../settings";

const actions = {
  trash: { title: "移入垃圾箱", risk: "指定的邮件会直接移入垃圾箱。邮箱的自动清理规则可能随后将其永久删除。" },
  delete: { title: "永久删除", risk: "指定的邮件会跳过垃圾箱直接永久删除，无法撤销。" },
  emptyTrash: { title: "清空垃圾箱", risk: "指定账户垃圾箱内的直属邮件可能被整批永久删除，无法撤销。" },
};

function element<T extends keyof HTMLElementTagNameMap>(tag: T, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function button(id: string, text: string) {
  const control = element("button", text);
  control.type = "button";
  control.id = id;
  return control;
}

function localClick(event: MouseEvent) {
  return event.isTrusted && !document.hidden && window.top === window && navigator.userActivation.isActive;
}

export function createConfirmationControls(send: (action: ConfirmationAction) => Promise<void>) {
  const root = document.getElementById("confirmations")!;
  let paired = false;
  let policy: ConfirmationPolicy | undefined;
  let grants = new Set<string>();
  let selected: ConfirmationKind | undefined;
  let saving = false;
  let acknowledged = false;

  const banner = element("div");
  banner.id = "direct-deletion";
  banner.hidden = true;
  const bannerText = element("p");
  bannerText.role = "status";
  const restoreAll = button("confirmation-restore-all", "全部恢复确认");
  restoreAll.addEventListener("click", event => {
    if (!localClick(event) || !paired || saving || banner.hidden) return;
    void change(confirmationKinds.filter(kind => policy?.[kind] === false), true);
  });
  banner.append(bannerText, restoreAll);
  document.getElementById("actions")!.prepend(banner);

  const summary = element("p");
  summary.id = "confirmation-summary";
  root.append(element("h2", "删除操作确认"), summary);
  const rows = confirmationKinds.map(kind => {
    const row = element("div");
    row.className = "row grant";
    const label = element("div");
    const status = element("p");
    status.id = "confirmation-status-" + kind;
    label.append(element("b", actions[kind].title), status);
    const toggle = button("confirmation-" + kind, "关闭确认");
    toggle.disabled = true;
    toggle.addEventListener("click", event => {
      if (!localClick(event) || toggle.disabled || !paired || saving) return;
      if (policy?.[kind] === false) return void change([kind], true);
      if (!policy || !grants.has(confirmationGrants[kind])) return;
      selected = kind;
      acknowledged = check.checked = false;
      heading.textContent = "关闭「" + actions[kind].title + "」的逐批确认？";
      risk.textContent = actions[kind].risk + "所有获准执行此操作的客户端都将直接执行新请求，误操作或恶意指令可能造成邮件丢失。";
      commit.textContent = "确认关闭「" + actions[kind].title + "」的逐批确认";
      render();
      check.focus();
    });
    row.append(label, toggle);
    root.append(row);
    return { kind, status, toggle };
  });

  const warning = element("div");
  warning.id = "confirmation-warning";
  warning.hidden = true;
  const heading = element("b");
  const risk = element("p");
  risk.role = "alert";
  const label = element("label");
  label.className = "consent";
  const check = element("input");
  check.id = "confirmation-risk";
  check.type = "checkbox";
  check.autocomplete = "off";
  label.append(check, element("span", "我已了解风险，同意今后不再弹窗确认此操作。"));
  const cancel = button("confirmation-cancel", "取消");
  const commit = button("confirmation-commit", "");
  warning.append(heading, risk, label, cancel, commit);
  root.append(warning, element("p", "设置会保存在本机。待审请求仍需手动确认。撤销对应权限或解除配对后恢复逐批确认。"));

  function closeWarning() {
    selected = undefined;
    acknowledged = check.checked = false;
    warning.hidden = true;
    commit.disabled = true;
  }

  function render() {
    if (selected && (!paired || !policy?.[selected] || !grants.has(confirmationGrants[selected]))) closeWarning();
    warning.hidden = !selected;
    commit.disabled = !selected || saving || !acknowledged || !check.checked;
    const enabled: string[] = [];
    for (const { kind, status, toggle } of rows) {
      const direct = policy?.[kind] === false;
      const allowed = grants.has(confirmationGrants[kind]);
      if (direct) enabled.push(actions[kind].title);
      toggle.textContent = direct ? "恢复确认" : "关闭确认";
      toggle.disabled = !paired || !policy || saving || (!direct && !allowed);
      status.toggleAttribute("data-direct", direct);
      status.textContent = direct ? "不弹窗，直接执行" : allowed ? "每批确认" : "每批确认，请先开启对应权限";
    }
    summary.toggleAttribute("data-direct", enabled.length > 0);
    summary.textContent = enabled.length
      ? enabled.join("、") + "已关闭确认。获授权的客户端可以直接执行。"
      : "默认每批都要在 Thunderbird 中确认。三项设置相互独立。";
    banner.hidden = !paired || !enabled.length;
    restoreAll.disabled = saving;
    if (bannerText.textContent !== summary.textContent) bannerText.textContent = summary.textContent;
  }

  async function change(kinds: ConfirmationKind[], required: boolean) {
    closeWarning();
    saving = true;
    render();
    try {
      for (const kind of kinds) await send({ type: "confirmation", kind, required });
    } finally {
      saving = false;
      render();
    }
  }

  check.addEventListener("click", event => {
    if (!localClick(event)) event.preventDefault();
  });
  check.addEventListener("change", event => {
    acknowledged = event.isTrusted && check.checked;
    check.checked = acknowledged;
    render();
  });
  cancel.addEventListener("click", closeWarning);
  commit.addEventListener("click", event => {
    if (!localClick(event) || commit.disabled || !selected || !acknowledged || !check.checked) return;
    void change([selected], false);
  });

  return {
    render(status: SettingsStatus) {
      paired = status.paired;
      policy = status.confirmations;
      render();
    },
    setGrants(value: Set<string>) {
      grants = value;
      render();
    },
  };
}
