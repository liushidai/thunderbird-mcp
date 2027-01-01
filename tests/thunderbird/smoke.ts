// Optional, opt-in smoke test. Run with bun run test:thunderbird.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { commands, downloadOutput, NATIVE_HOST, receiptSchema, type Receipt } from "@thunder-mcp/protocol";
import { compileHelper, helperConfig } from "../../scripts/build-helper";
import { registerNativeHost, unregisterNativeHost } from "../../scripts/native-registration";
import { arrivingSubjects, destination, fixtureControl, mailbox, makeDriver, makeSeeder, prepareProfile } from "./fixtures";
import manifest from "../../packages/extension/manifest.json";
import { startServer } from "../../packages/server/src/http";
import { parseMcpResponse, postMcp } from "../mcp";
import { smtpSink } from "./smtp";

const exe = process.env.THUNDERBIRD_PATH ?? "C:\\Program Files\\Mozilla Thunderbird\\thunderbird.exe";
const xpi = resolve(import.meta.dir, `../../dist/thunder-mcp-${manifest.version}.xpi`);
assert(existsSync(exe), "Set THUNDERBIRD_PATH to the installed Thunderbird executable");
assert(existsSync(xpi), "Run bun run build:extension first");

async function waitFor(check: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 45_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await Bun.sleep(100);
  }
}

// Marionette v3 uses length-prefixed UTF-8 JSON. Only one request is outstanding.
async function marionette(socket: Socket) {
  const chunks = socket[Symbol.asyncIterator]();
  let bytes = Buffer.alloc(0);
  let id = 0;
  async function receive() {
    for (;;) {
      const colon = bytes.indexOf(58);
      if (colon > 0) {
        const size = Number(bytes.toString("ascii", 0, colon));
        assert(Number.isInteger(size) && size > 0 && size <= 1024 * 1024);
        const end = colon + 1 + size;
        if (bytes.length >= end) {
          const message = JSON.parse(bytes.toString("utf8", colon + 1, end));
          bytes = bytes.subarray(end);
          return message;
        }
      }
      const chunk = await chunks.next();
      if (chunk.done) throw new Error("Marionette closed the connection");
      bytes = Buffer.concat([bytes, chunk.value]);
    }
  }

  assert.equal((await receive()).marionetteProtocol, 3);
  return async (command: string, args: object = {}) => {
    const payload = JSON.stringify([0, ++id, command, args]);
    socket.write(`${Buffer.byteLength(payload)}:${payload}`);
    const [kind, requestId, error, result] = await receive();
    assert(kind === 1 && requestId === id, "Unexpected Marionette response");
    if (error) throw new Error(`${command} failed (${error.error}): ${error.message}`);
    return result;
  };
}

