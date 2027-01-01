import {
  HISTORY_PAGE_SIZE, retentionOptions,
  type OperationLogAction, type OperationLogItem, type OperationLogPage, type Retention,
} from "../../settings";
import { onLanguageChange, t } from "../language";
import { operationLabels } from "../operation-labels";

type Labels = [string, string];
const states: Record<OperationLogItem["state"], Labels> = {
  pending: ["待确认", "Pending"], running: ["执行中", "Running"], completed: ["已完成", "Completed"],
  rejected: ["已拒绝", "Rejected"], expired: ["已过期", "Expired"], partial: ["部分完成", "Partial"],
  failed: ["失败", "Failed"], unknown: ["结果未知", "Unknown"],
};
const modes: Record<OperationLogItem["mode"], Labels> = {
  manual: ["人工确认", "Manual"], automatic: ["自动执行", "Automatic"],
  none: ["无需确认", "Not required"], unknown: ["未记录", "Not recorded"],
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function row(item: OperationLogItem, clock: Intl.DateTimeFormat) {
  const details = document.createElement("details");
  const summary = element("summary", "", "history-grid");
  const action = element("span", "", "history-action");
  const count = t(item.total + " 封", item.total === 1 ? "1 message" : item.total + " messages");
  action.append(element("b", t(...operationLabels[item.kind])), element("span", count, "note"));
  const state = element("span", t(...states[item.state]), "history-badge");
  state.dataset.state = item.state;
  summary.append(action, element("bdi", item.clientId ?? t("未记录", "Not recorded")),
    element("span", t(...modes[item.mode]), "history-mode"), state, element("time", clock.format(item.created)));

  const detail = element("div", "", "history-detail");
  detail.append(element("span", t("操作编号", "Operation ID")), element("code", item.operationId));
  if (item.state === "unknown") {
    detail.append(element("span", t("请先核实结果，避免重复执行。", "Check the outcome before trying again.")));
  } else if (item.state === "partial" || item.state === "running") {
    const progress = item.succeeded + " / " + item.total;
    detail.append(element("span", t("已完成 " + progress + " 封", progress + " completed")));
  }
  details.append(summary, detail);
  return details;
}

export function createHistory() {
  const byId = (id: string) => document.getElementById("history-" + id)!;
  const search = byId("search") as HTMLInputElement;
  const state = byId("state") as HTMLSelectElement;
  const reload = byId("refresh") as HTMLButtonElement;
  const prev = byId("prev") as HTMLButtonElement;
  const next = byId("next") as HTMLButtonElement;
  const options = Object.entries(states).map(([key, labels]) => {
    const option = element("option", t(...labels));
    option.value = key;
    state.append(option);
    return { option, labels };
  });
  const keep = byId("retention") as HTMLSelectElement;
  let result: OperationLogPage | undefined;
  let active = false;
  let failed = false;
  let saving = false;
  let revision = 0;
  let page = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function render() {
    const { retention, items = [], total = 0 } = result ?? {};
    const pages = Math.ceil(total / HISTORY_PAGE_SIZE);
    keep.value = String(retention ?? "");
    keep.disabled = !result || saving;
    search.disabled = state.disabled = saving;
    byId("retention-help").textContent = retention === undefined ? "" : !retention
      ? t("已停止记录。为防止重复执行，系统仍保留 24 小时的操作回执。",
        "Logging is off. Receipts are kept for 24 hours to prevent duplicate actions.")
      : retention === "forever"
        ? t("日志不会自动清除，会持续占用本机存储空间。", "Entries stay on this device until you shorten the retention period or turn off logging.")
        : t("超过保留时间的记录会自动清除。", "Older entries are removed automatically.");
    byId("filters").hidden = !retention;
    const message = byId("message");
    message.hidden = items.length > 0 || retention === 0;
    message.textContent = result?.storageError
      ? t("无法保存日志。请检查剩余空间，或缩短保留时间。", "Couldn’t save activity. Check free space or shorten retention.")
      : failed ? t("日志未能更新，请刷新后重试。", "Couldn’t update activity. Refresh and try again.")
      : reload.disabled ? t("正在读取…", "Loading…")
      : search.value || state.value ? t("没有符合条件的操作。", "No matching requests.")
      : t("还没有操作记录。", "No activity yet.");
    byId("results").hidden = items.length === 0;
    byId("count").textContent = total ? t(total + " 条", String(total)) : "";
    const clock = new Intl.DateTimeFormat(t("zh-CN", "en-GB"), {
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    byId("list").replaceChildren(...items.map(item => row(item, clock)));
    byId("pages").hidden = pages < 2;
    byId("page").textContent = (page + 1) + " / " + pages;
    prev.disabled = !page || reload.disabled;
    next.disabled = page + 1 >= pages || reload.disabled;
  }

  async function refresh(change?: Extract<OperationLogAction, { type: "history.retention" }>) {
    if (!active || saving) return;
    clearTimeout(timer);
    const current = ++revision;
    saving = !!change;
    reload.disabled = true;
    failed = false;
    render();
    try {
      const response = await messenger.runtime.sendMessage(change ?? {
        type: "history.list", page, search: search.value, state: state.value,
      });
      if (current !== revision) return;
      if (!response || !Array.isArray(response.items) || !retentionOptions.includes(response.retention)) throw new Error();
      result = response;
      if (!change && page && !result.items.length) {
        page = 0;
        return void refresh();
      }
    } catch {
      if (current === revision) {
        result = undefined;
        failed = true;
      }
    } finally {
      if (current === revision) {
        saving = reload.disabled = false;
        render();
      }
    }
  }

  keep.addEventListener("change", event => {
    const value = retentionOptions.find(option => String(option) === keep.value);
    const previous = result?.retention;
    keep.value = String(previous ?? "");
    if (!event.isTrusted || keep.disabled || document.hidden || window.top !== window || !active ||
        previous === undefined || value === undefined || value === previous) return;
    const warning = value === 0
      ? t("关闭日志会清除现有记录，重新开启也无法找回。为防止重复执行，系统仍会保留 24 小时的操作回执。确定关闭？",
        "Turn off logging and erase all log entries? This cannot be undone. Receipts remain for 24 hours to prevent duplicate actions.")
      : value !== "forever" && (previous === "forever" || value < previous)
        ? t("超过新保留时间的记录会立即清除，无法恢复。确定缩短保留时间？",
          "Shorten retention? Older entries will be permanently deleted now.")
        : "";
    if (warning && !window.confirm(warning)) return;
    search.value = state.value = "";
    page = 0;
    void refresh({ type: "history.retention", retention: value, previous });
  });

  function setActive(show: boolean) {
    if (active === show) return;
    active = show;
    if (active) return void refresh();
    clearTimeout(timer);
    revision++;
    result = undefined;
    page = 0;
    saving = reload.disabled = false;
    search.value = state.value = "";
    byId("list").replaceChildren();
    byId("count").textContent = "";
  }

  search.addEventListener("input", () => {
    page = 0;
    revision++;
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), 180);
  });
  state.addEventListener("change", () => { page = 0; void refresh(); });
  prev.addEventListener("click", () => { page--; void refresh(); });
  next.addEventListener("click", () => { page++; void refresh(); });
  reload.addEventListener("click", () => void refresh());
  onLanguageChange(() => {
    for (const { option, labels } of options) option.textContent = t(...labels);
    if (active) render();
  });
  // Another settings tab may have cleared the log. Never leave old rows
  // visible while reloading the new retention setting.
  function sync(retention?: Retention) {
    if (!active || saving || !result || retention === undefined || retention === result.retention) return;
    result = undefined;
    search.value = state.value = "";
    page = 0;
    void refresh();
  }
  return { setActive, refresh, sync };
}
