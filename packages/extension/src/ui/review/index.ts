import type { ReviewItem } from "../../review";
import { initLanguage, onLanguageChange, t } from "../language";

initLanguage();

type Translation = [string, string];
const descriptions: Record<ReviewItem["kind"], Translation> = {
  trash: ["移入垃圾箱", "Move to Trash"],
  move: ["移动邮件", "Move messages"],
  archive: ["归档邮件", "Archive messages"],
  mark: ["更改已读状态", "Change read status"],
  tags: ["更改标签", "Change tags"],
  draft: ["创建草稿", "Create draft"],
  reply: ["创建回复草稿", "Draft reply"],
  send: ["发送邮件", "Send message"],
  delete: ["永久删除邮件", "Delete permanently"],
  emptyTrash: ["清空垃圾箱", "Empty Trash"],
};

const statuses = {
  loading: ["正在读取待确认操作…", "Loading pending requests…"],
  empty: ["暂无待确认的操作。", "No requests are waiting for approval."],
  loadFailed: ["无法载入操作清单。请检查扩展连接，再刷新列表。", "Couldn’t load requests. Check the extension connection and refresh the list."],
  rejected: ["已拒绝本次操作。", "Request rejected."],
  approved: ["已提交确认。可在 MCP 客户端查询每一项的执行结果。", "Approval submitted. Check the result for each item in your MCP client."],
  unknown: ["未能核实结果。请先查询操作状态，避免重复提交。", "Couldn’t verify the result. Check the operation status before trying again."],
} satisfies Record<string, Translation>;

const byId = (id: string) => document.getElementById(id)!;
const review = byId("review");
const status = byId("status");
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
let deletionAcknowledged = false;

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
  byId("details").textContent = "";
  renderCompose();
  confirmSend.checked = false;
  deletionAcknowledged = confirmDelete.checked = false;
  review.hidden = true;
}

function showStatus(key: keyof typeof statuses, failed = false) {
  clearPreview();
  items = [];
  requests.replaceChildren();
  picker.hidden = true;
  statusKey = key;
  status.textContent = t(...statuses[key]);
  status.toggleAttribute("data-error", failed);
  status.hidden = false;
}

function updateTimer() {
  if (!selected) return;
  const remaining = Math.max(0, Math.ceil((selected.expiresAt - Date.now()) / 1000));
  const expired = remaining === 0;
  const clock = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
  timer.textContent = expired ? t("已过期", "Expired") : t("剩余 " + clock, clock + " left");
  timer.toggleAttribute("data-expired", expired);
  reject.disabled = busy || expired;
  confirmSend.disabled = busy || expired;
  confirmDelete.disabled = busy || expired || !isDeletion(selected.kind) || !completeDeletionPreview(selected);
  const missingPreview = ["draft", "reply", "send"].includes(selected.kind) && !selected.compose;
  const needsAcknowledgement = isDeletion(selected.kind) &&
    (confirmDelete.disabled || !deletionAcknowledged || !confirmDelete.checked);
  approve.disabled = busy || expired || missingPreview || needsAcknowledgement || (selected.kind === "send" && !confirmSend.checked);
}

function select(item: ReviewItem) {
  selected = item;
  confirmSend.checked = false;
  deletionAcknowledged = confirmDelete.checked = false;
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
  byId("title").textContent = action + count;
  byId("delete-confirmation").hidden = deleteWarning.hidden = !irreversible;
  deleteWarning.textContent = "";
  if (irreversible) {
    deleteWarning.textContent = !completeDeletionPreview(item)
      ? t("无法核实永久删除范围，已禁止确认。请拒绝后重新申请。",
        "Approval is disabled because the deletion scope could not be verified. Reject this request and submit a new one.")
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
  let notice = t("请核对全部内容。如需更改范围，请拒绝本次请求并重新申请。",
    "Review all details. To change the scope, reject this request and submit a new one.");
  if (kind === "emptyTrash" && completeDeletionPreview(item)) {
    notice = total > previewLimit
      ? t(`这里只列出前 ${previewLimit} 封。确认后全部 ${total} 封都会被永久删除，包括未列出的邮件。`,
        `Only the first ${previewLimit} messages are shown. Approval permanently deletes all ${quantity}, including those not shown.`)
      : t(`已列出此垃圾箱中的全部 ${total} 封邮件。请逐一核对。`,
        total === 1 ? "Review the only message in Trash." : `All ${quantity} in Trash are listed. Review each one.`);
  }
  if (kind === "send") notice = t("确认后将立即发送邮件，扩展无法撤回。",
    "Approval sends the message immediately. The extension cannot recall it.");
  if (kind === "draft" || kind === "reply") notice = t("确认后将保存草稿，发送邮件需要单独确认。",
    "Approval saves the draft. Sending requires separate approval.");
  if (["draft", "reply", "send"].includes(kind) && !item.compose) notice = t("邮件预览缺失，无法批准。请拒绝并重新申请。",
    "Approval requires a message preview. Reject this request and submit a new one.");
  byId("notice").textContent = notice;
  approve.textContent = kind === "send" ? t("确认立即发送", "Send now") : t("确认", "") + action + (irreversible ? count : "");
  approve.toggleAttribute("data-caution", irreversible || kind === "trash" || kind === "send");
  status.hidden = true;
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
  if (!status.hidden) status.textContent = t(...statuses[statusKey]);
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
    status.hidden = true;
  } catch {
    showStatus("loadFailed", true);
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
    showStatus("unknown", true);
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
confirmSend.addEventListener("change", updateTimer);
// A script's click() can trigger a browser-generated change event on a checkbox.
confirmDelete.addEventListener("click", (event) => {
  if (!event.isTrusted) event.preventDefault();
});
confirmDelete.addEventListener("change", (event) => {
  deletionAcknowledged = event.isTrusted && !confirmDelete.disabled && confirmDelete.checked;
  confirmDelete.checked = deletionAcknowledged;
  updateTimer();
});
approve.addEventListener("click", (event) => void decide(event, "approve"));
reject.addEventListener("click", (event) => void decide(event, "reject"));
setInterval(updateTimer, 1000);
void load();
