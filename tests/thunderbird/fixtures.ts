import assert from "node:assert/strict";
import type { ServerWebSocket } from "bun";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { isExtensionOrigin } from "../../packages/server/src/auth";

export const mailbox = "ThunderSmoke";
export const destination = "SmokeDestination";

// Only Local Folders and the test process's in-memory SMTP sink are configured.
export function prepareProfile(profile: string, smtpPort: number) {
  assert(Number.isInteger(smtpPort) && smtpPort > 1023 && smtpPort <= 65535);
  const mail = join(profile, "Mail", "Local Folders");
  mkdirSync(mail, { recursive: true });
  for (const name of [mailbox, destination, "Archives", "Drafts"]) {
    writeFileSync(join(mail, name), "", { flag: "wx" });
  }
  const prefs = {
    "marionette.port": 0,
    "mail.shell.checkDefaultClient": false,
    "mailnews.start_page.enabled": false,
    "mail.accountmanager.accounts": "account1",
    "mail.accountmanager.localfoldersserver": "server1",
    "mail.account.account1.server": "server1",
    "mail.account.account1.identities": "id1",
    "mail.identity.id1.fullName": "Smoke Tester",
    "mail.identity.id1.useremail": "receiver@example.invalid",
    "mail.identity.id1.compose_html": false,
    "mail.identity.id1.attach_signature": false,
    "mail.identity.id1.fcc": false,
    "mail.identity.id1.smtpServer": "smtp1",
    "mail.smtp.defaultserver": "smtp1",
    "mail.smtpservers": "smtp1",
    "mail.smtpserver.smtp1.type": "smtp",
    "mail.smtpserver.smtp1.hostname": "127.0.0.1",
    "mail.smtpserver.smtp1.hello_argument": "[127.0.0.1]",
    "mail.smtpserver.smtp1.port": smtpPort,
    "mail.smtpserver.smtp1.authMethod": 1,
    "mail.smtpserver.smtp1.try_ssl": 0,
    "mail.identity.id1.archive_enabled": true,
    "mail.identity.id1.archive_folder": "mailbox://nobody@Local%20Folders/Archives",
    "mail.identity.id1.draft_folder": "mailbox://nobody@Local%20Folders/Drafts",
    "mail.server.server1.type": "none",
    "mail.server.server1.hostname": "Local Folders",
    "mail.server.server1.userName": "nobody",
    "mail.server.server1.directory-rel": "[ProfD]Mail/Local Folders",
    "mail.server.server1.storeContractID": "@mozilla.org/msgstore/berkeleystore;1",
  };
  writeFileSync(join(profile, "user.js"), Object.entries(prefs)
    .map(([key, value]) => `user_pref("${key}", ${JSON.stringify(value)});`).join("\n"), { flag: "wx" });
}

const samples = [
  ["Smoke plain", "text/plain; charset=utf-8", "Plain message with bluepine731 and UTF-8 中文."],
  ["Smoke html", "text/html; charset=utf-8", "<html><body><p>Hello <b>Thunderbird</b></p></body></html>"],
  ["Smoke report", 'multipart/mixed; boundary="test-mime"', [
    "--test-mime", "Content-Type: text/plain; charset=utf-8", "", "Attached report.",
    "--test-mime", 'Content-Type: application/octet-stream; name="sample.bin"',
    'Content-Disposition: attachment; filename="sample.bin"', "Content-Transfer-Encoding: base64",
    "", "AQIDBA==", "--test-mime--",
  ].join("\r\n")],
  ["Unrelated", "text/plain", "This message must not match the subject filter."],
].map(([subject, contentType, body], i) => [
  `From: Sender <sender@example.invalid>`, "To: Receiver <receiver@example.invalid>",
  `Date: Fri, 04 Dec 2026 11:0${i}:00 +0000`, `Message-ID: <smoke-${i}@example.invalid>`,
  `Subject: ${subject}`, "MIME-Version: 1.0", `Content-Type: ${contentType}`, "", body, "",
].join("\r\n"));

// Only this temporary, separately installed extension has import permission.
// Unload it before loading the project add-on.
export function makeSeeder(dir: string, url: string) {
  const id = `{${randomUUID()}}`;
  const path = join(dir, "seed.xpi");
  const manifest = {
    manifest_version: 2, name: "Isolated mail fixture", version: "1.0",
    browser_specific_settings: { gecko: { id } },
    permissions: ["accountsRead", "messagesRead", "messagesImport", "ws://127.0.0.1/*"],
    background: { scripts: ["seed.js"] },
  };
  const source = `
    const control = new WebSocket("${url}");
    control.onopen = async () => {
      try {
        const accounts = await messenger.accounts.list(false);
        const account = accounts[0];
        if (accounts.length !== 1 || !["none", "local"].includes(account.type)) {
          throw new Error("Expected only the test Local Folders account");
        }
        const folders = await messenger.folders.query({accountId: account.id, name: "${mailbox}"});
        if (folders.length !== 1) throw new Error("Test mailbox not found");
        for (const raw of ${JSON.stringify(samples)}) {
          const file = new File([raw], "sample.eml", {type: "message/rfc822"});
          await messenger.messages.import(file, folders[0].id);
        }
        control.send("seeded");
      } catch (e) {
        control.send("error: " + e.message);
      }
    };
  `;
  writeFileSync(path, zipSync({ "manifest.json": strToU8(JSON.stringify(manifest)), "seed.js": strToU8(source) }));
  return { id, path };
}

