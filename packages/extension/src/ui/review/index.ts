import type { ReviewItem } from "../../review";

const descriptions: Record<ReviewItem["kind"], string> = {
  trash: "移入垃圾箱",
  move: "移动邮件",
  archive: "归档邮件",
  mark: "更改已读状态",
  tags: "更改标签",
  draft: "创建草稿",
  reply: "创建回复草稿",
  send: "发送邮件",
  delete: "永久删除邮件",
  emptyTrash: "清空垃圾箱",
};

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
  return text.replace(/[\u202a-\u202e\u2066-\u2069]/g, "〔方向控制符〕");
}

function renderCompose(compose?: ReviewItem["compose"]) {
  byId("compose").hidden = !compose;
  byId("from").textContent = plain(compose?.from ?? "");
  byId("to").textContent = plain(compose?.to.join("\n") ?? "") || "无";
  byId("cc").textContent = plain(compose?.cc.join("\n") ?? "") || "无";
  byId("bcc").textContent = plain(compose?.bcc?.join("\n") ?? "") || "无";
  byId("subject").textContent = plain(compose?.subject ?? "") || "（无主题）";
  byId("body").textContent = plain(compose?.body ?? "") || "（空正文）";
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

function showStatus(message: string, failed = false) {
  clearPreview();
  items = [];
  requests.replaceChildren();
  picker.hidden = true;
  status.textContent = message;
  status.toggleAttribute("data-error", failed);
  status.hidden = false;
}

function updateTimer() {
  if (!selected) return;
  const remaining = Math.max(0, Math.ceil((selected.expiresAt - Date.now()) / 1000));
  const expired = remaining === 0;
  timer.textContent = expired ? "已过期" : `剩余 ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
  timer.toggleAttribute("data-expired", expired);
  reject.disabled = busy || expired;
  confirmSend.disabled = busy || expired;
  confirmDelete.disabled = busy || expired || !isDeletion(selected.kind) || !completeDeletionPreview(selected);
  const missingPreview = ["draft", "reply", "send"].includes(selected.kind) && !selected.compose;
  const needsAcknowledgement = isDeletion(selected.kind) &&
    (confirmDelete.disabled || !deletionAcknowledged || !confirmDelete.checked);
  approve.disabled = busy || expired || missingPreview || needsAcknowledgement || (selected.kind === "send" && !confirmSend.checked);
}

function render(item: ReviewItem) {
  selected = item;
  const { kind } = item;
  const irreversible = isDeletion(kind);
  const messages = irreversible ? item.messages.slice(0, previewLimit) : item.messages;
  const total = kind === "emptyTrash" ? (item.total ?? 0) : messages.length;
  const action = descriptions[kind];
  const count = total ? ` · ${total} 封` : "";
  byId("title").textContent = action + count;
  deletionAcknowledged = confirmDelete.checked = false;
  byId("delete-confirmation").hidden = deleteWarning.hidden = !irreversible;
  deleteWarning.textContent = "";
  if (irreversible) {
    deleteWarning.textContent = !completeDeletionPreview(item)
      ? "无法核实永久删除范围，已禁止确认。请拒绝后重新申请。"
      : kind === "emptyTrash"
        ? `将永久删除申请时此垃圾箱中的全部 ${total} 封邮件，无法撤销。`
        : `将永久删除以下 ${total} 封邮件，无法撤销。`;
  }
  byId("client").textContent = plain(item.clientId);
  byId("account").textContent = plain(item.accountName);
  byId("operation").textContent = plain(item.operationId);
  for (const [id, name] of [["folder", item.folderName], ["destination", item.destinationName]] as const) {
    byId(id).parentElement!.hidden = !name;
    byId(id).textContent = plain(name);
  }
  byId("details").hidden = !item.details;
  byId("details").textContent = plain(item.details ?? "");
  renderCompose(item.compose);
  confirmSend.checked = false;
  byId("send-confirmation").hidden = kind !== "send";
  byId("messages").replaceChildren(...messages.map((message) => {
    const li = document.createElement("li");
    const title = document.createElement("b");
    const subtitle = document.createElement("small");
    title.textContent = plain(message.subject) || "（无主题）";
    const date = new Date(message.date);
    const when = Number.isNaN(date.getTime()) ? "日期未知" : date.toLocaleString("zh-CN", { hour12: false });
    subtitle.textContent = `${plain(message.author) || "发件人未知"} · ${when}`;
    li.append(title, subtitle);
    return li;
  }));
  let notice = "请核对全部内容。如需更改范围，请拒绝本次请求并重新申请。";
  if (kind === "emptyTrash" && completeDeletionPreview(item)) {
    notice = total > previewLimit
      ? `这里只列出前 ${previewLimit} 封。确认后全部 ${total} 封都会被永久删除，包括未列出的邮件。`
      : `已列出此垃圾箱中的全部 ${total} 封邮件。请逐一核对。`;
  }
  if (kind === "send") notice = "确认后将立即发送邮件，扩展无法撤回。";
  if (kind === "draft" || kind === "reply") notice = "确认后将保存草稿，发送邮件需要单独确认。";
  if (["draft", "reply", "send"].includes(kind) && !item.compose) notice = "邮件预览缺失，无法批准。请拒绝并重新申请。";
  byId("notice").textContent = notice;
  approve.textContent = kind === "send" ? "确认立即发送" : "确认" + action + (irreversible ? count : "");
  approve.toggleAttribute("data-caution", irreversible || kind === "trash" || kind === "send");
  status.hidden = true;
  review.hidden = false;
  updateTimer();
}

async function load() {
  if (busy || window.top !== window) return;
  busy = refresh.disabled = true;
  showStatus("正在读取待确认操作…");
  try {
    items = await messenger.runtime.sendMessage({ type: "review.list" });
    if (!items.length) return showStatus("暂无待确认的操作。");
    if (items.length === 1) return render(items[0]!);

    // A new tab can open while older operations are still pending. Never guess
    // which item the user intends to review, including after a manual refresh.
    const placeholder = new Option(`请选择操作（共 ${items.length} 项）`, "", true, true);
    placeholder.disabled = true;
    requests.add(placeholder);
    for (const item of items) {
      const label = [descriptions[item.kind], item.clientId, item.accountName, item.operationId].map(plain).join(" · ");
      requests.add(new Option(label, item.reviewId));
    }
    requests.value = "";
    picker.hidden = false;
    status.hidden = true;
  } catch {
    showStatus("无法载入操作清单。请检查扩展连接，再刷新列表。", true);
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
    showStatus(decision === "reject" ? "已拒绝本次操作。" : "已提交确认。可在 MCP 客户端查询每一项的执行结果。");
  } catch {
    showStatus("未能核实结果。请先查询操作状态，避免重复提交。", true);
  } finally {
    busy = requests.disabled = refresh.disabled = false;
  }
}

requests.addEventListener("change", (event) => {
  if (busy || items.length < 2) return;
  const item = items.find(({ reviewId }) => reviewId === requests.value);
  if (!event.isTrusted || !item) return clearPreview();
  render(item);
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
