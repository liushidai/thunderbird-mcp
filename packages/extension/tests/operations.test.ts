import { expect, test } from "bun:test";
import { nonce, type MailRequest } from "@thunder-mcp/protocol";
import { Operations } from "../src/operations/manager";
import { DAY } from "../src/operations/history";
import type { Plan } from "../src/operations/plan";
import type { Retention } from "../src/settings";

const list = { type: "history.list" } as const;
const retain = (previous: Retention, retention: Retention) => ({ type: "history.retention", previous, retention } as const);

function fixture() {
  const data: Record<string, unknown> = {};
  let time = 100000;
  let writes = 0;
  const db = {
    get: async (key: string) => structuredClone({ [key]: data[key] }),
    set: async (value: object) => { Object.assign(data, structuredClone(value)); },
    remove: async (key: string) => { delete data[key]; },
  };
  const manager = () => new Operations(() => db, async () => {}, () => time);
  const ops = manager();
  const controller = new AbortController();
  const req: Extract<MailRequest, {method:"trash.request"}> = {
    type: "request", method: "trash.request", requestId: crypto.randomUUID(),
    clientId: "test", accountIds: ["acct"], params: { operationId: crypto.randomUUID(), refs: [nonce()] },
  };
  const plan: Plan = {
    preview: { kind: "trash", accountName: "Private Account", folderName: "source", destinationName: "Trash",
      messages: [{ subject: "Sensitive subject", author: "private", date: new Date().toISOString() }] },
    locks: ["msg1"], async validate() {}, async run() { writes++; return "moved"; },
  };
  const submit = (request = req) => ops.request(request, async () => plan, controller.signal, new AbortController().signal);
  const status = () => ops.get(req, req.params.operationId);
  const review = async () => (await ops.listPending())[0]!.reviewId;
  return { data, req, db, ops, plan, submit, status, review, controller, manager,
    advance: (ms: number) => time += ms, writes: () => writes };
}

test("only a private decision commits once; receipts survive restart without mail contents", async () => {
  const f = fixture();
  const [one, two] = await Promise.all([f.submit(), f.submit()]);
  expect(one).toEqual(two);
  expect(one.state).toBe("pending");
  expect(f.writes()).toBe(0);
  const id = await f.review();
  expect(id).not.toBe(one.operationId);
  const votes = await Promise.allSettled([f.ops.decide(id, "approve"), f.ops.decide(id, "approve")]);
  expect(votes.filter(v => v.status === "fulfilled")).toHaveLength(1);
  expect(f.writes()).toBe(1);
  expect((await f.submit()).state).toBe("completed");
  expect((await f.manager().get(f.req, one.operationId)).results).toEqual(["moved"]);
  expect(JSON.stringify(f.data)).not.toContain("Sensitive");
  expect(JSON.stringify(f.data)).not.toContain(f.req.params.refs[0]!);
  await expect(f.ops.get({clientId:"other",accountIds:null}, one.operationId)).rejects.toThrow("NOT_FOUND");
  f.advance(86400000);
  await expect(f.status()).rejects.toThrow("NOT_FOUND");
});

test("conflicts, overlapping requests, rejection, disconnection and expiry never execute", async () => {
  const f = fixture();
  await f.submit();
  await expect(f.submit({ ...f.req, params: { ...f.req.params, refs:[nonce()] } })).rejects.toThrow("INVALID_ARGUMENT");
  await expect(f.submit({ ...f.req, params: { ...f.req.params, operationId:crypto.randomUUID() } })).rejects.toThrow("BUSY");
  await f.ops.decide(await f.review(), "reject");
  expect((await f.status()).state).toBe("rejected");
  for (const mode of ["abort", "expired"]) {
    const other = fixture();
    await other.submit();
    const id = await other.review();
    if (mode === "abort") other.controller.abort();
    else other.advance(300001);
    await expect(other.ops.decide(id, "approve")).rejects.toThrow("NOT_FOUND");
    expect((await other.status()).state).toBe("expired");
    expect(other.writes()).toBe(0);
  }
});

