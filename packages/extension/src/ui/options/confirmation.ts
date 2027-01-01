import {
  hasConfirmationGrants,
  type ConfirmationAction, type ConfirmationKind, type ConfirmationPolicy,
} from "../../confirmation";
import type { SettingsStatus } from "../../settings";
import { onLanguageChange, t } from "../language";
import { operationLabels } from "../operation-labels";

type Labels = [string, string];
const groups: { title: Labels; kinds: ConfirmationKind[] }[] = [
  { title: ["整理邮件", "Organize mail"], kinds: ["move", "archive", "mark", "tags"] },
  { title: ["撰写与发送", "Compose and send"], kinds: ["draft", "reply", "send"] },
  { title: ["删除邮件", "Delete mail"], kinds: ["trash", "delete", "emptyTrash"] },
];

const risks: Record<ConfirmationKind, Labels> = {
  move: ["客户端可将邮件移到指定文件夹，包括把邮件移出收件箱。",
    "Messages can leave your inbox and move straight to another folder."],
  archive: ["邮件会直接移到归档文件夹，不再显示在原文件夹中。",
    "Messages can leave your inbox and move straight to Archive."],
  mark: ["邮件可直接标为已读或未读，你可能错过尚未阅读的邮件。",
    "Messages can be marked as read or unread. You may miss mail you haven’t read."],
  tags: ["客户端可直接添加或移除邮件标签。",
    "Clients can add or remove tags on your messages."],
  draft: ["客户端可直接保存新草稿。发送时是否询问，取决于「发送邮件」的设置。",
    "Clients can save new drafts. The “Send message” setting controls approval for sending."],
  reply: ["客户端可直接保存回复草稿。发送时是否询问，取决于「发送邮件」的设置。",
    "Clients can save reply drafts. The “Send message” setting controls approval for sending."],
  send: ["客户端可直接发送草稿。你将无法在发送前核对收件人和正文，扩展也无法撤回已发邮件。",
    "Clients can send drafts without letting you check recipients or content first. This extension cannot recall sent mail."],
  trash: ["邮件会直接移入垃圾箱，之后可能被邮箱自动清理。",
    "Messages will go straight to Trash. Automatic cleanup may delete them permanently."],
  delete: ["客户端可跳过垃圾箱永久删除邮件，无法撤销。",
    "Clients can permanently delete messages without moving them to Trash. This cannot be undone."],
  emptyTrash: ["客户端可一次永久删除垃圾箱中的所有邮件，无法撤销。子文件夹中的邮件不受影响。",
    "Clients can permanently delete all messages in Trash at once. This cannot be undone. Subfolders are excluded."],
};

const permissionLabels: Record<ConfirmationKind, string> = {
  move: "move", archive: "move", mark: "update", tags: "update", draft: "draft", reply: "draft",
  send: "send", trash: "move", delete: "delete", emptyTrash: "delete",
};

