import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zipSync } from "fflate";
import manifest from "../packages/extension/manifest.json";
import { version } from "../package.json";
import { version as serverVersion } from "../packages/server/package.json";
import { version as addonVersion } from "../packages/extension/package.json";
import { version as protocolVersion } from "../packages/protocol/package.json";

if ([serverVersion, addonVersion, protocolVersion, manifest.version].some(v => v !== version)) {
  throw new Error("清单、子包和工作区版本不一致");
}
const root = join(import.meta.dir, "../packages/extension");
const dist = join(import.meta.dir, "../dist");
const files: Record<string, Uint8Array> = {};

// A fixed allow-list keeps secrets, test fixtures and old build files out of the XPI.
for (const [source, target] of [
  ["src/background.ts", "background.js"],
  ["src/ui/options/index.ts", "options/index.js"],
  ["src/ui/review/index.ts", "review/index.js"],
] as const) {
  const build = await Bun.build({
    entrypoints: [join(root, source)],
    format: "iife",
    target: "browser",
    minify: false,
    throw: true,
  });
  if (build.outputs.length !== 1) throw new Error("生成扩展脚本失败 " + source);
  files[target] = new Uint8Array(await build.outputs[0]!.arrayBuffer());
}
files["manifest.json"] = await readFile(join(root, "manifest.json"));
for (const locale of ["zh_CN", "en"]) {
  const path = "_locales/" + locale + "/messages.json";
  files[path] = await readFile(join(root, path));
}
for (const name of ["index.html", "style.css"]) {
  files["options/" + name] = await readFile(join(root, "src/ui/options", name));
  files["review/" + name] = await readFile(join(root, "src/ui/review", name));
}
files["options/confirmation.css"] = await readFile(join(root, "src/ui/options/confirmation.css"));
const xpi = zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) });
await mkdir(dist, { recursive: true });
const path = join(dist, "thunder-mcp-" + version + ".xpi");
await writeFile(path, xpi);
console.log(path);