async function checkMail(port: number, token: string, version: string,
  control: ReturnType<typeof fixtureControl>, downloadDir: string, smtp: ReturnType<typeof smtpSink>,
  deliverDuringReview: () => Promise<void>) {
  let id = 0;
  async function call(name: string, args: object = {}) {
    const response = await postMcp(port, token, {
      jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args },
    });
    assert.equal(response.status, 200, name);
    const { result, error } = parseMcpResponse(await response.text());
    assert(!error && !result?.isError && result?.structuredContent,
      `${name} failed: ${error?.message ?? result?.content?.[0]?.text}`);
    return result.structuredContent;
  }

  const status = await call("mail_status");
  assert.equal(status.connected, true);
  assert.equal(status.protocolVersion, 6);
  const list = await postMcp(port, token, { jsonrpc: "2.0", id: ++id, method: "tools/list", params: {} });
  assert.equal(list.status, 200);
  const { tools } = parseMcpResponse(await list.text()).result;
  assert.equal(tools.length, 19);
  assert.deepEqual(tools.map((t: { name: string }) => t.name).sort(), [...status.capabilities].sort());
  assert.equal(status.thunderbirdVersion, version);
  const { accounts } = commands["accounts.list"].output.parse(await call("mail_list_accounts"));
  assert.equal(accounts.length, 1);
  const accountId = accounts[0]!.id;
  assert.match(accounts[0]!.type, /^(none|local)$/);
  const { folders } = commands["folders.list"].output.parse(await call("mail_list_folders", { accountId }));
  const folder = folders.find((item) => item.name === mailbox);
  assert(folder && folder.accountId === accountId);
  const scope = { accountId, folderId: folder.id };
  console.log("MCP verified the Thunderbird version, local account and mailbox");

  const search = async (filters: object) => commands["messages.search"].output.parse(
    await call("mail_search", { ...scope, ...filters }),
  );
  const query = { subject: "Smoke", limit: 2 };
  const first = await search(query);
  assert.equal(first.messages.length, 2);
  assert(first.nextCursor, "Expected a second search page");
  const second = await search({ ...query, cursor: first.nextCursor });
  assert.equal(second.nextCursor, null);
  const messages = [...first.messages, ...second.messages];
  assert.deepEqual(messages.map((m) => m.subject).sort(), ["Smoke html", "Smoke plain", "Smoke report"]);
  for (const message of messages) {
    assert.equal(message.accountId, accountId);
    assert.equal(message.folderId, folder.id);
    assert.match(message.author, /sender@example\.invalid/);
  }
  assert.deepEqual((await search({ query: "bluepine731" })).messages.map((m) => m.subject), ["Smoke plain"]);
  console.log("MCP verified filtered pagination and full-text search");

  async function read(subject: string, maxChars?: number) {
    const ref = messages.find((m) => m.subject === subject)!.ref;
    const result = commands["messages.read"].output.parse(await call("mail_read", { ref, maxChars }));
    assert.equal(result.message.subject, subject);
    return result;
  }
  const plain = await read("Smoke plain");
  assert.match(plain.body, /bluepine731 and UTF-8 中文/);
  assert.equal(plain.truncated, false);
  assert.deepEqual(plain.attachments, []);
  const short = await read("Smoke plain", 5);
  assert.equal(short.truncated, true);
  assert.equal(short.body, "Plain");
  const html = await read("Smoke html");
  assert.match(html.body, /Thunderbird/);
  assert.doesNotMatch(html.body, /<\/?[a-z]+>/i);
  const report = await read("Smoke report");
  assert.match(report.body, /Attached report/);
  assert.doesNotMatch(report.body, /AQIDBA==/);
  assert.equal(report.attachments.length, 1);
  const attachment = report.attachments[0]!;
  assert.equal(attachment.name, "sample.bin");
  assert.equal(attachment.contentType, "application/octet-stream");
  assert(attachment.size > 0);
  console.log("MCP verified plain text, truncation, HTML conversion and attachment metadata");

  const download = downloadOutput.parse(await call("mail_download_attachment", {
    ref: report.message.ref, index: 0,
  }));
  assert.equal(download.name, attachment.name);
  assert.equal(download.contentType, attachment.contentType);
  assert.equal(download.size, 4);
  const saved = realpathSync(download.path);
  assert(saved.startsWith(realpathSync(downloadDir) + sep), "Expected an isolated download");
  assert.deepEqual([...readFileSync(saved)], [1, 2, 3, 4]);
  console.log("MCP verified exact attachment bytes in the temporary download directory");

  async function review(name: string, kind: Receipt["kind"], args: object,
    decision: "approve" | "reject", verifyPending: () => Promise<void>) {
    const operationId = randomUUID();
    const request = async () => receiptSchema.parse(await call(name, { ...args, operationId }));
    const get = async () => receiptSchema.parse(await call("mail_operation_status", { operationId }));
    const pending = await request();
    assert.equal(pending.operationId, operationId);
    assert.equal(pending.kind, kind);
    assert.equal(pending.state, "pending");
    assert.deepEqual(await request(), pending, "A retry must reuse the pending operation");
    await waitFor(() => control.ready("review"), "local review page");
    await verifyPending();
    assert.deepEqual(await get(), pending, "No change before a local decision");

    control.decide(operationId, kind, decision);
    await waitFor(() => control.ready(`submitted:${operationId}`), "local review response");
    let receipt: Receipt = pending;
    await waitFor(async () => {
      receipt = await get();
      return !["pending", "running"].includes(receipt.state);
    }, "terminal operation receipt");
    assert.equal(receipt.state, decision === "approve" ? "completed" : "rejected", JSON.stringify(receipt));
    assert.deepEqual(await request(), receipt, "A retry must reuse the terminal receipt");
    return receipt;
  }

  const trash = folders.find((f) => f.specialUse.includes("trash"));
  const target = folders.find((f) => f.name === destination);
  assert(trash && target, "Expected both Trash and a normal local mailbox");

  async function relocate(kind: "trash" | "move" | "archive", subject: string,
    from: string, to: string, decision: "approve" | "reject" = "approve") {
    const find = async (folderId: string) => (await search({ subject, folderId })).messages;
    const verify = async (moved: boolean) => {
      assert.deepEqual((await find(from)).map((m) => m.subject), moved ? [] : [subject]);
      assert.deepEqual((await find(to)).map((m) => m.subject), moved ? [subject] : []);
    };
    const message = (await find(from))[0]!;
    const args = { refs: [message.ref], ...(kind === "move" ? { folderId: to } : {}) };
    const tool = kind === "trash" ? "mail_trash_request" : `mail_${kind}`;
    const result = await review(tool, kind, args, decision, () => verify(false));
    if (decision === "approve") assert.deepEqual(result.results, ["moved"]);
    await verify(decision === "approve");
  }
  // Direct deletion must never relocate the selected messages into Trash.
  const expectTrash = async (...subjects: string[]) => {
    const found: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await search({ folderId: trash.id, limit: 50, cursor: cursor ?? undefined });
      found.push(...page.messages.map(m => m.subject));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(found.sort(), subjects.sort());
  };
  await expectTrash();
  const emptyTool = "mail_empty_trash_request";
  const noOp = receiptSchema.parse(await call(emptyTool, { operationId: randomUUID(), accountId }));
  assert.equal(noOp.kind, "emptyTrash");
  assert.equal(noOp.state, "completed");
  assert.equal(noOp.total, 0);
  assert.deepEqual(noOp.results, []);

  const selected = async () => (await search({ subject: "Remove " })).messages;
  const verifySelection = async () => {
    assert.deepEqual((await selected()).map((m) => m.subject).sort(), ["Remove A", "Remove B"]);
    await expectTrash();
  };
  const remove = async (decision: "approve" | "reject") => review(
    "mail_delete_permanently_request", "delete", { refs: (await selected()).map((m) => m.ref) },
    decision, verifySelection,
  );
  await remove("reject");
  await verifySelection();
  assert.deepEqual((await remove("approve")).results, ["deleted", "deleted"]);
  assert.deepEqual(await selected(), []);
  await expectTrash();
  console.log("MCP verified permanent deletion of two selected messages and the empty Trash no-op");

  const direct = (await search({ subject: "Direct action" })).messages;
  assert.equal(direct.length, 1);
  control.toggleReview("direct");
  await waitFor(() => control.ready("direct"), "local opt-in to automatic deletion");
  const args = { operationId: randomUUID(), refs: [direct[0]!.ref] };
  const run = () => call("mail_delete_permanently_request", args);
  assert.equal((await run()).state, "running");
  await waitFor(async () => {
    const receipt = await call("mail_operation_status", { operationId: args.operationId });
    return receipt.state !== "running";
  }, "automatic deletion without a review tab");
  assert.equal((await run()).state, "completed");
  assert.deepEqual((await search({ subject: "Direct action" })).messages, []);
  assert(control.ready("direct"));
  control.toggleReview("restore");
  await waitFor(() => control.ready("restore"), "restore confirmation");
  console.log("Verified local access settings, direct deletion and restoration of confirmation");

  await relocate("trash", "Unrelated", folder.id, trash.id, "reject");
  await relocate("trash", "Unrelated", folder.id, trash.id);
  await relocate("trash", "Queued earlier", folder.id, trash.id);
  const snapshot = ["Queued earlier", "Unrelated"];
  await review(emptyTool, "emptyTrash", { accountId }, "reject", () => expectTrash(...snapshot));
  await expectTrash(...snapshot);
  const emptied = await review(emptyTool, "emptyTrash", { accountId }, "approve", async () => {
    await expectTrash(...snapshot);
    await deliverDuringReview();
    await expectTrash(...snapshot, ...arrivingSubjects);
  });
  assert.equal(emptied.total, snapshot.length);
  assert.deepEqual(emptied.results, ["deleted"]);
  // review() already replayed the request with the same ID after completion.
  await expectTrash(...arrivingSubjects);
  console.log("MCP emptied only the approved Trash snapshot and preserved all late arrivals");
  const bulk = await review(emptyTool, "emptyTrash", { accountId }, "approve", () => expectTrash(...arrivingSubjects));
  assert.equal(bulk.total, arrivingSubjects.length);
  assert.deepEqual(bulk.results, ["deleted"]);
  await expectTrash();
  console.log("MCP verified a paginated 101-message Trash deletion after a separate approval");

  await relocate("move", "Smoke html", folder.id, target.id);
  console.log("MCP verified rejected and approved trash moves, retries and ordinary folder moves");
  const archives = folders.find((f) => f.specialUse.includes("archives"));
  if (archives) {
    await relocate("archive", "Smoke html", target.id, archives.id);
    console.log("MCP verified archiving to the account's special-use folder");
  } else {
    console.warn("Archive test skipped: Thunderbird did not mark the local archive folder");
  }

  async function current() {
    const { messages } = await search({ subject: "Smoke plain" });
    assert.equal(messages.length, 1);
    return messages[0]!;
  }
  const original = await current();
  const mark = await review("mail_mark_read", "mark", {
    refs: [original.ref], read: !original.read,
  }, "approve", async () => assert.equal((await current()).read, original.read));
  assert.deepEqual(mark.results, ["updated"]);
  assert.equal((await current()).read, !original.read);

  control.toggleReview("auto-mark");
  await waitFor(() => control.ready("auto-mark"), "allow automatic read-state changes");
  const markId = randomUUID();
  const automatic = await call("mail_mark_read", { operationId: markId, refs: [(await current()).ref], read: original.read });
  assert.equal(automatic.state, "running");
  await waitFor(async () => {
    const receipt = await call("mail_operation_status", { operationId: markId });
    return receipt.state === "completed";
  }, "automatic read-state change");
  assert.equal((await current()).read, original.read);
  assert(control.ready("auto-mark"));
  control.toggleReview("ask-mark");
  await waitFor(() => control.ready("ask-mark"), "restore read-state confirmation");
  await review("mail_mark_read", "mark", {
    refs: [(await current()).ref], read: !original.read,
  }, "reject", async () => assert.equal((await current()).read, original.read));
  assert.equal((await current()).read, original.read);

  const { tags } = commands["tags.list"].output.parse(await call("mail_list_tags"));
  const tag = tags.find(({ key }) => !original.tags?.includes(key));
  assert(tag, "Expected at least one unused Thunderbird tag");
  for (const add of [true, false]) {
    const before = await current();
    const result = await review("mail_tags", "tags", {
      refs: [before.ref], add: add ? [tag.key] : [], remove: add ? [] : [tag.key],
    }, "approve", async () => assert.deepEqual((await current()).tags, before.tags));
    assert.deepEqual(result.results, ["updated"]);
    assert.equal((await current()).tags?.includes(tag.key), add);
  }
  console.log("MCP verified read state, tag lookup, addition and removal");

  const { identities } = commands["identities.list"].output.parse(await call("mail_list_identities", { accountId }));
  assert.equal(identities.length, 1);
  const identity = identities[0]!;
  assert.equal(identity.accountId, accountId);
  assert.equal(identity.email, "receiver@example.invalid");
  const drafts = folders.find((f) => f.specialUse.includes("drafts"));
  assert(drafts, "Expected a local Drafts folder");
  const findDrafts = async (subject: string) => (await search({ folderId: drafts.id, subject })).messages;
  async function checkDraft(subject: string, recipient: string, body: string) {
    const matches = await findDrafts(subject);
    assert.equal(matches.length, 1);
    const draft = commands["messages.read"].output.parse(await call("mail_read", { ref: matches[0]!.ref }));
    assert(draft.message.recipients.some((r) => r.includes(recipient)));
    assert(draft.body.includes(body));
  }
  const subject = "Local smoke draft";
  const body = "LoopbackTestBody891";
  const draft = await review("mail_create_draft", "draft", {
    accountId, identityId: identity.id, to: [smtp.recipient], subject, body,
  }, "approve", async () => assert.equal((await findDrafts(subject)).length, 0));
  assert.deepEqual(draft.results, ["drafted"]);
  await checkDraft(subject, smtp.recipient, body);
  assert.equal(smtp.messages.length, 0);
  console.log("MCP verified the synthetic identity and saved local draft");

  const sent = await review("mail_send", "send", {
    draftOperationId: draft.operationId,
  }, "approve", async () => assert.equal(smtp.messages.length, 0));
  assert.deepEqual(sent.results, ["sent"]);
  assert.equal(smtp.messages.length, 1);
  assert(smtp.messages[0]!.includes("Subject: " + subject));
  assert(smtp.messages[0]!.includes(body));
  console.log("MCP delivered the approved draft exactly once to the in-memory loopback sink");

  const replyBody = "SyntheticReply378";
  const reply = await review("mail_reply", "reply", {
    ref: (await current()).ref, identityId: identity.id, body: replyBody,
  }, "approve", async () => assert.equal((await findDrafts("Smoke plain")).length, 0));
  assert.deepEqual(reply.results, ["drafted"]);
  await checkDraft("Smoke plain", "sender@example.invalid", replyBody);
  assert.equal(smtp.messages.length, 1);
  console.log("MCP verified the reply draft without sending it");
}

