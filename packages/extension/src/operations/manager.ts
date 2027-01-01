import {
  MAX_TRASH_MESSAGES, MailError, accountScopeSchema, clientIdSchema, nonce, receiptSchema,
  type ClientScope, type ItemResult, type MailRequest, type Receipt,
} from "@thunder-mcp/protocol";
import { notifyReview, type ReviewItem } from "../review";
import { confirmationKinds, confirmations, type ConfirmationSettings } from "../confirmation";
import { retentionOptions, type OperationLogAction, type OperationLogItem, type OperationLogPage, type Retention } from "../settings";
import { ActivityArchive, DAY, type Storage } from "./history";
import type { Plan } from "./plan";

type Change = Extract<MailRequest, { params: { operationId: string } }>;
interface Entry {
  key: string;
  digest: string;
  created: number;
  mode?: "manual" | "automatic" | "none";
  hidden?: true;
  receipt: Receipt;
}
interface Pending {
  entry: Entry;
  plan: Plan;
  item: ReviewItem;
  session: AbortSignal;
  cleanup(): void;
}
const REVIEW_MS = 5 * 60_000;
const STORE = "operationJournal";
const SUCCEEDED = new Set<ItemResult>(["moved", "updated", "drafted", "sent", "deleted"]);

function keyFor(scope: ClientScope, id: string) {
  return JSON.stringify([scope.clientId, scope.accountIds && [...scope.accountIds].sort(), id]);
}

// The journal key contains account IDs. Expose only the validated client name,
// and keep older receipts readable even if their key format is unfamiliar.
function historyItem({ key, created, mode, receipt }: Entry): OperationLogItem {
  const { operationId, kind, state, results } = receipt;
  let clientId: string | null = null;
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts) && parts.length === 3 && parts[2] === operationId &&
        accountScopeSchema.safeParse(parts[1]).success) {
      clientId = clientIdSchema.safeParse(parts[0]).data ?? null;
    }
  } catch { /* Never display the raw key. */ }
  const total = receipt.total ?? results.length;
  const succeeded = kind === "emptyTrash"
    ? (results[0] === "deleted" ? total : 0)
    : results.filter(result => SUCCEEDED.has(result)).length;
  return {
    created, clientId, operationId, kind, state, total, succeeded,
    mode: mode === "manual" || mode === "automatic" || mode === "none" ? mode : "unknown",
  };
}

