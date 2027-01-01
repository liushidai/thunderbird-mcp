import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Run in a disposable checkout before starting the build. The EXE and the
// extension import different package manifests at compile time.
export function applyReleaseTag(root: string, tag: string) {
  if (!/^v(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(tag) || tag.length > 33) {
    throw new Error("Expected a release tag like v1.2.3");
  }
  const version = tag.slice(1);
  for (const file of [
    "package.json",
    "packages/server/package.json",
    "packages/protocol/package.json",
    "packages/extension/package.json",
    "packages/extension/manifest.json",
  ]) {
    const path = join(root, file);
    const data = JSON.parse(readFileSync(path, "utf8"));
    data.version = version;
    writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  }
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const mise = Bun.TOML.parse(readFileSync(join(root, "mise.toml"), "utf8")) as { tools?: { bun?: string } };
  if (mise.tools?.bun !== Bun.version) throw new Error("Bun version does not match mise.toml");
  applyReleaseTag(root, Bun.argv[2] ?? "");
}
