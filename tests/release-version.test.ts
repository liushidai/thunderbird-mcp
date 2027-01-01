import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyReleaseTag } from "../scripts/release-version";

test("a stable release tag updates every build manifest without changing other fields", () => {
  const root = mkdtempSync(join(tmpdir(), "thunder-mcp-version-"));
  const manifests = ["package.json", "packages/extension/manifest.json",
    ...["extension", "protocol", "server"].map(pkg => `packages/${pkg}/package.json`)];
  try {
    for (const path of manifests) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), JSON.stringify({ name: path, version: "1.0.0" }));
    }
    for (const tag of ["", "main", "1.2.3", "v1.02.3", "v1.2", "v1.2.3-rc.1", "v1.2.3+test"]) {
      expect(() => applyReleaseTag(root, tag)).toThrow("Expected a release tag");
    }
    const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));
    expect(read("package.json").version).toBe("1.0.0");
    applyReleaseTag(root, "v12.0.34");
    for (const path of manifests) expect(read(path)).toEqual({ name: path, version: "12.0.34" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