async function fingerprint(req: Change) {
  const payload = new TextEncoder().encode(JSON.stringify([req.method, req.params]));
  const hash = await crypto.subtle.digest("SHA-256", payload);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

export class Operations {
  private readonly archive = new ActivityArchive();
  private entries = new Map<string, Entry>();
  private active = new Map<string, Pending>();
  private loaded = false;
  private writes = Promise.resolve();
  private execution = Promise.resolve();

  constructor(
    private readonly storage: () => Storage = () => messenger.storage.local,
    private readonly notify: () => Promise<void> = notifyReview,
    private readonly now: () => number = Date.now,
    private readonly policy: Pick<ConfirmationSettings, "permit"> = confirmations,
  ) {}

  // Only journal changes are serialized here. Status queries remain possible
  // while Thunderbird waits for a move event or for a compose operation.
  private access<T>(fn: (storageError?: boolean) => Promise<T>, action?: OperationLogAction): Promise<T> {
    const queued = this.writes.then(async () => {
      let recovered = false;
      if (!this.loaded) {
        await this.archive.load(this.storage());
        const saved = (await this.storage().get(STORE))[STORE];
        if (saved !== undefined && !Array.isArray(saved)) throw new MailError("MAIL_ERROR");
        for (const raw of (saved ?? []) as Entry[]) {
          if (typeof raw.key !== "string" || typeof raw.digest !== "string" || !Number.isFinite(raw.created)) {
            throw new MailError("MAIL_ERROR");
          }
          const receipt = receiptSchema.parse(raw.receipt);
          // A previous background process cannot still own a pending approval.
          if (receipt.state === "pending" || receipt.state === "running") {
            receipt.state = receipt.state === "pending" ? "expired" : "unknown";
            recovered = true;
          }
          this.entries.set(raw.key, { ...raw, receipt });
        }
        this.loaded = true;
      }
      if (action?.type === "history.retention" && (
        !retentionOptions.includes(action.retention) || action.previous !== this.archive.retention
      )) throw new Error("Invalid or stale activity setting");
      try {
        await this.maintain(action?.type === "history.retention" ? action.retention : undefined, recovered);
      } catch (err) {
        // If storage is full, still let the user shorten or disable logging.
        if (action?.type !== "history.list") throw err;
        return fn(true);
      }
      return fn();
    });
    this.writes = queued.then(() => {}, () => {});
    return queued;
  }

  private async maintain(retention?: Retention, changed = false) {
    const now = this.now();
    for (const job of this.active.values()) {
      if (job.entry.receipt.state === "pending" && (job.session.aborted || job.item.expiresAt <= now)) {
        this.release(job, "expired");
        changed = true;
      }
    }
    const retired = [...this.entries.values()].filter(e => now - e.created >= DAY && e.receipt.state !== "running");
    if (!retired.length && retention === undefined && !this.archive.needsPruning(now)) {
      if (changed) await this.save();
      return;
    }

    // Rotate the journal and apply shorter retention in one storage write.
    const keep = new Map(this.entries);
    for (const entry of retired) keep.delete(entry.key);
    const changes: Record<string, unknown> = {};
    if (changed || retired.length || retention === 0) {
      const entries = structuredClone([...keep.values()]);
      if (retention === 0) for (const entry of entries) this.hide(entry);
      changes[STORE] = entries;
    }
    await this.archive.update(this.storage(), now, retired.filter(e => !e.hidden).map(historyItem), changes, retention);
    this.entries = keep;
    if (retention === 0) for (const entry of keep.values()) this.hide(entry);
  }

  private hide(entry: Entry) {
    // Re-enabling logging cannot bring back hidden operations. The receipt
    // itself still prevents repeated writes for the original 24-hour window.
    entry.hidden = true;
    delete entry.mode;
  }

  private async save() {
    await this.storage().set({ [STORE]: structuredClone([...this.entries.values()]) });
  }

  private release(job: Pending, state: Receipt["state"]) {
    job.cleanup();
    job.entry.receipt.state = state;
    this.active.delete(job.item.reviewId);
  }

  get(scope: ClientScope, operationId: string): Promise<Receipt> {
    return this.access(async () => {
      const entry = this.entries.get(keyFor(scope, operationId));
      if (!entry) throw new MailError("NOT_FOUND");
      return structuredClone(entry.receipt);
    });
  }

  async request(req: Change, prepare: () => Promise<Plan>, session: AbortSignal, signal: AbortSignal) {
    const { operationId } = req.params;
    // Only a local choice made before the request can skip the review. Never
    // infer it from a client parameter or apply it to an existing receipt.
    const kind = confirmationKinds.find(kind => req.method === kind + ".request");
    if (!kind) throw new MailError("INVALID_ARGUMENT");
    const permit = this.policy.permit(kind);
    const key = keyFor(req, operationId);
    const digest = await fingerprint(req);
    const duplicate = () => {
      const old = this.entries.get(key);
      if (!old) return;
      if (old.digest !== digest) throw new MailError("INVALID_ARGUMENT");
      return structuredClone(old.receipt);
    };
    const existing = await this.access(async () => duplicate());
    if (existing) return existing;
    const plan = await prepare();
    return this.access(async () => {
      const old = duplicate();
      if (old) return old;
      if (signal.aborted || session.aborted) throw new MailError("CANCELLED");
      if (this.active.size >= 8 || this.entries.size >= 1000) throw new MailError("BUSY");
      if (plan.preview.kind !== kind) throw new MailError("INVALID_ARGUMENT");
      const automatic = permit?.() ? permit : undefined;
      const emptyTrash = req.method === "emptyTrash.request";
      const locks = new Set(plan.locks);
      if (locks.size !== plan.locks.length || (emptyTrash
        ? plan.preview.kind !== "emptyTrash" || plan.preview.total !== locks.size || locks.size > MAX_TRASH_MESSAGES
        : !locks.size || locks.size > 20)) {
        throw new MailError("INVALID_ARGUMENT");
      }
      for (const other of this.active.values()) {
        if (other.plan.locks.some(lock => locks.has(lock))) throw new MailError("BUSY");
      }
      const created = this.now();
      // Lock every reviewed message, but journal only one native Trash deletion.
      const receipt: Receipt = {
        operationId, kind: plan.preview.kind, state: !locks.size ? "completed" : automatic ? "running" : "pending",
        ...(emptyTrash ? { total: locks.size } : {}),
        results: Array<ItemResult>(emptyTrash ? Math.min(locks.size, 1) : locks.size).fill("not_attempted"),
      };
      const entry: Entry = { key, created, digest, receipt };
      if (this.archive.retention === 0) entry.hidden = true;
      else entry.mode = !locks.size ? "none" : automatic ? "automatic" : "manual";
      this.entries.set(key, entry);
      try { await this.save(); } catch (error) { this.entries.delete(key); throw error; }
      // Journal even a no-op. A replay must never target later arrivals.
      if (!locks.size) return structuredClone(receipt);
      const reviewId = nonce();
      const item = { ...plan.preview, reviewId, operationId, clientId: req.clientId, expiresAt: created + REVIEW_MS };
      const job: Pending = { entry, plan, item, session, cleanup() {} };
      this.active.set(reviewId, job);
      if (session.aborted || signal.aborted) {
        this.release(job, "expired");
        await this.save();
      } else if (automatic) {
        // The running receipt and locks exist before execution starts. Clients
        // can query progress without holding the journal's write queue open.
        void this.enqueue(job, automatic);
      } else {
        const expire = () => { void this.access(async () => {}).catch(() => {}); };
        const timer = setTimeout(expire, REVIEW_MS + 1);
        session.addEventListener("abort", expire, { once: true });
        job.cleanup = () => {
          clearTimeout(timer);
          session.removeEventListener("abort", expire);
        };
        // A blocked tab can be reopened from the extension's settings.
        void this.notify().catch(() => {});
      }
      return structuredClone(receipt);
    });
  }

  listPending() {
    return this.access(async () => [...this.active.values()]
      .filter(j => j.entry.receipt.state === "pending").map(j => structuredClone(j.item)));
  }

  prune() {
    return this.access(async () => {});
  }

  get historyRetention() {
    return this.loaded ? this.archive.retention : undefined;
  }

  history(action: OperationLogAction): Promise<OperationLogPage> {
    return this.access<OperationLogPage>(async storageError => {
      if (storageError) return { retention: this.archive.retention, total: 0, items: [], storageError: true };
      const recent = [...this.entries.values()].filter(e => !e.hidden).reverse()
        .sort((a, b) => b.created - a.created).map(historyItem);
      return this.archive.page(this.storage(), recent, action.type === "history.list" ? action : { type: "history.list" });
    }, action);
  }

  async decide(reviewId: string, decision: "approve" | "reject") {
    const job = await this.access(async () => {
      const job = this.active.get(reviewId);
      if (!job || job.entry.receipt.state !== "pending") throw new MailError("NOT_FOUND");
      if (decision !== "approve") {
        this.release(job, "rejected");
        await this.save();
        return;
      }
      job.entry.receipt.state = "running";
      job.cleanup();
      try { await this.save(); } catch (error) { this.release(job, "failed"); throw error; }
      return job;
    });
    if (job) await this.enqueue(job);
  }

  private enqueue(job: Pending, automatic?: () => boolean) {
    const work = this.execution.then(() => this.execute(job, automatic));
    this.execution = work.catch(() => {});
    return work;
  }

  private async execute(job: Pending, automatic?: () => boolean) {
    const { entry: { receipt }, plan, session } = job;
    let state: Receipt["state"] = "failed";
    const persist = () => this.access(() => this.save());
    const stopped = () => session.aborted || automatic?.() === false;
    try {
      if (stopped() || this.now() >= job.item.expiresAt) return;
      await plan.validate();
      for (let index = 0; index < receipt.results.length; index++) {
        if (stopped()) break;
        // Write-ahead record: after a crash, an in-flight write is never retried.
        receipt.results[index] = "unknown";
        await persist();
        if (stopped()) {
          receipt.results[index] = "not_attempted";
          break;
        }
        const result = await plan.run(index, stopped);
        receipt.results[index] = result;
        await persist();
        if (!SUCCEEDED.has(result)) break;
      }
    } finally {
      const successes = receipt.results.filter(v => SUCCEEDED.has(v)).length;
      if (receipt.results.includes("unknown")) state = "unknown";
      else if (successes === receipt.results.length) state = "completed";
      else if (successes || receipt.results.includes("copied_only")) state = "partial";
      this.release(job, state);
      await persist();
    }
  }
}

// The journal survives WebSocket reconnects. Only in-memory plans own mail references.
export const operations = new Operations();