function titleFor(kind: ConfirmationKind) {
  return t(...operationLabels[kind]);
}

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
    void change({ type: "confirmation.reset" });
  });
  banner.append(bannerText, restoreAll);
  document.getElementById("actions")!.prepend(banner);

  const sectionTitle = document.createElement("h2");
  const intro = document.createElement("p");
  root.append(sectionTitle, intro);
  const sections = groups.map(group => {
    const section = document.createElement("section");
    const heading = document.createElement("h3");
    section.append(heading);
    root.append(section);
    return { group, heading, section };
  });
  const rows = sections.flatMap(({ group, section }) => group.kinds.map(kind => {
    const rule = document.createElement("div");
    rule.className = "confirmation-rule";
    const row = document.createElement("div");
    row.className = "row";
    const label = document.createElement("div");
    const title = document.createElement("b");
    const permission = document.createElement("p");
    permission.id = "confirmation-permission-" + kind;
    const grantLabel = document.getElementById(permissionLabels[kind] + "-label")!;
    const status = document.createElement("p");
    status.id = "confirmation-status-" + kind;
    status.className = "confirmation-state";
    label.append(title, permission);
    const toggle = button("confirmation-" + kind);
    toggle.disabled = true;
    toggle.addEventListener("click", event => {
      if (!localClick(event) || toggle.disabled || !paired || saving) return;
      if (policy?.[kind] === false) return void change({ type: "confirmation", kind, required: true });
      if (!policy || !hasConfirmationGrants(kind, grants)) return;
      if (selected === kind) return dismissWarning();
      selected = kind;
      acknowledged = check.checked = false;
      rule.append(warning);
      describeWarning(kind);
      render();
      check.focus();
    });
    row.append(label, status, toggle);
    rule.append(row);
    section.append(rule);
    return { kind, title, status, toggle, permission, grantLabel };
  }));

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
    const title = titleFor(kind);
    heading.textContent = t(`允许自动执行「${title}」？`, `Allow “${title}” without approval?`);
    warning.ariaLabel = heading.textContent;
    risk.textContent = t(...risks[kind]);
    commit.textContent = t(`允许自动执行「${title}」`, `Allow “${title}” without approval`);
  }

  function translate() {
    sectionTitle.textContent = t("操作确认", "Approvals");
    intro.textContent = t("客户端请求以下操作时，Thunderbird 默认会请你确认。设为自动执行后，所有已获授权的客户端都可跳过这项确认。",
      "By default, Thunderbird asks you first. Automatic actions run for any authorized client without asking.");
    restoreAll.textContent = t("全部改为先询问", "Ask before every action");
    for (const { group, heading } of sections) heading.textContent = t(...group.title);
    for (const { kind, title } of rows) title.textContent = titleFor(kind);
    acknowledgement.textContent = t("我了解风险，允许所有已获授权的客户端跳过这项确认。",
      "I understand the risk and allow all authorized clients to skip this approval.");
    cancel.textContent = t("取消", "Cancel");
    note.textContent = t("已在「待确认操作」中的请求仍需你处理。撤销邮件权限或解除配对后，对应操作会恢复为执行前询问。",
      "Pending requests still need your decision. Revoking a permission or unpairing turns approvals back on for the affected actions.");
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
    if (selected && (!paired || !policy?.[selected] || !hasConfirmationGrants(selected, grants))) closeWarning();
    warning.hidden = !selected;
    commit.disabled = !selected || saving || !acknowledged || !check.checked;
    const enabled: string[] = [];
    for (const { kind, status, toggle, permission, grantLabel } of rows) {
      const direct = policy?.[kind] === false;
      const allowed = hasConfirmationGrants(kind, grants);
      if (direct && allowed) enabled.push(titleFor(kind));
      const expanded = selected === kind;
      const grant = grantLabel.textContent;
      permission.hidden = allowed;
      permission.textContent = allowed ? "" : t(`需先在「邮件权限」中开启「${grant}」`,
        `Enable “${grant}” in Mail permissions first.`);
      status.toggleAttribute("data-direct", direct && allowed);
      status.textContent = direct ? t("自动执行", "Automatic") : t("执行前询问", "Ask before running");
      toggle.textContent = direct ? t("改为先询问", "Ask first")
        : expanded ? t("收起", "Collapse") : t("改为自动执行", "Make automatic");
      toggle.ariaLabel = [titleFor(kind), status.textContent, toggle.textContent].join(" · ");
      toggle.ariaExpanded = direct ? null : String(expanded);
      toggle.toggleAttribute("data-restore", direct);
      toggle.disabled = !paired || policy?.[kind] === undefined || saving || (!direct && !allowed);
    }
    bannerText.toggleAttribute("data-direct", enabled.length > 0);
    const summary = enabled.length
      ? t(`已授权的客户端可直接${enabled.join("、")}，无需你确认。`,
        `Authorized clients can run “${enabled.join("”, “")}” without approval.`) : "";
    banner.hidden = !paired || !enabled.length;
    restoreAll.disabled = saving;
    if (bannerText.textContent !== summary) bannerText.textContent = summary;
  }

  async function change(action: ConfirmationAction) {
    const current = action.type === "confirmation" ? rows.find(row => row.kind === action.kind) : undefined;
    closeWarning();
    saving = true;
    render();
    try {
      await send(action);
    } finally {
      saving = false;
      render();
      current?.toggle.focus();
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
    void change({ type: "confirmation", kind: selected, required: false });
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