test("partial moves stop the batch and interrupted operations are not repeated", async () => {
  const f = fixture();
  f.plan.locks = ["1", "2", "3"];
  f.plan.run = async index => index === 0 ? "moved" : "copied_only";
  await f.submit();
  await f.ops.decide(await f.review(), "approve");
  expect(await f.status()).toMatchObject({ state:"partial", results:["moved", "copied_only", "not_attempted"] });
  expect((await f.ops.history(list)).items).toMatchObject([{ state: "partial", total: 3, succeeded: 1 }]);
  const g = fixture();
  g.plan.run = async () => { throw new Error("lost confirmation"); };
  await g.submit();
  await expect(g.ops.decide(await g.review(), "approve")).rejects.toThrow();
  expect((await g.submit()).state).toBe("unknown");
  expect((await g.ops.listPending()).length).toBe(0);
});

test("history deduplicates local summaries and keeps them for 90 days from the request", async () => {
  const f = fixture();
  const first = await f.submit();
  await f.submit();
  const { items: history, retention, total } = await f.ops.history(list);
  expect(retention).toBe(90);
  expect(total).toBe(1);
  expect(history).toStrictEqual([{
    created: 100000, clientId: "test", operationId: first.operationId, kind: "trash",
    mode: "manual", state: "pending", total: 1, succeeded: 0,
  }]);
  history[0]!.state = "completed";
  expect((await f.status()).state).toBe("pending");
  await f.ops.decide(await f.review(), "reject");
  const second = await f.submit({ ...f.req, clientId: "work", accountIds: null });
  expect(second.state).toBe("pending");
  f.advance(300001);
  expect((await f.ops.history(list)).items).toMatchObject([
    { clientId: "work", state: "expired", mode: "manual" },
    { clientId: "test", state: "rejected", mode: "manual" },
  ]);
  await f.submit({ ...f.req, clientId: "last" });
  await f.ops.decide(await f.review(), "approve");
  const order = ["last", "work", "test"];
  expect((await f.manager().history(list)).items.map(row => row.clientId)).toEqual(order);
  f.advance(DAY - 300001);
  await expect(f.status()).rejects.toThrow("NOT_FOUND");
  expect((await f.ops.history(list)).items.map(row => row.clientId)).toEqual(order);
  f.advance(89 * DAY);
  expect((await f.ops.history(list)).items).toMatchObject([{ clientId: "last", succeeded: 1 }]);
  f.advance(300001);
  await f.ops.prune();
  expect(await f.manager().history(list)).toEqual({ items: [], total: 0, retention: 90 });
  expect(f.writes()).toBe(1);
});

test("automatic Trash history counts the entire snapshot and distinguishes an empty folder", async () => {
  const f = fixture();
  const ops = new Operations(() => f.db, async () => {}, () => 100000, { permit: () => () => true });
  const submit = (total: number) => ops.request({
    ...f.req, method: "emptyTrash.request", params: { operationId: crypto.randomUUID(), accountId: "acct" },
  }, async () => ({
    ...f.plan, preview: { ...f.plan.preview, kind: "emptyTrash", total },
    locks: Array.from({ length: total }, (_, i) => String(i)), async run() { return "deleted"; },
  }), f.controller.signal, f.controller.signal);
  expect((await submit(0)).state).toBe("completed");
  expect((await submit(25)).state).toBe("running");
  for (let i = 0; i < 50 && (await ops.history(list)).items[0]?.state === "running"; i++) await Bun.sleep(1);
  expect((await f.manager().history(list)).items).toMatchObject([
    { kind: "emptyTrash", mode: "automatic", state: "completed", total: 25, succeeded: 25 },
    { kind: "emptyTrash", mode: "none", state: "completed", total: 0, succeeded: 0 },
  ]);
});

