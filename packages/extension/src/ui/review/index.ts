import type { ReviewItem } from "../../review";
import { initLanguage, onLanguageChange, t } from "../language";
import { operationLabels as descriptions } from "../operation-labels";

initLanguage();

type Translation = [string, string];

const statuses = {
  loading: [["正在读取待确认操作…", "Loading requests…"], ["", ""]],
  empty: [["暂无待确认的操作", "No requests to review"],
    ["收到需要确认的新请求时，Thunderbird 会自动打开此页面。",
      "Thunderbird opens this page when a new request needs your approval."]],
  loadFailed: [["无法读取待确认操作", "Couldn’t load requests"],
    ["请返回设置检查本机服务是否已连接，再刷新列表。", "Check the local service connection in settings and refresh the list."]],
  rejected: [["已拒绝本次操作", "Request rejected"],
    ["本次请求不会执行。刷新列表可查看其他待确认操作。", "This request won’t run. Refresh the list to review other requests."]],
  approved: [["已确认本次操作", "Request approved"],
    ["可在客户端查询执行结果。如果已开启日志，也可返回设置查看「操作日志」。",
      "Check the result in your client. If logging is on, you can also open Activity log in settings."]],
  unknown: [["无法确认操作结果", "Couldn’t verify the result"],
    ["请先在 Thunderbird 中核对邮件，再决定是否重试，以免重复执行。",
      "Check your mail in Thunderbird before trying again to avoid repeating the action."]],
} satisfies Record<string, [Translation, Translation]>;

const approvalLabels: Record<ReviewItem["kind"], Translation> = {
  trash: ["移入垃圾箱", "Move to Trash"], move: ["确认移动", "Move messages"],
  archive: ["确认归档", "Archive messages"], mark: ["更改已读状态", "Change read status"],
  tags: ["更改标签", "Apply tag changes"], draft: ["保存草稿", "Save draft"],
  reply: ["保存回复草稿", "Save reply draft"], send: ["立即发送", "Send now"],
  delete: ["永久删除", "Delete permanently"], emptyTrash: ["清空垃圾箱", "Empty Trash"],
};

const byId = (id: string) => document.getElementById(id)!;
const review = byId("review");
const status = byId("status");
const statusPanel = byId("status-panel");
const pendingNote = byId("pending-note");
const timer = byId("timer");
const picker = byId("picker");
const requests = document.querySelector<HTMLSelectElement>("#requests")!;
const approve = document.querySelector<HTMLButtonElement>("#approve")!;
const reject = document.querySelector<HTMLButtonElement>("#reject")!;
const refresh = document.querySelector<HTMLButtonElement>("#refresh")!;
const confirmSend = document.querySelector<HTMLInputElement>("#confirm-send")!;
const confirmDelete = document.querySelector<HTMLInputElement>("#confirm-delete")!;
const deleteWarning = byId("delete-warning");
const previewLimit = 20;
let items: ReviewItem[] = [];
let selected: ReviewItem | undefined;
let statusKey: keyof typeof statuses = "loading";
let busy = false;
let acknowledged = false;

function isDeletion(kind: ReviewItem["kind"]) {
  return kind === "delete" || kind === "emptyTrash";
}

function completeDeletionPreview(item: ReviewItem) {
  if (!item.accountName.trim() || !item.folderName.trim()) return false;
  const count = item.messages.length;
  if (item.kind === "delete") return count > 0 && count <= previewLimit && (item.total === undefined || item.total === count);
  const total = item.total ?? 0;
  return Number.isSafeInteger(total) && total > 0 && count >= Math.min(total, previewLimit) && count <= total;
}

// Mail headers and client-provided labels are untrusted, including bidirectional overrides.
function plain(text: string) {
  return text.replace(/[\u202a-\u202e\u2066-\u2069]/g, t("〔方向控制符〕", "[direction control]"));
}

function renderCompose(compose?: ReviewItem["compose"]) {
  byId("compose").hidden = !compose;
  byId("from").textContent = plain(compose?.from ?? "");
  byId("to").textContent = plain(compose?.to.join("\n") ?? "") || t("无", "None");
  byId("cc").textContent = plain(compose?.cc.join("\n") ?? "") || t("无", "None");
  byId("bcc").textContent = plain(compose?.bcc?.join("\n") ?? "") || t("无", "None");
  byId("subject").textContent = plain(compose?.subject ?? "") || t("（无主题）", "(No subject)");
  byId("body").textContent = plain(compose?.body ?? "") || t("（空正文）", "(Empty body)");
}

function clearPreview() {
  selected = undefined;
  approve.disabled = reject.disabled = true;
  byId("messages").replaceChildren();
  for (const id of ["title", "client", "account", "operation", "folder", "destination", "details", "notice"]) {
    byId(id).textContent = "";
  }
  renderCompose();
  acknowledged = confirmSend.checked = confirmDelete.checked = false;
  review.hidden = true;
}

function renderStatus() {
  const [heading, detail] = statuses[statusKey];
  status.textContent = t(...heading);
  byId("status-detail").textContent = t(...detail);
}

