import {
  confirmationGrants, confirmationKinds,
  type ConfirmationAction, type ConfirmationKind, type ConfirmationPolicy,
} from "../../confirmation";
import type { SettingsStatus } from "../../settings";
import { onLanguageChange, t } from "../language";

const actions = {
  trash: {
    title: () => t("移入垃圾箱", "Move to Trash"),
    risk: () => t("邮件会直接移入垃圾箱，之后可能被邮箱自动清理。",
      "Messages will go straight to Trash. Automatic cleanup may delete them permanently."),
  },
  delete: {
    title: () => t("永久删除", "Delete permanently"),
    risk: () => t("邮件会跳过垃圾箱，直接永久删除，无法撤销。",
      "Messages will be permanently deleted without going to Trash. This cannot be undone."),
  },
  emptyTrash: {
    title: () => t("清空垃圾箱", "Empty Trash"),
    risk: () => t("垃圾箱中的邮件可被整批永久删除，无法撤销。子文件夹不受影响。",
      "All messages in Trash can be permanently deleted at once. This cannot be undone. Subfolders are excluded."),
  },
};

function button(id: string) {
  const control = document.createElement("button");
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

  const banner = document.createElement("div");
  banner.id = "direct-deletion";
  banner.hidden = true;
  const bannerText = document.createElement("p");
  bannerText.id = "confirmation-summary";
  bannerText.role = "status";
  const restoreAll = button("confirmation-restore-all");
  restoreAll.addEventListener("click", event => {
    if (!localClick(event) || !paired || saving || banner.hidden) return;
    void change(confirmationKinds.filter(kind => policy?.[kind] === false), true);
  });
  banner.append(bannerText, restoreAll);
  document.getElementById("actions")!.prepend(banner);

  const sectionTitle = document.createElement("h2");
  const intro = document.createElement("p");
  root.append(sectionTitle, intro);
  const rows = confirmationKinds.map(kind => {
    const rule = document.createElement("div");
    rule.className = "confirmation-rule";
    const row = document.createElement("div");
    row.className = "row";
    const label = document.createElement("div");
    const title = document.createElement("b");
    const status = document.createElement("p");
    status.id = "confirmation-status-" + kind;
    label.append(title, status);
    const toggle = button("confirmation-" + kind);
    toggle.disabled = true;
    toggle.addEventListener("click", event => {
      if (!localClick(event) || toggle.disabled || !paired || saving) return;
      if (policy?.[kind] === false) return void change([kind], true);
      if (!policy || !grants.has(confirmationGrants[kind])) return;
      if (selected === kind) return dismissWarning();
      selected = kind;
      acknowledged = check.checked = false;
      rule.append(warning);
      describeWarning(kind);
      render();
      check.focus();
    });
    row.append(label, toggle);
    rule.append(row);
    root.append(rule);
    return { kind, title, status, toggle };
  });

  const warning = document.createElement("div");
  warning.id = "confirmation-warning";
  warning.role = "group";
  warning.hidden = true;
  const heading = document.createElement("b");
  const risk = document.createElement("p");
  risk.role = "alert";
  const label = document.createElement("label");
  label.className = "consent";
  const check = document.createElement("input");
  check.id = "confirmation-risk";
  check.type = "checkbox";
  check.autocomplete = "off";
  const acknowledgement = document.createElement("span");
  label.append(check, acknowledgement);
  const cancel = button("confirmation-cancel");
  const commit = button("confirmation-commit");
  warning.append(heading, risk, label, cancel, commit);
  const note = document.createElement("p");
  root.append(note);

  function describeWarning(kind: ConfirmationKind) {
    const title = actions[kind].title();
    heading.textContent = t(`关闭「${title}」确认？`, `Turn off confirmation for “${title}”?`);
    warning.ariaLabel = heading.textContent;
    risk.textContent = actions[kind].risk() + t(
      "所有已获授权的客户端都能直接执行此操作，误操作可能导致邮件丢失。",
      " Any authorized client can do this without asking. A mistake could cause mail loss.",
    );
    commit.textContent = t(`关闭「${title}」确认`, `Turn off confirmation for “${title}”`);
  }

  function translate() {
    sectionTitle.textContent = t("删除确认", "Deletion confirmations");
    intro.textContent = t("默认每批都要确认。更改只对新请求生效。",
      "Thunderbird asks before each batch by default. Changes apply only to new requests.");
    restoreAll.textContent = t("恢复全部确认", "Restore all confirmations");
    for (const { kind, title } of rows) title.textContent = actions[kind].title();
    acknowledgement.textContent = t("我了解风险，允许今后跳过确认。", "I accept the risk of skipping future confirmations.");
    cancel.textContent = t("取消", "Cancel");
    note.textContent = t("撤销对应权限或解除配对后，会恢复每批确认。",
      "Revoking a permission or unpairing restores confirmation for each batch.");
    if (selected) describeWarning(selected);
    render();
  }

  function closeWarning() {
    selected = undefined;
    acknowledged = check.checked = false;
    warning.hidden = true;
    commit.disabled = true;
  }

  function dismissWarning() {
    const current = rows.find(row => row.kind === selected);
    closeWarning();
    render();
    current?.toggle.focus();
  }

  function render() {
    if (selected && (!paired || !policy?.[selected] || !grants.has(confirmationGrants[selected]))) closeWarning();
    warning.hidden = !selected;
    commit.disabled = !selected || saving || !acknowledged || !check.checked;
    const enabled: string[] = [];
    for (const { kind, status, toggle } of rows) {
      const direct = policy?.[kind] === false;
      const allowed = grants.has(confirmationGrants[kind]);
      if (direct) enabled.push(actions[kind].title());
      const expanded = selected === kind;
      toggle.textContent = direct ? t("恢复确认", "Restore confirmation")
        : expanded ? t("收起", "Collapse") : t("关闭确认", "Turn off confirmation");
      toggle.ariaLabel = toggle.textContent + " · " + actions[kind].title();
      toggle.ariaExpanded = direct ? null : String(expanded);
      toggle.toggleAttribute("data-restore", direct);
      toggle.disabled = !paired || !policy || saving || (!direct && !allowed);
      status.toggleAttribute("data-direct", direct);
      status.textContent = direct ? t("直接执行，无需确认", "Runs without confirmation")
        : allowed ? t("每批确认", "Ask for each batch")
          : kind === "trash"
            ? t("请先在「邮件权限」中开启「移动邮件」", "Enable “Move messages” in Mail permissions first.")
            : t("请先在「邮件权限」中开启「永久删除」", "Enable “Permanent deletion” in Mail permissions first.");
    }
    bannerText.toggleAttribute("data-direct", enabled.length > 0);
    const summary = enabled.length
      ? t(`${enabled.join("、")}已关闭确认，获授权的客户端可直接执行。`,
        `Authorized clients can run “${enabled.join("”, “")}” without confirmation.`) : "";
    banner.hidden = !paired || !enabled.length;
    restoreAll.disabled = saving;
    if (bannerText.textContent !== summary) bannerText.textContent = summary;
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
  cancel.addEventListener("click", dismissWarning);
  warning.addEventListener("keydown", event => {
    if (event.key === "Escape") dismissWarning();
  });
  commit.addEventListener("click", event => {
    if (!localClick(event) || commit.disabled || !selected || !acknowledged || !check.checked) return;
    void change([selected], false);
  });

  translate();
  onLanguageChange(translate);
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
