import type { AdminResult } from "@thunder-mcp/protocol";

type Summary = Extract<AdminResult, { ok: true }>["clients"][number];
type Label = readonly [zh: string, en: string];
const el = (id: string) => document.getElementById(id)!;

// Only the public client summaries belong in the list. A token is fetched
// separately on a trusted copy action and never becomes part of this view.
export function createTokenView(label: (node: HTMLElement, text: Label) => void, choose: (id: string) => void) {
  const choices = new Map<string, HTMLButtonElement>();
  function status(node: HTMLElement, enabled: boolean | undefined) {
    node.dataset.state = enabled === undefined ? "unknown" : enabled ? "enabled" : "disabled";
    label(node, enabled === undefined ? ["状态未知", "Unknown"] :
      enabled ? ["已启用", "Enabled"] : ["已禁用", "Disabled"]);
  }

  function list(clients: Summary[]) {
    choices.clear();
    el("token-count").textContent = String(clients.length);
    el("token-list").replaceChildren(...clients.map(({ clientId, tokenEnabled }) => {
      const item = document.createElement("button");
      item.type = "button";
      const name = document.createElement("bdi");
      name.textContent = clientId;
      const badge = document.createElement("span");
      badge.className = "token-state";
      status(badge, tokenEnabled);
      item.append(name, badge);
      item.addEventListener("click", () => choose(clientId));
      choices.set(clientId, item);
      return item;
    }));
  }

  function select({ clientId, tokenEnabled, allowChanges, accountCount: count }: Summary) {
    for (const [id, item] of choices) item.ariaPressed = String(id === clientId);
    el("token-name").textContent = clientId;
    const scope: Label = [
      (allowChanges ? "可申请修改" : "只读") + " · " + (count === null ? "全部账户" : count + " 个账户"),
      (allowChanges ? "Can request changes" : "Read-only") + " · " +
        (count === null ? "All accounts" : count === 1 ? "1 account" : count + " accounts"),
    ];
    label(el("client-summary"), scope);
    label(el("token-summary"), scope);
    status(el("token-state"), tokenEnabled);
    status(el("access-token-state"), tokenEnabled);
    const primary = clientId === "default";
    el("token-delete").hidden = el("remove-client").hidden = primary;
    el("default-protected").hidden = !primary;
    const toggle = el("toggle-token") as HTMLButtonElement;
    toggle.hidden = tokenEnabled === undefined;
    label(toggle, tokenEnabled ? ["禁用令牌", "Disable token"] : ["启用令牌", "Enable token"]);
    label(el("token-toggle-help"), tokenEnabled === undefined
      ? ["请更新本机服务和配对助手，再单独启用或禁用令牌。", "Update the local server and helper to enable or disable individual tokens."]
      : tokenEnabled
        ? ["禁用后，此客户端立即失去访问权限。可随时重新启用。", "Disable access for this client immediately. You can enable it again at any time."]
        : ["已暂停此客户端的访问。重新启用后可继续使用当前令牌。", "Access is disabled for this client. Enable it to use the current token again."]);
    label(el("token-tip"), tokenEnabled === false
      ? ["已禁用，请先启用此令牌再配置客户端。", "Enable this token before setting up the client."]
      : ["新增客户端、复制令牌或调整访问权限。", "Add clients, copy tokens or edit permissions."]);
    return tokenEnabled !== false;
  }

  return { list, select, focus: (id: string) => choices.get(id)?.focus() };
}
