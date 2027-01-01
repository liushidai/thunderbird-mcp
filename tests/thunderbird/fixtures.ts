import assert from "node:assert/strict";
import type { ServerWebSocket } from "bun";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { isExtensionOrigin } from "../../packages/server/src/auth";
import { NATIVE_HOST } from "@thunder-mcp/protocol";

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
  ["Remove A", "text/plain", "Synthetic permanent deletion sample A."],
  ["Remove B", "text/plain", "Synthetic permanent deletion sample B."],
  ["Queued earlier", "text/plain", "Second item in the approved Trash snapshot."],
  ["Direct action", "text/plain", "Fixture for opt-in deletion without a review tab."],
].map(([subject, contentType, body], i) => [
  `From: Sender <sender@example.invalid>`, "To: Receiver <receiver@example.invalid>",
  `Date: Fri, 04 Dec 2026 11:0${i}:00 +0000`, `Message-ID: <smoke-${i}@example.invalid>`,
  `Subject: ${subject}`, "MIME-Version: 1.0", `Content-Type: ${contentType}`, "", body, "",
].join("\r\n"));

// Cross the default native page size for both messages.list and onDeleted.
export const arrivingSubjects = Array.from({ length: 101 }, (_, i) => "Arrived during review " + i);
const arrivals = arrivingSubjects.map((subject, i) => [
  "From: Sender <sender@example.invalid>", "To: Receiver <receiver@example.invalid>",
  "Message-ID: <late-" + i + "@example.invalid>", "Date: Fri, 04 Dec 2026 11:59:00 +0000",
  "Subject: " + subject, "Content-Type: text/plain", "", "Outside the approved set.", "",
].join("\r\n"));