test("old receipts keep unknown approval modes and malformed metadata never leaks to history", async () => {
  const f = fixture();
  const receipt = await f.submit();
  await f.ops.decide(await f.review(), "approve");
  const [entry] = f.data.operationJournal as [Record<string, unknown>];
  delete entry.mode;
  expect((await f.manager().history(list)).items).toMatchObject([{ mode: "unknown", clientId: "test", succeeded: 1 }]);
  for (const key of ["private key", JSON.stringify(["private@example.invalid", ["acct"], receipt.operationId])]) {
    f.data.operationJournal = [{ ...entry, key, mode: "Sensitive subject" }];
    expect((await f.manager().history(list)).items).toStrictEqual([{
      created: 100000, clientId: null, operationId: receipt.operationId, kind: "trash",
      mode: "unknown", state: "completed", total: 1, succeeded: 1,
    }]);
  }
});

test("each finite history setting expires at the exact request time and prunes on restart", async () => {
  for (const days of [1, 7, 30, 90] as const) {
    const f = fixture();
    await f.ops.history(retain(90, days));
    const { operationId } = await f.submit();
    await f.ops.decide(await f.review(), "approve");
    f.advance(days * DAY - 1);
    expect(await f.ops.history(list)).toMatchObject({ retention: days, total: 1, items: [{ operationId }] });
    f.advance(1);
    const restarted = f.manager();
    await restarted.prune();
    expect(await restarted.history(list)).toEqual({ retention: days, total: 0, items: [] });
    expect(JSON.stringify(f.data)).not.toContain(operationId);
  }
});

test("shortening retention removes old summaries permanently and stale settings cannot clear the log", async () => {
  const f = fixture();
  await f.ops.history(retain(90, "forever"));
  await f.submit();
  await f.ops.decide(await f.review(), "reject");
  f.advance(365 * DAY);
  const otherId = crypto.randomUUID();
  await f.submit({ ...f.req, params: { ...f.req.params, operationId: otherId } });
  await f.ops.decide(await f.review(), "approve");
  f.advance(4 * DAY);
  const restarted = f.manager();
  expect(await restarted.history(list)).toMatchObject({ retention: "forever", total: 2 });
  expect(await restarted.history(retain("forever", 7))).toMatchObject({
    retention: 7, total: 1, items: [{ operationId: otherId, state: "completed" }],
  });
  await expect(restarted.history(retain("forever", 0))).rejects.toThrow();
  await expect(restarted.history(retain(7, 8 as Retention))).rejects.toThrow();
  expect(await restarted.history(retain(7, "forever"))).toMatchObject({ total: 1 });
  expect(JSON.stringify(f.data)).not.toContain(f.req.params.operationId);
});

test("turning history off hides pending and archived requests without clearing approvals or replay protection", async () => {
  const f = fixture();
  const oldId = crypto.randomUUID();
  await f.submit({ ...f.req, params: { ...f.req.params, operationId: oldId } });
  await f.ops.decide(await f.review(), "approve");
  f.advance(DAY);
  const pending = await f.submit();
  const id = await f.review();
  expect((await f.ops.history(list)).total).toBe(2);
  expect(await f.ops.history(retain(90, 0))).toEqual({ retention: 0, total: 0, items: [] });
  expect(JSON.stringify(f.data)).not.toContain(oldId);
  expect(await f.submit()).toEqual(pending);
  await f.ops.decide(id, "approve");
  const disabled = { ...f.req, clientId: "disabled" };
  await f.submit(disabled);
  await f.ops.decide(await f.review(), "approve");
  expect(f.writes()).toBe(3);
  const restarted = f.manager();
  expect(await restarted.history(list)).toEqual({ retention: 0, total: 0, items: [] });
  expect(await restarted.history(retain(0, 90))).toEqual({ retention: 90, total: 0, items: [] });
  for (const req of [f.req, disabled]) {
    const replay = await restarted.request(req, async () => { throw new Error("Unexpected replay"); },
      f.controller.signal, f.controller.signal);
    expect(replay.state).toBe("completed");
  }
  expect(f.writes()).toBe(3);
  f.advance(DAY);
  await restarted.prune();
  expect((await restarted.history(list)).total).toBe(0);
  expect(JSON.stringify(f.data)).not.toContain(pending.operationId);
  expect((await restarted.request(f.req, async () => f.plan, f.controller.signal, f.controller.signal)).state).toBe("pending");
  await restarted.decide((await restarted.listPending())[0]!.reviewId, "reject");
  expect((await restarted.history(list)).items).toMatchObject([{ clientId: "test", state: "rejected" }]);
});

