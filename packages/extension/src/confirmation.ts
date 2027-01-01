export const confirmationKinds = ["trash", "delete", "emptyTrash"] as const;
export type ConfirmationKind = typeof confirmationKinds[number];
export type ConfirmationPolicy = Record<ConfirmationKind, boolean>;
export type ConfirmationAction = { type: "confirmation"; kind: ConfirmationKind; required: boolean };

export const confirmationGrants = {
  trash: "messagesMove", delete: "messagesDelete", emptyTrash: "messagesDelete",
} as const;

const STORE = "deletionConfirmations";
const defaults = (): ConfirmationPolicy => ({ trash: true, delete: true, emptyTrash: true });

function valid(value: unknown): value is ConfirmationPolicy {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    confirmationKinds.every(kind => typeof (value as Partial<ConfirmationPolicy>)[kind] === "boolean");
}

// Only the background's settings handler may change this local policy. A
// permission removal must take effect even while a storage write is in flight.
export class ConfirmationSettings {
  private policy = defaults();
  private generations = { trash: 0, delete: 0, emptyTrash: 0 };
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
    const generation = this.generations[kind];
    return () => generation === this.generations[kind] && this.policy[kind] === false;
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
    const revision = ++this.revision;
    this.policy = defaults();
    await this.serialize(async () => {
      const saved = (await this.storage().get(STORE))[STORE];
      if (saved === undefined || revision !== this.revision) return;
      if (!valid(saved)) return this.storage().remove(STORE);
      const grants = await this.grants();
      if (revision !== this.revision) return;
      const next = defaults();
      for (const kind of confirmationKinds) {
        if (grants.includes(confirmationGrants[kind])) next[kind] = saved[kind];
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
      if (!(await this.grants()).includes(confirmationGrants[kind]) || revision !== this.revision) {
        throw new Error("请先开启对应权限");
      }
      const next = { ...this.policy, [kind]: false };
      await this.save(next);
      if (revision === this.revision) this.policy = next;
    });
  }

  private restore(kinds: readonly ConfirmationKind[]) {
    this.revision++;
    for (const kind of kinds) {
      this.policy[kind] = true;
      this.generations[kind]++;
    }
    return this.serialize(() => this.save(this.current()));
  }

  reset() { return this.restore(confirmationKinds); }

  async revoke(permissions: string[]) {
    const kinds = confirmationKinds.filter(k => permissions.includes(confirmationGrants[k]));
    if (kinds.length) await this.restore(kinds);
  }
}

export const confirmations = new ConfirmationSettings();
