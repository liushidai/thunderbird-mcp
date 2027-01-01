import { MailError, nonce, type ClientScope } from "@thunder-mcp/protocol";
import type { Header, MailAPI } from "./api";
import { allows } from "./accounts";
import { physical, snapshot } from "./messages";

const TTL = 5 * 60_000;

function owner(scope: ClientScope) {
  return JSON.stringify([scope.clientId, scope.accountIds && [...scope.accountIds].sort()]);
}

/** One cache per connection. A new connection has no way to resolve old keys. */
export class Handles<T> {
  private records = new Map<string, { owner: string; expires: number; value: T }>();

  constructor(private capacity: number, private release?: (value: T) => void) {}

  add(scope: ClientScope, value: T) {
    if (this.records.size >= this.capacity) this.remove(this.records.keys().next().value!);
    const key = nonce();
    this.records.set(key, { owner: owner(scope), expires: Date.now() + TTL, value });
    return key;
  }

  get(scope: ClientScope, key: string) {
    const record = this.records.get(key);
    if (!record || record.owner !== owner(scope)) return;
    if (record.expires <= Date.now()) {
      this.remove(key);
      return;
    }
    return record.value;
  }

  remove(key: string, release = true) {
    const record = this.records.get(key);
    this.records.delete(key);
    if (record && release) this.release?.(record.value);
  }

  clean(all = false) {
    const now = Date.now();
    for (const [key, record] of this.records) {
      if (!all && record.expires > now) break;
      this.remove(key);
    }
  }
}

export interface Reference {
  accountId: string;
  folderId: string;
  id: number;
  snapshot: string;
}

export async function resolveRef(
  api: MailAPI, refs: Handles<Reference>, scope: ClientScope, ref: string,
) {
  const saved = refs.get(scope, ref);
  if (!saved) throw new MailError("STALE_REF");
  const { accountId, folderId, id } = saved;
  if (!allows(scope, accountId)) throw new MailError("FORBIDDEN");
  const header: Header | undefined = await api.messages.get(id).catch(() => undefined);
  if (!header || header.external || !physical(header.folder, accountId) ||
      header.folder.id !== folderId || snapshot(header) !== saved.snapshot) {
    refs.remove(ref);
    throw new MailError("STALE_REF");
  }
  return { header, accountId, folderId };
}
