import { expect, test } from "bun:test";
import { nonce, type MailRequest, type Receipt } from "@thunder-mcp/protocol";
import { ConfirmationSettings, confirmationKinds, type ConfirmationKind } from "../src/confirmation";
import { Operations } from "../src/operations/manager";
import type { Plan } from "../src/operations/plan";

const defaults = { trash: true, delete: true, emptyTrash: true };

function fixture() {
  const data: Record<string, unknown> = {};
  const grants = new Set(["messagesMove", "messagesDelete"]);
  const storage = {
    async get() { return structuredClone(data); },
    async set(values: Record<string, unknown>) { Object.assign(data, structuredClone(values)); },
    async remove(key: string) { delete data[key]; },
  };
  const settings = () => new ConfirmationSettings(() => storage, async () => [...grants]);
  const local = settings();
  let notices = 0;
  const manager = () => new Operations(() => storage, async () => { notices++; }, Date.now, local);
  return { data, grants, storage, settings, local, manager, ops: manager(), notices: () => notices };
}

test("deletion policies default to review, persist independently, and follow only the relevant grants", async () => {
  const { data, local, grants, settings } = fixture();
  await local.load();
  expect(local.current()).toEqual(defaults);
  await local.set("trash", false);
  await local.set("emptyTrash", false);
  const restored = settings();
  await restored.load();
  expect(restored.current()).toEqual({ trash: false, delete: true, emptyTrash: false });
  await restored.set("delete", false);
  await restored.revoke(["messagesUpdate", "compose.send"]);
  expect(restored.current()).toEqual({ trash: false, delete: false, emptyTrash: false });
  await restored.revoke(["messagesDelete"]);
  expect(restored.current()).toEqual({ ...defaults, trash: false });
  grants.delete("messagesMove");
  const afterRemoval = settings();
  await afterRemoval.load();
  expect(afterRemoval.current()).toEqual(defaults);
  await expect(afterRemoval.set("trash", false)).rejects.toThrow();
  await expect(afterRemoval.set("send" as ConfirmationKind, false)).rejects.toThrow();
  await expect(afterRemoval.set("delete", 0 as unknown as boolean)).rejects.toThrow();
  await afterRemoval.set("delete", false);
  await afterRemoval.reset();
  expect(afterRemoval.current()).toEqual(defaults);
  expect(data).toEqual({});
  data.deletionConfirmations = { ...defaults, emptyTrash: false, delete: "false" };
  await afterRemoval.load();
  expect(afterRemoval.current()).toEqual(defaults);
});

test("a failed or racing opt-out cannot silently disable confirmation", async () => {
  const { storage, local, data } = fixture();
  const original = storage.set;
  storage.set = async () => { throw new Error("quota"); };
  await expect(local.set("trash", false)).rejects.toThrow("quota");
  expect(local.current()).toEqual(defaults);
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  storage.set = async values => { started.resolve(); await gate.promise; await original(values); };
  const update = local.set("delete", false);
  await started.promise;
  const revoke = local.revoke(["messagesDelete"]);
  expect(local.current()).toEqual(defaults);
  gate.resolve();
  await Promise.all([update, revoke]);
  expect(local.current()).toEqual(defaults);
  expect(data).toEqual({});
});

type Kind = ConfirmationKind | "move" | "send";
function operation(ops: Operations, kind: Kind) {
  const operationId = crypto.randomUUID();
  const request = {
    type: "request", requestId: crypto.randomUUID(), clientId: "client", accountIds: ["a"], method: kind + ".request",
    params: kind === "emptyTrash" ? { operationId, accountId: "a" }
      : kind === "send" ? { operationId, draftOperationId: crypto.randomUUID() }
      : { operationId, refs: [nonce()], ...(kind === "move" ? { folderId: "dest" } : {}) },
  } as Extract<MailRequest, { params: { operationId: string } }>;
  const controller = new AbortController();
  let writes = 0;
  let checks = 0;
  const plan: Plan = {
    preview: { kind, accountName: "Account", folderName: "Inbox", destinationName: "", messages: [],
      ...(kind === "emptyTrash" ? { total: 2 } : {}) },
    locks: kind === "emptyTrash" ? ["first", "second"] : ["first"],
    async validate() { checks++; },
    async run() { writes++; return kind === "trash" ? "moved" : "deleted"; },
  };
  const submit = () => ops.request(request, async () => plan, controller.signal, new AbortController().signal);
  const status = () => ops.get(request, operationId);
  const finish = async (): Promise<Receipt> => {
    for (let i = 0; i < 50; i++) {
      const result = await status();
      if (result.state !== "running") return result;
      await Bun.sleep(1);
    }
    throw new Error("operation still running");
  };
  return { request, plan, submit, status, finish, controller, counts: () => ({ checks, writes }) };
}

