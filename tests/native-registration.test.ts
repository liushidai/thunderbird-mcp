import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defaultNativeManifestPath, registerNativeHost, unregisterNativeHost, type NativeHost } from "../scripts/native-registration";

// All registration calls explicitly inject either this in-memory HKCU or null
// for Unix. No test touches system registry, a browser or any personal profile.
function isolated(run: (old: NativeHost, next: NativeHost, keys: ReturnType<typeof registry>) => void) {
  const root = realpathSync(tmpdir());
  const dir = mkdtempSync(join(root, "thunder-mcp-native-"));
  const name = "org.thunder_mcp.test_" + crypto.randomUUID().replaceAll("-", "");
  const extensionId = "{" + crypto.randomUUID() + "}";
  const version = (tag: string) => {
    const folder = join(dir, "安装目录 " + tag);
    mkdirSync(folder);
    const executable = join(folder, "pairing helper.exe");
    writeFileSync(executable, "test fixture");
    return { name, extensionId, executable, manifestPath: join(folder, name + ".json") };
  };
  try { run(version("v1"), version("v2"), registry(name)); } finally {
    if (dirname(dir) === root && realpathSync(dir) === dir) rmSync(dir, { recursive: true, force: true });
  }
}

function registry(name: string) {
  return {
    current: null as string | null,
    read(key: string) {
      expect(key).toBe(name);
      return this.current;
    },
    replace(key: string, previous: string | null, next: string | null) {
      expect(key).toBe(name);
      if (previous !== this.current) throw new Error("concurrent change");
      this.current = next;
    },
  };
}

test("Thunderbird per-user manifest locations are platform-specific", () => {
  const name = "org.test_" + crypto.randomUUID().replaceAll("-", "");
  const file = name + ".json";
  expect(defaultNativeManifestPath(name, "C:\\临时 dir", "win32")).toBe("C:\\临时 dir\\" + file);
  expect(defaultNativeManifestPath(name, "/unused", "darwin", "/sample")).toBe("/sample/Library/Mozilla/NativeMessagingHosts/" + file);
  expect(defaultNativeManifestPath(name, "/unused", "linux", "/sample")).toBe("/sample/.mozilla/native-messaging-hosts/" + file);
  expect(() => defaultNativeManifestPath("../invalid", "/unused")).toThrow();
});

test("Windows upgrade switches one host and uninstalling v1 preserves v2", () => {
  isolated((old, next, keys) => {
    registerNativeHost(old, keys);
    registerNativeHost(old, keys);
    expect(keys.current).toBe(old.manifestPath);
    registerNativeHost(next, keys);
    expect(keys.current).toBe(next.manifestPath);
    expect(unregisterNativeHost(old, keys)).toBe(false);
    expect(existsSync(old.manifestPath)).toBe(false);
    expect(keys.current).toBe(next.manifestPath);
    expect(JSON.parse(readFileSync(next.manifestPath, "utf8"))).toEqual({
      name: next.name, description: "Thunder MCP pairing helper", path: next.executable,
      type: "stdio", allowed_extensions: [next.extensionId],
    });
    expect(unregisterNativeHost(next, keys)).toBe(true);
    expect(keys.current).toBeNull();
    expect(existsSync(next.manifestPath)).toBe(false);
    expect(unregisterNativeHost(next, keys)).toBe(false);
  });
});

test("Unix shared manifest is replaced by upgrades and retained on obsolete uninstall", () => {
  isolated((old, next) => {
    old.manifestPath = join(dirname(old.manifestPath), "mock native hosts", old.name + ".json");
    next.manifestPath = old.manifestPath;
    registerNativeHost(old, null);
    registerNativeHost(next, null);
    expect(unregisterNativeHost(old, null)).toBe(false);
    expect(JSON.parse(readFileSync(next.manifestPath, "utf8")).path).toBe(next.executable);
    expect(unregisterNativeHost(next, null)).toBe(true);
    expect(existsSync(next.manifestPath)).toBe(false);
  });
});

test("foreign or modified manifests and unverified registrations remain untouched", () => {
  isolated((old, next, keys) => {
    registerNativeHost(old, keys);
    const data = JSON.parse(readFileSync(old.manifestPath, "utf8"));
    data.allowed_extensions.push("other@example.invalid");
    const modified = JSON.stringify(data, null, 2) + "\n";
    writeFileSync(old.manifestPath, modified);
    expect(() => registerNativeHost(next, keys)).toThrow();
    expect(() => registerNativeHost(old, keys)).toThrow();
    expect(() => unregisterNativeHost(old, keys)).toThrow();
    expect(keys.current).toBe(old.manifestPath);
    expect(readFileSync(old.manifestPath, "utf8")).toBe(modified);
    expect(existsSync(next.manifestPath)).toBe(false);
    keys.current = next.manifestPath + ".missing.json";
    expect(() => registerNativeHost(next, keys)).toThrow();
    expect(existsSync(next.manifestPath)).toBe(false);
  });
});

test("failed registry replacement restores the old working registration", () => {
  isolated((old, next, keys) => {
    registerNativeHost(old, keys);
    const saved = readFileSync(old.manifestPath, "utf8");
    keys.replace = () => { throw new Error("denied"); };
    expect(() => registerNativeHost(next, keys)).toThrow("denied");
    expect(() => unregisterNativeHost(old, keys)).toThrow("denied");
    expect(existsSync(next.manifestPath)).toBe(false);
    expect(keys.current).toBe(old.manifestPath);
    expect(readFileSync(old.manifestPath, "utf8")).toBe(saved);
  });
});

test("unsafe names, broad extension IDs and relative paths fail before registry access", () => {
  isolated((old, _, keys) => {
    keys.read = () => { throw new Error("unexpected registry access"); };
    for (const fields of [{ name: "org\\test" }, { extensionId: "*" }, { executable: "app.exe" }, { manifestPath: "file.json" }]) {
      expect(() => registerNativeHost({ ...old, ...fields }, keys)).toThrow(/无效/);
    }
    expect(existsSync(old.manifestPath)).toBe(false);
  });
});
