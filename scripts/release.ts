import { join } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { strToU8, zipSync } from "fflate";
import { version } from "../package.json";

if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("请在 Windows x64 上构建 Windows 发行版。");
}
const dir = join(import.meta.dir, "../dist");
const base = "Thunder-MCP-" + version + "-Windows-x64";
const release = join(dir, base);
const xpi = "thunder-mcp-" + version + ".xpi";
await mkdir(release, { recursive: true });
const processBuild = Bun.spawn([
  process.execPath, "build", "scripts/windows.ts", "--compile",
  "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
  "--outfile", join(release, "thunder-mcp.exe"),
], { stdout: "inherit", stderr: "inherit" });
if (await processBuild.exited !== 0) throw new Error("Windows 编译失败");
const launch = (command: string) => strToU8([
  "@echo off", "setlocal", "chcp 65001 >nul", '"%~dp0thunder-mcp.exe" ' + command,
  'set "rc=%errorlevel%"', "pause", "exit /b %rc%", "",
].join("\r\n"));
const files: Record<string, Uint8Array> = {
  "thunder-mcp.exe": await readFile(join(release, "thunder-mcp.exe")),
  [xpi]: await readFile(join(dir, xpi)),
  "Install.cmd": launch("install"), "Uninstall.cmd": launch("uninstall"),
  "README.md": await readFile("README.md"),
  "CHANGELOG.md": await readFile("CHANGELOG.md"),
};
const digest = (data: Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
const checksums = Object.entries(files).map(([name, data]) => digest(data) + "  " + name);
files["SHA256SUMS.txt"] = strToU8(checksums.join("\n") + "\n");
for (const [name, data] of Object.entries(files)) {
  if (name !== "thunder-mcp.exe") await writeFile(join(release, name), data);
}
const zip = zipSync(files, { level: 6 });
await writeFile(join(dir, base + ".zip"), zip);

// Only project source and reproducible build inputs belong in the source distribution.
const sourceName = "Thunder-MCP-" + version + "-source.zip";
const sources: Record<string, Uint8Array> = {};
for (const file of [
  ".editorconfig", ".gitignore", "README.md", "CHANGELOG.md", "docs/architecture.md",
  "package.json", "tsconfig.json", "tsconfig.base.json", "mise.toml", "bun.lock",
  "packages/extension/manifest.json", ".github/workflows/release.yml",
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
const sourceZip = zipSync(sources, { mtime: new Date(2000, 0, 1) });
await writeFile(join(dir, sourceName), sourceZip);
await writeFile(join(dir, "SHA256SUMS.txt"), [
  digest(zip) + "  " + base + ".zip", digest(files[xpi]!) + "  " + xpi,
  digest(sourceZip) + "  " + sourceName, "",
].join("\n"));
console.log(join(dir, base + ".zip"));