test("each local opt-out applies only to new requests of that kind, with the same journal and validation", async () => {
  for (const kind of confirmationKinds) {
    const f = fixture();
    const first = operation(f.ops, kind);
    expect((await first.submit()).state).toBe("pending");
    await f.local.set(kind, false);
    expect((await first.submit()).state).toBe("pending");
    expect(f.notices()).toBe(1);
    expect(first.counts().writes).toBe(0);
    await f.ops.decide((await f.ops.listPending())[0]!.reviewId, "reject");

    const next = operation(f.ops, kind);
    expect((await next.submit()).state).toBe("running");
    expect(await f.ops.listPending()).toEqual([]);
    const receipt = await next.finish();
    expect(receipt.state).toBe("completed");
    expect(receipt.results).toEqual([kind === "trash" ? "moved" : "deleted"]);
    if (kind === "emptyTrash") expect(receipt.total).toBe(2);
    expect(await next.submit()).toEqual(receipt);
    expect(await f.manager().get(next.request, receipt.operationId)).toEqual(receipt);
    expect(next.counts()).toEqual({ checks: 1, writes: 1 });
    expect(f.notices()).toBe(1);

    for (const other of [...confirmationKinds, "move", "send"] as const) {
      if (other === kind) continue;
      const pending = operation(f.ops, other);
      expect((await pending.submit()).state).toBe("pending");
      await f.ops.decide((await f.ops.listPending())[0]!.reviewId, "reject");
    }
    await f.local.set(kind, true);
    expect((await operation(f.ops, kind).submit()).state).toBe("pending");
    await f.ops.decide((await f.ops.listPending())[0]!.reviewId, "reject");
  }
});

test("direct execution preserves locks, cancellation, snapshot failures, and unknown outcomes", async () => {
  const f = fixture();
  await f.local.set("delete", false);
  const entry = operation(f.ops, "delete");
  const gate = Promise.withResolvers<void>();
  entry.plan.validate = () => gate.promise;
  expect((await entry.submit()).state).toBe("running");
  expect((await entry.submit()).state).toBe("running");
  await expect(operation(f.ops, "trash").submit()).rejects.toThrow("BUSY");
  await f.local.revoke(["messagesDelete"]);
  gate.resolve();
  expect((await entry.finish()).results).toEqual(["not_attempted"]);
  expect(entry.counts().writes).toBe(0);

  await f.local.set("delete", false);
  const stale = operation(f.ops, "delete");
  stale.plan.validate = async () => { throw new Error("stale"); };
  await stale.submit();
  expect((await stale.finish()).state).toBe("failed");
  expect(stale.counts().writes).toBe(0);
  const lost = operation(f.ops, "delete");
  lost.plan.run = async () => { throw new Error("lost evidence"); };
  await lost.submit();
  expect((await lost.finish()).state).toBe("unknown");
  expect((await lost.submit()).state).toBe("unknown");
  expect(f.notices()).toBe(0);
});

test("an automatic plan loses its authorization during final checks on restore or disconnection", async () => {
  for (const kind of confirmationKinds) {
    for (const cause of ["restore", "disconnect"]) {
      const f = fixture();
      await f.local.set(kind, false);
      const entry = operation(f.ops, kind);
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      entry.plan.run = async (_index, stopped) => {
        started.resolve();
        await release.promise;
        return stopped?.() ? "not_attempted" : "deleted";
      };
      expect((await entry.submit()).state).toBe("running");
      await started.promise;
      if (cause === "restore") {
        await f.local.set(kind, true);
        await f.local.set(kind, false);
      } else {
        entry.controller.abort();
      }
      release.resolve();
      expect((await entry.finish()).results).toEqual(["not_attempted"]);
    }
  }
});