function showStatus(key: keyof typeof statuses) {
  clearPreview();
  items = [];
  requests.replaceChildren();
  picker.hidden = true;
  statusKey = key;
  renderStatus();
  statusPanel.dataset.state = key;
  statusPanel.hidden = false;
  pendingNote.hidden = true;
}

function updateTimer() {
  if (!selected) return;
  const remaining = Math.max(0, Math.ceil((selected.expiresAt - Date.now()) / 1000));
  const expired = remaining === 0 && !busy;
  const clock = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
  timer.textContent = busy ? t("处理中…", "Working…") : expired ? t("已过期", "Expired") : t(clock + " 后过期", "Expires in " + clock);
  timer.toggleAttribute("data-expired", expired);
  byId("expiry").hidden = !expired;
  pendingNote.hidden = expired || busy;
  reject.disabled = busy || expired;
  confirmSend.disabled = busy || expired || selected.kind !== "send" || !selected.compose;
  confirmDelete.disabled = busy || expired || !isDeletion(selected.kind) || !completeDeletionPreview(selected);
  const missingPreview = ["draft", "reply", "send"].includes(selected.kind) && !selected.compose;
  const checkbox = isDeletion(selected.kind) ? confirmDelete : selected.kind === "send" ? confirmSend : undefined;
  approve.disabled = busy || expired || missingPreview ||
    (!!checkbox && (checkbox.disabled || !acknowledged || !checkbox.checked));
}

function select(item: ReviewItem) {
  selected = item;
  acknowledged = confirmSend.checked = confirmDelete.checked = false;
  render(item);
}

function render(item: ReviewItem) {
  const { kind } = item;
  const irreversible = isDeletion(kind);
  const messages = irreversible ? item.messages.slice(0, previewLimit) : item.messages;
  const total = kind === "emptyTrash" ? (item.total ?? 0) : messages.length;
  const action = t(...descriptions[kind]);
  const quantity = total === 1 ? "1 message" : total + " messages";
  const count = total ? " · " + t(total + " 封", quantity) : "";
  byId("title").textContent = action + (item.compose ? "" : count);
  byId("delete-confirmation").hidden = deleteWarning.hidden = !irreversible;
  deleteWarning.textContent = "";
  if (irreversible) {
    deleteWarning.textContent = !completeDeletionPreview(item)
      ? t("无法核实要删除哪些邮件。请拒绝本次请求，让客户端重新发起。",
        "We couldn’t verify which messages to delete. Reject this request and ask the client to submit a new one.")
      : kind === "emptyTrash"
        ? t(`将永久删除申请时此垃圾箱中的全部 ${total} 封邮件，无法撤销。`,
          `This will permanently delete ${total === 1 ? "the only message" : "all " + quantity} in Trash at the time of the request. This cannot be undone.`)
        : t(`将永久删除以下 ${total} 封邮件，无法撤销。`,
          `This will permanently delete the ${total === 1 ? "message" : quantity} below. This cannot be undone.`);
  }
  byId("client").textContent = plain(item.clientId);
  byId("account").textContent = plain(item.accountName);
  byId("operation").textContent = plain(item.operationId);
  // Only the draft placeholders are UI text. Actual folder paths are never translated.
  const source = kind === "send" && item.folderName === "草稿" ? t("草稿", "Drafts") : item.folderName;
  const target = (kind === "draft" || kind === "reply") && item.destinationName === "草稿"
    ? t("草稿", "Drafts") : item.destinationName;
  for (const [id, name] of [["folder", source], ["destination", target]] as const) {
    byId(id).parentElement!.hidden = !name;
    byId(id).textContent = plain(name);
  }
  byId("details").hidden = !item.details;
  byId("details").textContent = plain(t(item.details ?? "", item.detailsEn ?? item.details ?? ""));
  renderCompose(item.compose);
  byId("send-confirmation").hidden = kind !== "send";
  byId("messages-heading").textContent = kind === "reply" ? t("原邮件", "Original message")
    : total > messages.length ? t("邮件预览", "Message preview") : t("涉及的邮件", "Messages affected");
  byId("messages-heading").hidden = byId("messages").hidden = !messages.length;
  byId("messages").replaceChildren(...messages.map((message) => {
    const li = document.createElement("li");
    const title = document.createElement("b");
    const subtitle = document.createElement("small");
    title.textContent = plain(message.subject) || t("（无主题）", "(No subject)");
    const date = new Date(message.date);
    const when = Number.isNaN(date.getTime()) ? t("日期未知", "Unknown date")
      : date.toLocaleString(t("zh-CN", "en-US"), { hour12: false });
    subtitle.textContent = `${plain(message.author) || t("发件人未知", "Unknown sender")} · ${when}`;
    li.append(title, subtitle);
    return li;
  }));
  let notice = t("操作将应用到上面列出的所有邮件。若只想处理其中一部分，请拒绝后让客户端重新发起。",
    "This action applies to every message listed. To change the selection, reject the request and ask the client to try again.");
  if (kind === "trash") notice = t("邮件将移到垃圾箱。邮箱可能会定期清空垃圾箱。", "These messages will move to Trash, which your mail provider may empty automatically.");
  if (kind === "move" || kind === "archive") notice = t("请核对目标文件夹。确认后，所列邮件将移到该文件夹。",
    "Check the destination folder. All listed messages will move there.");
  if (irreversible) notice = "";
  if (kind === "emptyTrash" && completeDeletionPreview(item)) {
    notice = total > previewLimit
      ? t(`这里只列出前 ${previewLimit} 封。确认后全部 ${total} 封都会被永久删除，包括未列出的邮件。`,
        `Only the first ${previewLimit} messages are shown. Approval permanently deletes all ${quantity}, including those not shown.`)
      : t(`已列出此垃圾箱中的全部 ${total} 封邮件。请逐一核对。`,
        total === 1 ? "Review the only message in Trash." : `All ${quantity} in Trash are listed. Review each one.`);
  }
  if (kind === "send") notice = t("点击「立即发送」后，扩展无法撤回这封邮件。",
    "After you choose Send now, this extension cannot recall the message.");
  if (kind === "draft" || kind === "reply") notice = t("本次操作只保存草稿。客户端如需发送，必须另发请求。",
    "This saves a draft only. The client must request sending separately.");
  if (["draft", "reply", "send"].includes(kind) && !item.compose) notice = t("无法预览邮件。请拒绝本次请求，让客户端重新发起。",
    "The message preview is missing. Reject this request and ask the client to submit a new one.");
  byId("notice").textContent = notice;
  byId("notice").hidden = !notice;
  approve.textContent = t(...approvalLabels[kind]) + (irreversible ? count : "");
  approve.toggleAttribute("data-caution", irreversible || kind === "trash" || kind === "send");
  statusPanel.hidden = true;
  review.hidden = false;
  updateTimer();
}