test("archived receipts do not consume the 1000-entry replay limit and page together with live results", async () => {
  const f = fixture();
  const ids = Array.from({ length: 1000 }, () => crypto.randomUUID());
  f.data.operationJournal = ids.map((operationId, i) => ({
    created: 100000, key: JSON.stringify([i ? "test" : "older", ["private-scope"], operationId]),
    digest: "private-digest", receipt: { operationId, kind: "move", state: "completed", results: ["moved"] },
  }));
  await expect(f.submit()).rejects.toThrow("BUSY");
  f.advance(DAY);
  const { operationId } = await f.submit();
  await f.ops.decide(await f.review(), "reject");
  const restarted = f.manager();
  const first = await restarted.history(list);
  expect(first.total).toBe(1001);
  expect(first.items.map(item => item.operationId)).toEqual([operationId, ...ids.slice(-9).reverse()]);
  const second = await restarted.history({ ...list, page: 1 });
  expect(second.items.map(item => item.operationId)).toEqual(ids.slice(-19, -9).reverse());
  expect(await restarted.history({ ...list, page: 100 })).toMatchObject({ total: 1001, items: [{ operationId: ids[0] }] });
  expect(await restarted.history({ ...list, page: 101 })).toMatchObject({ total: 1001, items: [] });
  expect(await restarted.history({ ...list, search: " TEST ", state: "rejected" })).toMatchObject({ total: 1 });
  for (const search of ["OLDER", ids[0]!.toUpperCase()]) {
    expect(await restarted.history({ ...list, search })).toMatchObject({ total: 1, items: [{ operationId: ids[0] }] });
  }
  for (const search of ["移动邮件", "Move messages"]) {
    const filtered = await restarted.history({ ...list, search, state: "completed", page: 99 });
    expect(filtered.total).toBe(1000);
    expect(filtered.items.map(row => row.operationId)).toEqual(ids.slice(0, 10).reverse());
  }
  for (const filter of [{ page: -1 }, { page: 1.5 }, { state: "invalid" }, { search: "a".repeat(129) }]) {
    await expect(restarted.history({ ...list, ...filter })).rejects.toThrow();
  }
  const archive = JSON.stringify(f.data["operationHistory.day.0"]);
  expect(archive).toContain(ids[0]!);
  expect(archive).not.toMatch(/private-scope|private-digest|accountIds|results/);
});

test("a full archive can still be disabled without writing another day of activity", async () => {
  const f = fixture();
  await f.submit();
  await f.ops.decide(await f.review(), "approve");
  f.advance(DAY);
  const write = f.db.set;
  f.db.set = async value => {
    if ("operationHistory.day.0" in value) throw new Error("Quota");
    await write(value);
  };
  expect(await f.ops.history(list)).toMatchObject({ storageError: true, retention: 90 });
  expect(await f.ops.history(retain(90, 0))).toEqual({ retention: 0, total: 0, items: [] });
  expect(await f.manager().history(list)).toEqual({ retention: 0, total: 0, items: [] });
});

test("storage failures leave history and replay state intact until the next successful write", async () => {
  const f = fixture();
  await f.submit();
  await f.ops.decide(await f.review(), "approve");
  const snapshot = structuredClone(f.data);
  const save = f.db.set;
  f.db.set = async () => { throw new Error("Quota"); };
  await expect(f.ops.history(retain(90, 0))).rejects.toThrow();
  expect(await f.ops.history(list)).toMatchObject({ retention: 90, total: 1 });
  expect((await f.submit()).state).toBe("completed");
  expect(f.writes()).toBe(1);
  f.advance(DAY);
  await expect(f.ops.prune()).rejects.toThrow();
  expect(f.data).toEqual(snapshot);
  f.db.set = save;
  await f.ops.prune();
  await expect(f.status()).rejects.toThrow("NOT_FOUND");
  expect(await f.manager().history(list)).toMatchObject({ retention: 90, total: 1, items: [{ state: "completed" }] });
});
