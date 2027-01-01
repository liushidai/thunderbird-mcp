import { expect, test } from "bun:test";
import { nonce, type MailRequest } from "@thunder-mcp/protocol";
import { Operations } from "../src/operations/manager";
import type { Plan } from "../src/operations/plan";

function fixture() {
  const data: Record<string, unknown> = {};
  let time = 100000;
  let writes = 0;
  const db = {
    get: async () => structuredClone(data),
    set: async (value: object) => { Object.assign(data, structuredClone(value)); },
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
  const g = fixture();
  g.plan.run = async () => { throw new Error("lost confirmation"); };
  await g.submit();
  await expect(g.ops.decide(await g.review(), "approve")).rejects.toThrow();
  expect((await g.submit()).state).toBe("unknown");
  expect((await g.ops.listPending()).length).toBe(0);
});
