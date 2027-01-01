import { nonce, type AdminCommand, type AdminResult } from "@thunder-mcp/protocol";
import { configWriter, serverConfigSchema, type Config } from "./config";

// Synchronous commands serialize revision checking, persistence and publication.
// No MCP method receives this object or the underlying credentials.
export class Access {
  private revision = crypto.randomUUID();
  private readonly save?: (config: Config) => void;

  constructor(private config: Config, file?: string) {
    if (file) this.save = configWriter(file, config);
  }

  get enabled() { return this.config.mcpEnabled ?? true; }

  get clients() {
    const { token, tokenEnabled, accountIds = null, allowChanges = true, clients = [] } = this.config;
    return [{ clientId: "default", token, tokenEnabled, accountIds, allowChanges }, ...clients];
  }

  // Per-token access is independent of the global MCP pause. Legacy tokens
  // have no flag and stay enabled until explicitly disabled.
  get enabledClients() { return this.clients.filter(client => client.tokenEnabled !== false); }

  private summary(includeTokenState = false) {
    return {
      ok: true as const, revision: this.revision, enabled: this.enabled,
      clients: this.clients.map(({ clientId, allowChanges, accountIds, tokenEnabled }) => ({
        clientId, allowChanges: allowChanges === true, accountCount: accountIds?.length ?? null,
        // Older v6 extensions strictly validate the original response shape.
        ...(includeTokenState ? { tokenEnabled: tokenEnabled ?? true } : {}),
      })),
    };
  }

  execute(command: AdminCommand): AdminResult {
    if (command.action === "list") return this.summary();
    if (command.action === "listTokens") return this.summary(true);
    if (command.revision !== this.revision) return { ok: false, code: "STALE" };
    const next = structuredClone(this.config);
    if (command.action === "enable") {
      next.mcpEnabled = command.enabled;
    } else {
      const { clientId } = command;
      const primary = clientId === "default";
      const entry = primary ? next : next.clients?.find(c => c.clientId === clientId);
      if ("accountIds" in command && command.accountIds &&
          new Set(command.accountIds).size !== command.accountIds.length) {
        return { ok: false, code: "INVALID" };
      }
      if (command.action === "create") {
        if (this.clients.some(c => c.clientId.toLowerCase() === clientId.toLowerCase())) {
          return { ok: false, code: "INVALID" };
        }
        const clients = next.clients ??= [];
        if (clients.length >= 32) return { ok: false, code: "TOO_LARGE" };
        clients.push({ clientId, token: nonce(), accountIds: command.accountIds, allowChanges: command.allowChanges });
      } else {
        if (!entry) return { ok: false, code: "NOT_FOUND" };
        switch (command.action) {
          case "token": return { ...this.summary(), token: entry.token };
          case "detail": return { ...this.summary(), detail: { clientId, accountIds: entry.accountIds ?? null } };
          case "rotate": entry.token = nonce(); break;
          case "setTokenEnabled":
            // Preserve the original config shape when no tokens are disabled.
            if (command.enabled) delete entry.tokenEnabled;
            else entry.tokenEnabled = false;
            break;
          case "update":
            entry.accountIds = command.accountIds;
            entry.allowChanges = command.allowChanges;
            break;
          case "remove":
            if (primary) return { ok: false, code: "INVALID" };
            next.clients = next.clients!.filter(c => c.clientId !== clientId);
            break;
        }
      }
    }
    const verified = serverConfigSchema.safeParse(next);
    if (!verified.success) return { ok: false, code: "INVALID" };
    const revision = crypto.randomUUID();
    try { this.save?.(verified.data); }
    catch { return { ok: false, code: "SAVE_FAILED" }; }
    this.config = verified.data;
    this.revision = revision;
    return this.summary(command.action === "setTokenEnabled");
  }
}
