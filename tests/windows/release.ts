// Run the actual installer and compiled server with isolated data and a random loopback port.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname, posix } from "node:path";
import { tmpdir } from "node:os";
import { unzipSync } from "fflate";
import { version } from "../../package.json";
import { loadConfig } from "../../packages/server/src/config";
import { postMcp, parseMcpResponse } from "../mcp";

const base = realpathSync(tmpdir());
const temp = mkdtempSync(join(base, "thunder-mcp-release-"));
const home = join(temp, "user");
const bundle = join(temp, "bundle");
const app = join(home, "app-" + version);
const pkg = "Thunder-MCP-" + version + "-Windows-x64.zip";
const bin = "thunder-mcp.exe";
const env = { ...process.env, THUNDER_MCP_HOME: home };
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
  assert.equal(JSON.parse(new TextDecoder().decode(unzipSync(addon)["manifest.json"])).version, version);
  const tree = unzipSync(sources);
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
  } finally {
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
  }
  run("uninstall");
  assert(!existsSync(join(app, bin)) && !existsSync(join(app, xpi)));
  assert(config.token === loadConfig(home).token);
  console.log("Windows release verified: checksums, clean install, reinstall, MCP status, uninstall and config preservation.");
} finally {
  assert(dirname(temp) === base && realpathSync(temp) === temp);
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