function renderPicker(value: string) {
  const label = t(`请选择操作（共 ${items.length} 项）`, `Select a request (${items.length} pending)`);
  const placeholder = new Option(label, "", true, true);
  placeholder.disabled = true;
  requests.replaceChildren();
  requests.add(placeholder);
  for (const item of items) {
    const text = [t(...descriptions[item.kind]), item.clientId, item.accountName, item.operationId].map(plain).join(" · ");
    requests.add(new Option(text, item.reviewId));
  }
  requests.value = value;
}

onLanguageChange(() => {
  // Repaint the same snapshot. Never ask for, select or approve another request.
  if (!statusPanel.hidden) renderStatus();
  if (items.length > 1) renderPicker(requests.value);
  if (selected) render(selected);
});

async function load() {
  if (busy || window.top !== window) return;
  busy = refresh.disabled = true;
  showStatus("loading");
  try {
    items = await messenger.runtime.sendMessage({ type: "review.list" });
    if (!items.length) return showStatus("empty");
    if (items.length === 1) return select(items[0]!);

    // A new tab can open while older operations are still pending. Never guess
    // which item the user intends to review, including after a manual refresh.
    renderPicker("");
    picker.hidden = false;
    statusPanel.hidden = true;
    pendingNote.hidden = false;
  } catch {
    showStatus("loadFailed");
  } finally {
    busy = refresh.disabled = false;
    updateTimer();
  }
}

async function decide(event: Event, decision: "approve" | "reject") {
  if (!event.isTrusted || !navigator.userActivation.isActive || document.hidden || window.top !== window) return;
  if (busy || !selected || selected.expiresAt <= Date.now()) return;
  if (items.length > 1 && requests.value !== selected.reviewId) return;
  if (decision === "approve") {
    updateTimer();
    if (approve.disabled) return;
  }
  const { reviewId } = selected;
  busy = requests.disabled = refresh.disabled = true;
  updateTimer();
  try {
    const response = await messenger.runtime.sendMessage({ type: "review.decide", reviewId, decision });
    if (!response?.submitted) throw new Error("Unavailable");
    // Never replace a just-approved batch with another one under the same pointer.
    showStatus(decision === "reject" ? "rejected" : "approved");
  } catch {
    showStatus("unknown");
  } finally {
    busy = requests.disabled = refresh.disabled = false;
  }
}

requests.addEventListener("change", (event) => {
  if (busy || items.length < 2) return;
  const item = items.find(({ reviewId }) => reviewId === requests.value);
  if (!event.isTrusted || !item) return clearPreview();
  select(item);
});
refresh.addEventListener("click", () => void load());
// A script's click() can trigger a browser-generated change event on a checkbox.
for (const checkbox of [confirmSend, confirmDelete]) {
  checkbox.addEventListener("click", event => {
    if (!event.isTrusted) event.preventDefault();
  });
  checkbox.addEventListener("change", event => {
    acknowledged = event.isTrusted && !checkbox.disabled && checkbox.checked;
    checkbox.checked = acknowledged;
    updateTimer();
  });
}
approve.addEventListener("click", (event) => void decide(event, "approve"));
reject.addEventListener("click", (event) => void decide(event, "reject"));
setInterval(updateTimer, 1000);
void load();
