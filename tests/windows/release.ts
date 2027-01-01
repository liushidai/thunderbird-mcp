// Run the actual installer and compiled server with isolated data and a random loopback port.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname, isAbsolute, posix, toNamespacedPath } from "node:path";
import { tmpdir } from "node:os";
import { unzipSync } from "fflate";
import { version } from "../../package.json";
import manifestJson from "../../packages/extension/manifest.json";
import { NATIVE_HOST, nonce, PROTOCOL_VERSION } from "@thunder-mcp/protocol";
import { unregisterNativeHost } from "../../scripts/native-registration";
import { loadConfig } from "../../packages/server/src/config";
import { postMcp, parseMcpResponse } from "../mcp";

const base = realpathSync(tmpdir());
const temp = mkdtempSync(join(base, "thunder-mcp-release-"));
const home = join(temp, "user");
const bundle = join(temp, "bundle");
const app = join(home, "app-" + version);
const pkg = "Thunder-MCP-" + version + "-Windows-x64.zip";
const bin = "thunder-mcp.exe";
const name = NATIVE_HOST + ".test_" + crypto.randomUUID().replaceAll("-", "");
const host = { name, executable: join(app, bin), extensionId: manifestJson.browser_specific_settings.gecko.id,
  manifestPath: join(app, name + ".json") };
