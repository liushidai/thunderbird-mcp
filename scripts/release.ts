import { join } from "node:path";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { strToU8, zipSync } from "fflate";
import { version } from "../package.json";

const targets: Partial<Record<NodeJS.Platform, { name: string; architectures: string[] }>> = {
  win32: { name: "Windows", architectures: ["x64"] },
  darwin: { name: "macOS", architectures: ["x64", "arm64"] },
  linux: { name: "Linux", architectures: ["x64", "arm64"] },
};
const target = targets[process.platform];
const windows = process.platform === "win32";
if (!target?.architectures.includes(process.arch)) {
  throw new Error("不支持当前平台或架构。");
}
const family = windows ? "windows" : "unix";
if (Bun.argv[2] && Bun.argv[2] !== family) {
  throw new Error("请在目标系统上运行 bun run release:" + family);
}
const dir = join(import.meta.dir, "../dist");
const base = `Thunder-MCP-${version}-${target.name}-${process.arch}`;
const release = join(dir, base);
const bin = windows ? "thunder-mcp.exe" : "thunder-mcp";
const xpi = "thunder-mcp-" + version + ".xpi";
const addon = await readFile(join(dir, xpi));
await mkdir(release, { recursive: true });
const processBuild = Bun.spawn([
  process.execPath, "build", "scripts/desktop.ts", "--compile",
  "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
  "--outfile", join(release, bin),
], { stdout: "inherit", stderr: "inherit" });
if (await processBuild.exited !== 0) throw new Error(target.name + " 编译失败");
const launch = (command: "install" | "uninstall") => strToU8(windows ? [
  "@echo off", "setlocal", "chcp 65001 >nul", '"%~dp0thunder-mcp.exe" ' + command,
  'set "rc=%errorlevel%"', "pause", "exit /b %rc%", "",
].join("\r\n") : [
  "#!/bin/sh", "set -eu", 'CDPATH="" cd -P "$(dirname "$0")"',
  "exec ./thunder-mcp " + command, "",
].join("\n"));
const docs: Record<string, Uint8Array> = {};
for (const stem of ["README", "CHANGELOG", "docs/architecture"]) {
  for (const suffix of [".md", ".en.md"]) {
    const path = stem + suffix;
    docs[path] = await readFile(path);
  }
}
const files: Record<string, Uint8Array> = {
  [bin]: await readFile(join(release, bin)),
  [xpi]: addon,
  [windows ? "Install.cmd" : "Install.sh"]: launch("install"),
  [windows ? "Uninstall.cmd" : "Uninstall.sh"]: launch("uninstall"),
  ...docs,
};
const digest = (data: Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
const checksums = Object.entries(files).map(([name, data]) => digest(data) + "  " + name);
files["SHA256SUMS.txt"] = strToU8(checksums.join("\n") + "\n");
await mkdir(join(release, "docs"), { recursive: true });
for (const [name, data] of Object.entries(files)) {
  const path = join(release, name);
  if (name !== bin) await writeFile(path, data);
  if (!windows) await chmod(path, name === bin || name.endsWith(".sh") ? 0o755 : 0o644);
}
const archive = base + (windows ? ".zip" : ".tar.gz");
if (windows) {
  await writeFile(join(dir, archive), zipSync(files, { level: 6 }));
} else {
  // Keep Unix executable bits and archive only the files listed above, even on a rebuild.
  const tar = Bun.spawn(["tar", "-czf", archive, ...Object.keys(files).map(name => base + "/" + name)], {
    cwd: dir, env: { ...process.env, COPYFILE_DISABLE: "1" }, stdout: "inherit", stderr: "inherit",
  });
  if (await tar.exited !== 0) throw new Error("无法生成 " + archive);
}

// The Windows job publishes the common extension and source archive just once.
const sums = [digest(await readFile(join(dir, archive))) + "  " + archive];
if (windows) {
  const sourceName = "Thunder-MCP-" + version + "-source.zip";
  const sourceZip = await buildSources();
  await writeFile(join(dir, sourceName), sourceZip);
  sums.push(digest(addon) + "  " + xpi, digest(sourceZip) + "  " + sourceName);
}
await writeFile(join(dir, "SHA256SUMS.txt"), sums.join("\n") + "\n");
console.log(join(dir, archive));

// Only project source and reproducible build inputs belong in the source distribution.
async function buildSources() {
  const sources: Record<string, Uint8Array> = { ...docs };
  for (const file of [
    ".editorconfig", ".gitignore",
    "package.json", "tsconfig.json", "tsconfig.base.json", "mise.toml", "bun.lock",
    "packages/extension/manifest.json", ".github/workflows/release.yml",
    "packages/extension/_locales/zh_CN/messages.json", "packages/extension/_locales/en/messages.json",
  ]) sources[file] = await readFile(file);
  for (const pkg of ["server", "protocol", "extension"]) {
    for (const file of ["package.json", "tsconfig.json"]) {
      const path = "packages/" + pkg + "/" + file;
      sources[path] = await readFile(path);
    }
  }
  for (const root of ["scripts", "tests", "packages/extension/tests", "packages/extension/src",
    "packages/protocol/src", "packages/server/src"]) {
    for (const name of new Bun.Glob("**/*.{ts,html,css}").scanSync({ cwd: root, onlyFiles: true })) {
      const path = root + "/" + name.replaceAll("\\", "/");
      sources[path] = await readFile(path);
    }
  }
  return zipSync(sources, { mtime: new Date(2000, 0, 1) });
}