// A separate import-only extension seeds the mailbox or simulates a late
// delivery into Trash. Each instance is removed as soon as its import finishes.
export function makeSeeder(dir: string, url: string, late = false) {
  const id = `{${randomUUID()}}`;
  const path = join(dir, late ? "arrival.xpi" : "seed.xpi");
  const filter = late ? { specialUse: ["trash"] } : { name: mailbox };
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
        const folders = await messenger.folders.query({accountId: account.id, ...${JSON.stringify(filter)}});
        if (folders.length !== 1) throw new Error("Test mailbox not found");
        for (const raw of ${JSON.stringify(late ? arrivals : samples)}) {
          const file = new File([raw], "sample.eml", {type: "message/rfc822"});
          await messenger.messages.import(file, folders[0].id);
        }
        control.send("${late ? "delivered" : "seeded"}");
      } catch (e) {
        control.send("error: " + e.message);
      }
    };
  `;
  writeFileSync(path, zipSync({ "manifest.json": strToU8(JSON.stringify(manifest)), "seed.js": strToU8(source) }));
  return { id, path };
}

// Only the isolated test copy gets pre-granted permissions and UI drivers.
// Redirect the background to the private test host. The driver never gets a secret.
export function makeDriver(dir: string, xpi: string, url: string, port: number, host: string) {
  const files = unzipSync(readFileSync(xpi));
  const manifest = JSON.parse(strFromU8(files["manifest.json"]!));
  const id = manifest.browser_specific_settings.gecko.id;
  const background = strFromU8(files["background.js"]!);
  assert(background.includes(NATIVE_HOST) && host.startsWith(NATIVE_HOST + ".test_"));
  files["background.js"] = strToU8(background.replaceAll(NATIVE_HOST, host));
  const grant = ["messagesDelete", "messagesMove", "messagesUpdate", "compose", "compose.save", "compose.send"];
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
        try {
          if (["direct", "restore", "auto-mark", "ask-mark"].includes(data)) {
            const kind = data.endsWith("-mark") ? "mark" : "delete";
            const required = data === "restore" || data === "ask-mark";
            const status = await messenger.runtime.sendMessage({ type: "confirmation", kind, required });
            const choices = Object.entries(status.confirmations);
            if (choices.length !== 10 || choices.some(([key, value]) => value !== (key === kind ? required : true))) {
              throw new Error("Expected independent confirmation settings");
            }
            control.send(data);
            return;
          }
          if (data !== "disconnect") return;
          el("tab-history").click();
          const { items: entries, retention } = await messenger.runtime.sendMessage({ type: "history.list", search: "Delete permanently" });
          if (retention !== 90) throw new Error("Unexpected default retention");
          const deleted = (mode, count) => entries.some(entry => entry.kind === "delete" &&
            entry.mode === mode && entry.state === "completed" && entry.total === count && entry.succeeded === count);
          if (!Array.isArray(entries) || !deleted("manual", 2) || !deleted("automatic", 1)) {
            throw new Error("Missing manual or automatic deletion in the activity log");
          }
          const list = el("history-list");
          for (let i = 0; i < 5 && !list.querySelector("details"); i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          if (el("view-history").hidden || !list.querySelector("details")?.getBoundingClientRect().height) {
            throw new Error("Activity log did not render");
          }
          // Match only synthetic fixtures and known credential shapes. Never forward the log.
          const fields = ["clientId", "created", "kind", "mode", "operationId", "state", "succeeded", "total"];
          const sensitive = /@|Remove A|Direct action|Smoke plain|Local smoke draft|bluepine731|LoopbackTestBody891|SyntheticReply378|[a-f0-9]{64}/i;
          if (entries.some(entry => Object.keys(entry).some(key => !fields.includes(key))) ||
              sensitive.test(JSON.stringify(entries)) || sensitive.test(list.textContent)) {
            throw new Error("Unexpected private data in the activity log");
          }
          const keep = el("history-retention");
          if (keep.value !== "90" || keep.disabled || keep.options.length !== 6) throw new Error("Missing retention choices");
          keep.value = "0";
          keep.dispatchEvent(new Event("change"));
          if (keep.value !== "90") throw new Error("Synthetic retention change accepted");
          const changed = await messenger.runtime.sendMessage({type:"history.retention", previous:90, retention:0});
          if (changed.retention || changed.total || changed.items.length) throw new Error("Logging not disabled");
          const resumed = await messenger.runtime.sendMessage({type:"history.retention", previous:0, retention:"forever"});
          if (resumed.retention !== "forever" || resumed.total) throw new Error("Old entries restored on re-enable");
          // This temporary profile contains only synthetic, already saved drafts.
          for (const tab of await messenger.tabs.query({type: "messageCompose"})) {
            await messenger.tabs.remove(tab.id);
          }
          el("tab-connection").click();
          el("disconnect").click();
          if (!(await messenger.runtime.sendMessage({ type: "status" })).paired) throw new Error("Synthetic unpair accepted");
          await messenger.runtime.sendMessage({ type: "disconnect" });
        } catch (e) {
          control.send("error: " + e.message);
        }
      };
      control.onopen = async () => {
        try {
          const tab = await messenger.tabs.getCurrent();
          if (tab) {
            // This background tab was opened by the inline driver below.
            const status = await messenger.runtime.sendMessage({ type: "status" });
            if (!el("open-in-tab").hidden || !status?.paired || status.state !== "connected") {
              throw new Error("Invalid standalone settings page");
            }
            control.send("standalone");
            await messenger.tabs.remove(tab.id);
            return;
          }
          if (el("open-in-tab").hidden || !el("open-in-tab").getBoundingClientRect().width ||
              !el("open-in-tab").textContent.includes("在新标签页打开")) {
            throw new Error("No shortcut in the inline add-on settings");
          }
        } catch (error) {
          control.send("error: " + error.message);
          return;
        }
        let submitted = false;
        const poll = setInterval(async () => {
          const state = el("status").dataset.state;
          const discovery = el("status").dataset.discovery;
          if (!submitted && discovery === "offline" && el("pair").disabled) {
            control.send("offline");
            return;
          }
          if (!submitted && discovery && !["searching", "ready"].includes(discovery)) {
            clearInterval(poll);
            control.send("error: Unexpected discovery result " + discovery);
            return;
          }
          if (!submitted && state === "disconnected" && !el("pair").disabled) {
            submitted = true;
            try {
              if (discovery !== "ready" || !el("service-address").textContent.includes("127.0.0.1:${port}") ||
                  document.querySelector("#port, #key, #consent, input[type=file]")) throw new Error("Invalid discovery UI");
              if (document.documentElement.lang !== "zh-CN" || el("pair").textContent !== "允许配对" ||
                  el("language").textContent !== "English") throw new Error("Expected Chinese on a fresh profile");
              el("language").click();
              if (document.documentElement.lang !== "en" || el("pair").textContent !== "Allow pairing" ||
                  !document.title.includes("Settings") || el("status").textContent !== "Ready to pair" ||
                  !el("open-in-tab").textContent.includes("Open in new tab") ||
                  el("client-list").getAttribute("aria-label") !== "Select a client" ||
                  !el("client-id").placeholder.includes("e.g.")) throw new Error("English pairing UI is incomplete");
              el("language").click();
              el("pair").click();
              const status = await messenger.runtime.sendMessage({ type: "status" });
              if (status.paired || status.pairingKey || status.token) throw new Error("Synthetic click was accepted");
              // Marionette cannot issue trusted clicks in privileged tabs. Exercise
              // the same settings-only request after checking the real click guard.
              await messenger.runtime.sendMessage({ type: "pair" });
            } catch (e) {
              clearInterval(poll);
              control.send("error: " + e.message);
            }
          } else if (state === "connected" && !el("access-controls").disabled && el("client-list").value === "default") {
            clearInterval(poll);
            if (!el("endpoint").textContent.endsWith(":${port}/mcp") ||
                !el("setup-preview").textContent.includes("<TOKEN>") || window.top !== window ||
                document.querySelectorAll(".confirmation-rule").length !== 10 ||
                !el("confirmation-status-delete").textContent.includes("执行前询问")) {
              control.send("error: Invalid access panel or default deletion policy");
              return;
            }
            const preview = el("setup-preview").textContent;
            if (el("manual-setup").open || !el("scope-project").checked ||
                !el("setup-prompt").textContent.includes("只在当前项目") ||
                !el("setup-prompt").textContent.includes("mcp-config default") ||
                !el("setup-prompt").getBoundingClientRect().height) {
              control.send("error: Project setup prompt did not appear by default");
              return;
            }
            el("scope-global").click();
            el("manual-setup").querySelector("summary").click();
            if (!el("setup-prompt").textContent.includes("所有项目") ||
                !el("setup-preview").querySelector(".syntax-variable") ||
                !el("setup-preview").getBoundingClientRect().height) {
              control.send("error: Global scope or manual setup was unavailable");
              return;
            }
            el("go-tokens").click();
            if (el("view-tokens").hidden || !el("view-access").hidden || el("token-name").textContent !== "default" ||
                el("token-state").textContent !== "已启用" || el("toggle-token").textContent !== "禁用令牌" ||
                !el("remove-client").hidden || !el("copy-token").getBoundingClientRect().height ||
                !el("rotate-token").getBoundingClientRect().height || el("token-list").children.length !== 1) {
              control.send("error: Missing token controls or default token protection");
              return;
            }
            for (const id of ["permissions", "confirmation", "connection", "tokens", "access"]) {
              el("tab-" + id).click();
              if (el("tab-" + id).getAttribute("aria-selected") !== "true" ||
                  document.querySelectorAll('[role="tabpanel"]:not([hidden])').length !== 1 ||
                  el("view-" + id).hidden) {
                control.send("error: Incorrect settings tab " + id);
                return;
              }
            }
            el("language").click();
            if (el("status").textContent !== "Connected" || el("toggle-access").textContent !== "Pause access" ||
                el("setup-preview").textContent !== preview || el("toggle-token").textContent !== "Disable token" ||
                !el("setup-prompt").textContent.includes("global MCP settings for all projects") ||
                !el("confirmation-status-delete").textContent.includes("Ask before running") ||
                /[\u4e00-\u9fff]/.test(el("actions").textContent)) {
              control.send("error: Incomplete translation or changed client settings");
              return;
            }
            control.send("paired");
            // Privileged tabs cannot receive trusted clicks from Marionette.
            // Use the production page URL without disturbing the inline view.
            await messenger.tabs.create({ url: messenger.runtime.getURL("options/index.html"), active: false });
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
          if (data === "back-to-settings") {
            document.getElementById("back-to-settings").click();
            return;
          }
          const { operationId, kind, decision } = JSON.parse(data);
          const list = await messenger.runtime.sendMessage({ type: "review.list" });
          const item = list[0];
          if (list.length !== 1 || item.operationId !== operationId || item.kind !== kind) {
            throw new Error("Expected one pending review for the requested operation");
          }
          const el = id => document.getElementById(id);
          const back = el("back-to-settings");
          const linksToSettings = label => back?.href === messenger.runtime.getURL("options/index.html") &&
            back.textContent.trim() === label && back.getBoundingClientRect().width > 0;
          if (await messenger.runtime.sendMessage({ type: "history.list" }) != null) {
            throw new Error("Review tab obtained settings-only operation history");
          }
          if (document.documentElement.lang !== "en" || el("reject").textContent !== "Reject" ||
              !linksToSettings("Back to settings") ||
              /[\u4e00-\u9fff]/.test(el("title").textContent + el("notice").textContent)) {
            throw new Error("Review did not inherit the selected language");
          }
          const approvalBlocked = el("approve").disabled;
          el("language").click();
          if (el("reject").textContent !== "拒绝" || !linksToSettings("返回设置") || el("operation").textContent !== operationId ||
              el("approve").disabled !== approvalBlocked) throw new Error("Changing language affected a review");
          if (kind === "delete" || kind === "emptyTrash") {
            if (kind === "emptyTrash" && (item.messages.length !== Math.min(20, item.total) ||
                !document.getElementById("title").textContent.includes(item.total + " 封"))) {
              throw new Error("Trash review count or preview mismatch");
            }
            const check = document.getElementById("confirm-delete");
            const warning = document.getElementById("delete-warning");
            if (!check || check.disabled || check.checked || !warning || warning.hidden ||
                !document.getElementById("approve").disabled) {
              throw new Error("Expected an unchecked permanent deletion warning and disabled approval");
            }
            check.click();
            if (check.checked || !document.getElementById("approve").disabled) {
              throw new Error("A synthetic click must not enable irreversible actions");
            }
          }
          el("language").click();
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
  let settingsOpened = 0;
  let reviewer: ServerWebSocket<unknown> | undefined;
  function checkError() {
    if (state.startsWith("error:")) throw new Error(state);
  }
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
        if (String(data) === "standalone") { settingsOpened++; return; }
        state = String(data);
        if (state === "paired") ws.subscribe("options");
        if (state === "review") reviewer = ws;
      },
    },
  });
  return {
    url: `ws://127.0.0.1:${server.port}${path}`,
    checkError,
    ready(expected: "seeded" | "delivered" | "offline" | "paired" | "review" | "direct" | "restore" |
      "auto-mark" | "ask-mark" | `submitted:${string}`) {
      checkError();
      return state === expected && (expected !== "paired" || settingsOpened > 0);
    },
    backToSettings() {
      assert(reviewer, "Expected a review page");
      const before = settingsOpened;
      reviewer.send("back-to-settings");
      return () => {
        checkError();
        return settingsOpened > before;
      };
    },
    decide(operationId: string, kind: string, decision: "approve" | "reject") {
      assert(reviewer, "Expected an open review page");
      reviewer.send(JSON.stringify({ operationId, kind, decision }));
    },
    toggleReview: (mode: "direct" | "restore" | "auto-mark" | "ask-mark") => server.publish("options", mode),
    disconnect: () => server.publish("options", "disconnect"),
    stop: () => server.stop(true),
  };
}