async function smoke(dir: string, smtp: ReturnType<typeof smtpSink>) {
  const profile = join(dir, "profile");
  const appData = join(dir, "roaming");
  const local = join(dir, "local");
  for (const folder of [profile, appData, local]) mkdirSync(folder);
  prepareProfile(profile, smtp.port);

  const child = Bun.spawn([exe, "--headless", "--new-instance", "--profile", profile, "--marionette"], {
    cwd: dir, stdin: "ignore", stdout: "ignore", stderr: "ignore",
    env: {
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: process.env.PATH,
      USERPROFILE: dir, HOME: dir, APPDATA: appData, LOCALAPPDATA: local,
      TMP: dir, TEMP: dir, TMPDIR: dir,
    },
  });
  let socket: Socket | undefined;
  try {
    const portFile = join(profile, "MarionetteActivePort");
    await waitFor(() => {
      assert(child.exitCode === null, `Thunderbird exited early (${child.exitCode})`);
      return existsSync(portFile) && readFileSync(portFile, "utf8").trim() !== "";
    }, "the isolated Marionette port");
    const port = Number(readFileSync(portFile, "utf8"));
    assert(Number.isInteger(port) && port > 0 && port <= 65535);
    socket = connect(port, "127.0.0.1");
    socket.setTimeout(240_000, () => socket?.destroy(new Error("Marionette timed out")));
    const command = await marionette(socket);
    const { capabilities } = await command("WebDriver:NewSession", { capabilities: {} });
    assert.equal(normalize(capabilities["moz:profile"]).toLowerCase(), profile.toLowerCase());
    assert.equal(capabilities["moz:processID"], child.pid);

    const actual = await command("Addon:Install", { path: xpi, temporary: true });
    assert.equal(actual.value, manifest.browser_specific_settings.gecko.id);
    await command("Addon:Uninstall", { id: actual.value });
    console.log(`Thunderbird ${capabilities.browserVersion} accepted the unmodified XPI`);

    const pairingKey = randomBytes(32).toString("hex");
    const token = randomBytes(32).toString("hex");
    const downloadDir = join(dir, "downloads");
    const host = helperConfig(local, NATIVE_HOST + ".test_" + randomBytes(16).toString("hex"), dir);
    compileHelper(host);
    const pinFile = join(local, "extension.origin");
    const bridge = startServer({ port: 0, token, pairingKey, downloadDir, pinFile });
    const control = fixtureControl();
    try {
      const configFile = join(local, "config.json");
      const offline = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
      const closedPort = offline.port;
      await offline.stop(true);
      writeFileSync(configFile, JSON.stringify({ port: closedPort, token, pairingKey }), { flag: "wx" });
      registerNativeHost(host);
      async function seedMail(late = false) {
        const seed = makeSeeder(dir, control.url, late);
        assert.equal((await command("Addon:Install", { path: seed.path, temporary: true })).value, seed.id);
        try {
          await waitFor(() => control.ready(late ? "delivered" : "seeded"), "synthetic Local Folders mail");
        } finally {
          await command("Addon:Uninstall", { id: seed.id });
        }
      }
      await seedMail();

      assert(!existsSync(pinFile) && !bridge.status().connected);
      const { id, path } = makeDriver(dir, xpi, control.url, bridge.port, host.name);
      assert.equal((await command("Addon:Install", { path, temporary: true })).value, id);
      await waitFor(() => control.ready("offline"), "offline service detection");
      assert(!existsSync(pinFile) && !bridge.status().connected);
      writeFileSync(configFile, JSON.stringify({ port: bridge.port, token, pairingKey }));
      await waitFor(() => control.ready("paired") && bridge.status().connected, "inline pairing and standalone settings");
      console.log("Verified inline add-on options and standalone settings in a new tab");
      assert.equal(bridge.status().extensionVersion, manifest.version);
      assert(existsSync(pinFile));
      console.log("Verified offline recovery, automatic discovery, synthetic click rejection and pairing via the isolated native host");
      const entry = Bun.spawnSync([host.executable, "mcp-config", "default"], { cwd: dir, timeout: 10_000 });
      assert.equal(entry.exitCode, 0, entry.stderr.toString());
      assert(!entry.stdout.includes(token) && !entry.stdout.includes(pairingKey));
      const spec = JSON.parse(entry.stdout.toString());
      assert(isAbsolute(spec.command));
      assert.equal(realpathSync.native(spec.command), realpathSync.native(host.executable));
      assert.equal(spec.args[0], "stdio");
      const statusCall = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mail_status", arguments: {} } };
      const stdio = Bun.spawn([spec.command, ...spec.args], {
        cwd: dir, timeout: 10_000, stdin: Buffer.from(JSON.stringify(statusCall) + "\n"), stdout: "pipe", stderr: "pipe",
      });
      const output = await new Response(stdio.stdout).text();
      assert.equal(await stdio.exited, 0, await new Response(stdio.stderr).text());
      assert(!output.includes(token) && !output.includes(pairingKey));
      assert.equal(JSON.parse(output).result.structuredContent.connected, true);
      console.log("AI quick setup verified mail_status through the registered stdio helper");
      await checkMail(bridge.port, token, capabilities.browserVersion, control, downloadDir, smtp, () => seedMail(true));

      await waitFor(control.backToSettings(), "navigate from review back to settings");
      console.log("Verified navigation from review back to settings");
      control.disconnect();
      await waitFor(() => {
        control.checkError();
        return !bridge.status().connected;
      }, "activity log and disconnect via options page");
      await command("Addon:Uninstall", { id });
      console.log("Isolated options page paired and disconnected successfully");
    } finally {
      unregisterNativeHost(host);
      await Promise.all([bridge.stop(), control.stop()]);
    }
    await command("Marionette:Quit");
  } finally {
    socket?.destroy();
    await Promise.race([child.exited, Bun.sleep(3000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
  }
}

const temp = realpathSync(tmpdir());
const dir = mkdtempSync(join(temp, "thunder-mcp-test-"));
try {
  const smtp = smtpSink();
  try {
    await smoke(dir, smtp);
  } finally {
    smtp.stop();
  }
} finally {
  assert(dirname(dir) === temp && realpathSync(dir) === dir, "Unexpected test directory");
  rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
}