// Only the isolated test copy gets pre-granted permissions and UI drivers.
// Its production background and the packaged XPI remain untouched.
export function makeDriver(dir: string, xpi: string, url: string, port: number, key: string) {
  const files = unzipSync(readFileSync(xpi));
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  const id = `{${randomUUID()}}`;
  manifest.browser_specific_settings.gecko.id = id;
  const grant = ["messagesMove", "messagesUpdate", "compose", "compose.save", "compose.send"];
  for (const permission of grant) {
    assert(manifest.optional_permissions.includes(permission));
    assert(!manifest.permissions.includes(permission));
    manifest.permissions.push(permission);
  }
  manifest.optional_permissions = manifest.optional_permissions.filter((p: string) => !grant.includes(p));
  files["manifest.json"] = strToU8(JSON.stringify(manifest));
  const driveOptions = `
    (() => {
      const control = new WebSocket("${url}");
      const el = (id) => document.getElementById(id);
      control.onmessage = async ({data}) => {
        if (data !== "disconnect") return;
        try {
          // This temporary profile contains only synthetic, already saved drafts.
          for (const tab of await messenger.tabs.query({type: "messageCompose"})) {
            await messenger.tabs.remove(tab.id);
          }
          el("disconnect").click();
        } catch (e) {
          control.send("error: " + e.message);
        }
      };
      control.onopen = () => {
        let submitted = false;
        const poll = setInterval(() => {
          const state = el("status").dataset.state;
          if (!submitted && state === "disconnected" && !el("pair").disabled) {
            submitted = true;
            el("port").value = "${port}";
            el("key").value = "${key}";
            el("consent").checked = true;
            el("pair").click();
          } else if (state === "connected") {
            clearInterval(poll);
            control.send("paired");
          }
        }, 100);
      };
    })();
  `;
  files["options/index.js"] = strToU8(strFromU8(files["options/index.js"]!) + "\n;" + driveOptions);
  // Marionette cannot click privileged tabs without system access. Run only
  // inside the disposable review page, using its normal message contract.
  const driveReview = `
    (() => {
      const control = new WebSocket("${url}");
      control.onopen = () => control.send("review");
      control.onmessage = async ({data}) => {
        try {
          const { operationId, kind, decision } = JSON.parse(data);
          const list = await messenger.runtime.sendMessage({ type: "review.list" });
          const item = list[0];
          if (list.length !== 1 || item.operationId !== operationId || item.kind !== kind) {
            throw new Error("Expected one pending review for the requested operation");
          }
          const result = await messenger.runtime.sendMessage({
            type: "review.decide", reviewId: item.reviewId, decision,
          });
          if (!result?.submitted) throw new Error("Review not accepted");
          control.send("submitted:" + operationId);
        } catch (e) {
          control.send("error: " + e.message);
        }
      };
    })();
  `;
  files["review/index.js"] = strToU8(strFromU8(files["review/index.js"]!) + "\n;" + driveReview);
  const path = join(dir, "fixture.xpi");
  writeFileSync(path, zipSync(files));
  return { id, path };
}

// Keep test coordination off the production bridge. The control socket carries
// only lifecycle signals and never sees credentials or mail.
export function fixtureControl() {
  const path = "/" + randomUUID();
  let state = "";
  let reviewer: ServerWebSocket<unknown> | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, development: false,
    fetch(request, listener) {
      if (new URL(request.url).pathname === path && isExtensionOrigin(request.headers.get("origin")) &&
          listener.upgrade(request)) return;
      return new Response(null, { status: 403 });
    },
    websocket: {
      maxPayloadLength: 1024,
      message(ws, data) {
        state = String(data);
        if (state === "paired") ws.subscribe("options");
        if (state === "review") reviewer = ws;
      },
    },
  });
  return {
    url: `ws://127.0.0.1:${server.port}${path}`,
    ready(expected: "seeded" | "paired" | "review" | `submitted:${string}`) {
      if (state.startsWith("error:")) throw new Error(state);
      return state === expected;
    },
    decide(operationId: string, kind: string, decision: "approve" | "reject") {
      assert(reviewer, "Expected an open review page");
      reviewer.send(JSON.stringify({ operationId, kind, decision }));
    },
    disconnect: () => server.publish("options", "disconnect"),
    stop: () => server.stop(true),
  };
}