const env = { ...process.env, THUNDER_MCP_HOME: home, THUNDER_MCP_TEST_HOST: name };
function nativeMessage(request: object, options: { id?: string; size?: number; manifest?: string } = {}) {
  const { id = host.extensionId, size, manifest = host.manifestPath } = options;
  const body = Buffer.from(JSON.stringify(request));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(size ?? body.length);
  const child = Bun.spawnSync([host.executable, manifest, id], {
    cwd: temp, stdin: Buffer.concat([header, body]), timeout: 8_000,
  });
  assert.equal(child.stderr.length, 0);
  if (child.exitCode !== 0) {
    assert.equal(child.exitCode, 1);
    assert.equal(child.stdout.length, 0);
    return null;
  }
  assert.equal(child.stdout.readUInt32LE(), child.stdout.length - 4);
  return JSON.parse(child.stdout.subarray(4).toString());
}
const run = (cmd: string) => {
  const proc = Bun.spawnSync([join(bundle, bin), cmd], { cwd: temp, env, timeout: 30_000 });
  assert.equal(proc.exitCode, 0, proc.stderr.toString());
  return proc.stdout.toString();
};
const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
try {
  mkdirSync(bundle);
  const dist = join(import.meta.dir, "../../dist");
  const xpi = "thunder-mcp-" + version + ".xpi";
  const source = "Thunder-MCP-" + version + "-source.zip";
  const zipped = readFileSync(join(dist, pkg));
  const addon = readFileSync(join(dist, xpi));
  const sources = readFileSync(join(dist, source));
  assert.equal(readFileSync(join(dist, "SHA256SUMS.txt"), "utf8"),
    [hash(zipped) + "  " + pkg, hash(addon) + "  " + xpi, hash(sources) + "  " + source].join("\n") + "\n");
  const files = unzipSync(zipped);
  assert.equal(hash(files[xpi]!), hash(addon));
  const addonFiles = unzipSync(addon);
  const addonManifest = JSON.parse(new TextDecoder().decode(addonFiles["manifest.json"]));
  assert.equal(addonManifest.version, version);
  assert.equal(addonManifest.options_ui.open_in_tab, false);
  assert(addonFiles[addonManifest.options_ui.page]);
  const tree = unzipSync(sources);
  for (const locale of ["zh_CN", "en"]) {
    const path = "_locales/" + locale + "/messages.json";
    assert(addonFiles[path] && JSON.parse(new TextDecoder().decode(addonFiles[path])).extensionDescription.message);
    assert.deepEqual(tree["packages/extension/" + path], addonFiles[path]);
  }
  for (const path of ["package.json", "packages/server/package.json", "packages/protocol/package.json",
    "packages/extension/package.json", "packages/extension/manifest.json"]) {
    assert.equal(JSON.parse(new TextDecoder().decode(tree[path])).version, version, path);
  }
  const docs = ["README.md", "README.en.md", "CHANGELOG.md", "CHANGELOG.en.md",
    "docs/architecture.md", "docs/architecture.en.md"];
  assert.deepEqual(Object.keys(files).sort(),
    ["Install.cmd", "Uninstall.cmd", ...docs, "SHA256SUMS.txt", xpi, bin].sort());
  for (const path of docs) {
    assert.deepEqual(tree[path], files[path], path);
    const text = new TextDecoder().decode(files[path]);
    const otherLanguage = path.endsWith(".en.md")
      ? path.replace(/\.en\.md$/, ".md") : path.replace(/\.md$/, ".en.md");
    assert(text.includes("](" + posix.basename(otherLanguage) + ")"), path + " lacks a language switch");
    for (const [, target] of text.matchAll(/\]\(([^):#]+\.md)\)/g)) {
      assert(files[posix.join(posix.dirname(path), target!)], path + " links to missing " + target);
    }
  }
  mkdirSync(join(bundle, "docs"));
  const manifest = new TextDecoder().decode(files["SHA256SUMS.txt"]);
  for (const [name, bytes] of Object.entries(files)) {
    if (name !== "SHA256SUMS.txt") assert(manifest.includes(hash(bytes) + "  " + name));
    writeFileSync(join(bundle, name), bytes, { flag: "wx" });
  }
  assert.equal(run("--version").trim(), version);
  const first = run("install");
  const config = loadConfig(home);
  assert(!first.includes(config.pairingKey) && !first.includes(config.token));
  const registration = JSON.parse(readFileSync(host.manifestPath, "utf8"));
  assert.equal(registration.name, name);
  assert.equal(registration.path, host.executable);
  assert.deepEqual(registration.allowed_extensions, [host.extensionId]);
  run("install");
  assert(config.token === loadConfig(home).token, "Installer overwrote the token");
  assert.equal(hash(readFileSync(join(app, xpi))), hash(files[xpi]!));

  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  config.port = probe.port!;
  await probe.stop(true);
  writeFileSync(join(home, "config.json"), JSON.stringify(config));
  const proc = Bun.spawn([join(app, bin), "serve"], { cwd: temp, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  try {
    for (let i = 0; i < 100; i++) {
      if (proc.exitCode !== null) throw new Error(await new Response(proc.stderr).text());
      try {
        const res = await postMcp(config.port, config.token, { jsonrpc: "2.0", id: 1,
          method: "tools/call", params: { name: "mail_status", arguments: {} } });
        const status = parseMcpResponse(await res.text()).result.structuredContent;
        assert.equal(status.serverVersion, version);
        assert.equal(status.connected, false);
        assert.equal(status.capabilities.length, 19);
        assert(status.capabilities.includes("mail_delete_permanently_request"));
        assert(status.capabilities.includes("mail_empty_trash_request"));
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ConnectionRefused" &&
            (e as NodeJS.ErrnoException).code !== "ECONNREFUSED" || i === 99) throw e;
        await Bun.sleep(100);
      }
    }
    const discover = { type: "discover", version: PROTOCOL_VERSION, extensionVersion: version,
      thunderbirdVersion: "140.0", origin: "moz-extension://" + crypto.randomUUID() };
    assert.equal(nativeMessage(discover, { id: "other@example.invalid" }), null);
    assert.equal(nativeMessage(discover, { size: 4097 }), null);
    const ready = { state: "ready", port: config.port };
    assert.deepEqual(nativeMessage(discover), ready);

    // Exercise a Windows alias even on volumes without 8.3 names. A separate
    // copy of the same binary must still fail the executable identity check.
    const manifest = join(temp, name + ".json");
    writeFileSync(manifest, JSON.stringify({ ...registration, path: toNamespacedPath(host.executable) }), { flag: "wx" });
    assert.deepEqual(nativeMessage(discover, { manifest }), ready);
    writeFileSync(manifest, JSON.stringify({ ...registration, path: join(bundle, bin) }));
    assert.equal(nativeMessage(discover, { manifest }), null);
    const response = nativeMessage({ ...discover, type: "pair", port: config.port });
    assert(response?.state === "paired" && response.port === config.port && response.pairingKey === config.pairingKey);
    assert(!JSON.stringify(response).includes(config.token));
    assert(!existsSync(join(home, "extension.origin")));

    // Simulate a pinned profile in this disposable installation, then use the
    // same command and arguments the prompt asks an AI client to configure.
    writeFileSync(join(home, "extension.origin"), discover.origin, { flag: "wx" });
    const entry = Bun.spawnSync([registration.path, "mcp-config", "default"], { cwd: temp, env, timeout: 10_000 });
    assert.equal(entry.exitCode, 0, entry.stderr.toString());
    const json = entry.stdout.toString();
    assert(!json.includes(config.token) && !json.includes(config.pairingKey));
    const spec = JSON.parse(json);
    assert(isAbsolute(spec.command));
    assert.equal(realpathSync.native(spec.command), realpathSync.native(host.executable));
    assert.equal(spec.args[0], "stdio");
    assert.match(spec.args[1], /^[a-f0-9]{32}$/);
    const statusRequest = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mail_status", arguments: {} } };
    const check = () => Bun.spawnSync([spec.command, ...spec.args], {
      cwd: temp, env, timeout: 10_000, stdin: Buffer.from(JSON.stringify(statusRequest) + "\n"),
    });
    const status = check();
    assert.equal(status.exitCode, 0, status.stderr.toString());
    assert(!status.stdout.includes(config.token) && !status.stdout.includes(config.pairingKey));
    assert.equal(JSON.parse(status.stdout.toString()).result.structuredContent.serverVersion, version);
    try {
      // The helper must reject a disabled token even when the server has
      // not yet seen the file change. Re-enabling it preserves the binding.
      writeFileSync(join(home, "config.json"), JSON.stringify({ ...config, tokenEnabled: false }));
      const blocked = Bun.spawnSync([registration.path, "mcp-config", "default"], { cwd: temp, env, timeout: 10_000 });
      assert.equal(blocked.exitCode, 1);
      assert.equal(blocked.stdout.length, 0);
      const disabled = check();
      assert.equal(disabled.exitCode, 1);
      assert.equal(disabled.stdout.length, 0);
      writeFileSync(join(home, "config.json"), JSON.stringify(config));
      assert.equal(check().exitCode, 0);
      writeFileSync(join(home, "config.json"), JSON.stringify({ ...config, token: nonce() }));
      const invalid = check();
      assert.equal(invalid.exitCode, 1);
      assert.equal(invalid.stdout.length, 0);
    } finally {
      writeFileSync(join(home, "config.json"), JSON.stringify(config));
    }
  } finally {
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
  }
  run("uninstall");
  assert(!existsSync(host.manifestPath));
  assert(!existsSync(join(app, bin)) && !existsSync(join(app, xpi)));
  assert(config.token === loadConfig(home).token);
  console.log("Windows release verified: checksums, install, reinstall, MCP status, native pairing, stdio setup and revocation, uninstall and config preservation.");
} finally {
  if (existsSync(host.manifestPath)) unregisterNativeHost(host);
  assert(dirname(temp) === base && realpathSync(temp) === temp);
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
