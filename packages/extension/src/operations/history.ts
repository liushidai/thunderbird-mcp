import { clientIdSchema, receiptSchema } from "@thunder-mcp/protocol";
import {
  DEFAULT_RETENTION, HISTORY_PAGE_SIZE, retentionOptions,
  type OperationLogAction, type OperationLogItem, type OperationLogPage, type Retention,
} from "../settings";
import { operationLabels } from "../ui/operation-labels";

export interface Storage {
  get(key: string): Promise<Record<string, unknown>>;
  set(value: Record<string, unknown>): Promise<void>;
  remove?(key: string): Promise<void>;
}

export const DAY = 86_400_000;
const INDEX = "operationHistory";
const key = (day: number) => "operationHistory.day." + day;
interface Bucket { day: number; first: number; count: number }
interface Index { retention: Retention; days: Bucket[] }

function checkIndex(value: unknown): Index {
  if (value === undefined) return { retention: DEFAULT_RETENTION, days: [] };
  const index = value as Index;
  if (!index || !retentionOptions.includes(index.retention) || !Array.isArray(index.days) ||
      !index.days.every(b => Number.isSafeInteger(b.day) && Math.floor(b.first / DAY) === b.day &&
        Number.isSafeInteger(b.count) && b.count > 0)) throw new Error("Invalid activity index");
  return index;
}

// Keep the settings message a projection even after reading older storage.
function decode(item: OperationLogItem): OperationLogItem {
  const { created, clientId, operationId, kind, state, mode, total, succeeded } = item;
  if (!Number.isSafeInteger(created) || !Number.isSafeInteger(total) || total < 0 ||
      !Number.isSafeInteger(succeeded) || succeeded < 0 || succeeded > total ||
      !["manual", "automatic", "none", "unknown"].includes(mode)) throw new Error("Invalid activity");
  return {
    created, clientId: clientIdSchema.safeParse(clientId).data ?? null,
    operationId: receiptSchema.shape.operationId.parse(operationId),
    kind: receiptSchema.shape.kind.parse(kind), state: receiptSchema.shape.state.parse(state),
    mode, total, succeeded,
  };
}

// The last 24 hours come from the replay journal. Only older, final summaries
// are archived. Normal per-message writes never rewrite the full history.
export class ActivityArchive {
  private index: Index = { retention: DEFAULT_RETENTION, days: [] };

  get retention() { return this.index.retention; }

  async load(storage: Storage) {
    this.index = checkIndex((await storage.get(INDEX))[INDEX]);
  }

  private async read(storage: Storage, day: number): Promise<OperationLogItem[]> {
    const data = (await storage.get(key(day)))[key(day)];
    if (!Array.isArray(data)) throw new Error("Missing activity bucket");
    return data.map(decode);
  }

  // Commit the new index, daily summaries and journal rollover together.
  // A failed write leaves the in-memory index and replay protection intact.
  async update(storage: Storage, now: number, retired: OperationLogItem[], changes: Record<string, unknown>,
    retention = this.retention) {
    // A change to a longer period cannot resurrect already-expired data,
    // even when the extension was closed at the time of expiry.
    const limit = (value: Retention) => value === "forever" ? Infinity : value * DAY;
    const cutoff = now - Math.min(limit(this.retention), limit(retention));
    const additions = new Map<number, OperationLogItem[]>();
    for (const item of retired) {
      if (!retention || item.created <= cutoff) continue;
      const day = Math.floor(item.created / DAY);
      if (!additions.has(day)) additions.set(day, []);
      additions.get(day)!.push(item);
    }
    const days = new Map(this.index.days.map(b => [b.day, b]));
    const touched = new Set(additions.keys());
    for (const b of days.values()) if (!retention || b.first <= cutoff) touched.add(b.day);
    const removed: string[] = [];
    for (const day of touched) {
      const rows = days.has(day) && retention && (day + 1) * DAY > cutoff
        ? (await this.read(storage, day)).filter(item => item.created > cutoff) : [];
      rows.push(...(additions.get(day) ?? []));
      rows.sort((a, b) => a.created - b.created);
      changes[key(day)] = rows;
      if (rows.length) days.set(day, { day, first: rows[0]!.created, count: rows.length });
      else {
        days.delete(day);
        removed.push(key(day));
      }
    }
    const index = { retention, days: [...days.values()].sort((a, b) => b.day - a.day) };
    if (touched.size || retention !== this.retention) changes[INDEX] = index;
    if (Object.keys(changes).length) await storage.set(changes);
    this.index = index;
    // Empty keys contain no data even if cleanup fails.
    for (const name of removed) await storage.remove?.(name).catch(() => {});
  }

  needsPruning(now: number) {
    const last = this.index.days.at(-1);
    return !!last && this.retention !== "forever" && last.first <= now - this.retention * DAY;
  }

  async page(storage: Storage, recent: OperationLogItem[], action: Extract<OperationLogAction, { type: "history.list" }>)
    : Promise<OperationLogPage> {
    const { page = 0, search = "", state = "" } = action;
    if (!Number.isSafeInteger(page) || page < 0 || typeof search !== "string" || search.length > 128 ||
        (state !== "" && !receiptSchema.shape.state.safeParse(state).success)) throw new Error("Invalid activity filter");
    const result: OperationLogPage = { retention: this.retention, total: 0, items: [] };
    if (!this.retention) return result;
    const query = search.trim().toLowerCase();
    const start = page * HISTORY_PAGE_SIZE;
    const visit = (items: OperationLogItem[]) => {
      for (const item of items) {
        if (state && state !== item.state) continue;
        if (query && ![item.clientId, item.operationId, ...operationLabels[item.kind]]
          .some(v => v?.toLowerCase().includes(query))) continue;
        if (result.total++ >= start && result.items.length < HISTORY_PAGE_SIZE) result.items.push(item);
      }
    };
    visit(recent);
    for (const bucket of this.index.days) {
      // Skip entire days outside the requested page when no filters apply.
      if (!query && !state && (result.total + bucket.count <= start || result.items.length === HISTORY_PAGE_SIZE)) {
        result.total += bucket.count;
      } else visit((await this.read(storage, bucket.day)).reverse());
    }
    return result;
  }
}
