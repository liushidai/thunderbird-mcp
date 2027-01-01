import { DRAFT_PERMISSIONS, type OptionalPermission } from "./settings";

export const deletionKinds = ["trash", "delete", "emptyTrash"] as const;
export const confirmationKinds = ["move", "archive", "mark", "tags", "draft", "reply", "send", ...deletionKinds] as const;
export type ConfirmationKind = typeof confirmationKinds[number];
export type ConfirmationPolicy = Record<ConfirmationKind, boolean>;
export type ConfirmationAction =
  | { type: "confirmation"; kind: ConfirmationKind; required: boolean }
  | { type: "confirmation.reset" };

export const confirmationGrants = {
  move: ["messagesMove"], archive: ["messagesMove"], trash: ["messagesMove"],
  mark: ["messagesUpdate"], tags: ["messagesUpdate"],
  draft: DRAFT_PERMISSIONS, reply: DRAFT_PERMISSIONS, send: [...DRAFT_PERMISSIONS, "compose.send"],
  delete: ["messagesDelete"], emptyTrash: ["messagesDelete"],
} as const satisfies Record<ConfirmationKind, readonly OptionalPermission[]>;

export function hasConfirmationGrants(kind: ConfirmationKind, grants: ReadonlySet<string>) {
  return confirmationGrants[kind].every(permission => grants.has(permission));
}

// Keep the original storage key. Older versions only knew about Trash and
// permanent deletions, so their settings can never opt other actions out.
const STORE = "deletionConfirmations";
export function defaultConfirmations(): ConfirmationPolicy {
  return Object.fromEntries(confirmationKinds.map(kind => [kind, true])) as ConfirmationPolicy;
}

function readPolicy(value: unknown): ConfirmationPolicy | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const count = Object.keys(value).length;
  const kinds = count === deletionKinds.length ? deletionKinds : confirmationKinds;
  if (count !== kinds.length) return;
  const policy = defaultConfirmations();
  for (const kind of kinds) {
    const required = (value as Partial<ConfirmationPolicy>)[kind];
    if (!Object.hasOwn(value, kind) || typeof required !== "boolean") return;
    policy[kind] = required;
  }
  return policy;
}

// Only the background's settings handler may change this local policy. A
// permission removal must take effect even while a storage write is in flight.
export class ConfirmationSettings {
  private policy = defaultConfirmations();
  private generations = new Map<ConfirmationKind, number>();
  private revision = 0;
  private writes = Promise.resolve();

  constructor(
    private readonly storage = () => messenger.storage.local,
    private readonly grants = async () => (await messenger.permissions.getAll()).permissions,
  ) {}

  current(): ConfirmationPolicy { return { ...this.policy }; }

  // A restored safeguard also cancels automatic jobs still checking mail.
  // Disabling it again later must never revive an earlier authorization.
  permit(kind: ConfirmationKind): (() => boolean) | undefined {
    if (this.policy[kind] !== false) return;
    const generation = this.generations.get(kind);
    return () => generation === this.generations.get(kind) && this.policy[kind] === false;
  }

  private serialize(fn: () => Promise<void>) {
    const result = this.writes.then(fn);
    this.writes = result.catch(() => {});
    return result;
  }

  private save(next: ConfirmationPolicy) {
    return confirmationKinds.every(kind => next[kind])
      ? this.storage().remove(STORE)
      : this.storage().set({ [STORE]: next });
  }

  async load() {
    const revision = this.invalidate(confirmationKinds);
    await this.serialize(async () => {
      const raw = (await this.storage().get(STORE))[STORE];
      if (raw === undefined || revision !== this.revision) return;
      const saved = readPolicy(raw);
      if (!saved) return this.storage().remove(STORE);
      const grants = new Set(await this.grants());
      if (revision !== this.revision) return;
      const next = defaultConfirmations();
      for (const kind of confirmationKinds) {
        if (hasConfirmationGrants(kind, grants)) next[kind] = saved[kind];
      }
      if (confirmationKinds.some(k => saved[k] !== next[k])) await this.save(next);
      if (revision === this.revision) this.policy = next;
    });
  }

  async set(kind: ConfirmationKind, required: boolean) {
    if (!confirmationKinds.includes(kind) || typeof required !== "boolean") throw new Error("无效的确认设置");
    if (required) return this.restore([kind]);
    const revision = this.revision;
    await this.serialize(async () => {
      if (!hasConfirmationGrants(kind, new Set(await this.grants())) || revision !== this.revision) {
        throw new Error("请先开启对应权限");
      }
      const next = { ...this.policy, [kind]: false };
      await this.save(next);
      if (revision === this.revision) this.policy = next;
    });
  }

  private invalidate(kinds: readonly ConfirmationKind[]) {
    const revision = ++this.revision;
    for (const kind of kinds) {
      this.policy[kind] = true;
      this.generations.set(kind, revision);
    }
    return revision;
  }

  private restore(kinds: readonly ConfirmationKind[]) {
    this.invalidate(kinds);
    return this.serialize(() => this.save(this.current()));
  }

  reset() { return this.restore(confirmationKinds); }

  async revoke(permissions: string[]) {
    const kinds = confirmationKinds.filter(k => confirmationGrants[k].some(p => permissions.includes(p)));
    if (kinds.length) await this.restore(kinds);
  }
}

export const confirmations = new ConfirmationSettings();
