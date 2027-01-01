import { lstatSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { NATIVE_HOST } from "@thunder-mcp/protocol";
import { version } from "../package.json";
import manifest from "../packages/extension/manifest.json";
import { defaultNativeManifestPath, type NativeHost } from "./native-registration";

export function helperConfig(root: string, name = NATIVE_HOST, home?: string): NativeHost {
  const folder = resolve(root, "native-" + version);
  return {
    name, extensionId: manifest.browser_specific_settings.gecko.id,
    executable: join(folder, process.platform === "win32" ? "thunder-mcp-pairing.exe" : "thunder-mcp-pairing"),
    manifestPath: defaultNativeManifestPath(name, folder, process.platform, home),
  };
}

// The Windows bundle already includes the host in its main executable.
// Source installs use a standalone binary, independent of Thunderbird's PATH.
export function compileHelper(host: NativeHost) {
  const folder = dirname(host.executable);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const target = lstatSync(host.executable, { throwIfNoEntry: false });
  if (!lstatSync(folder).isDirectory() || target && !target.isFile()) throw new Error("配对助手安装路径无效。");
  const build = Bun.spawnSync([process.execPath, "build", join(import.meta.dir, "pairing.ts"),
    "--compile", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", "--outfile", host.executable],
    { stdout: "inherit", stderr: "inherit" });
  if (build.exitCode !== 0) throw new Error("配对助手编译失败。");
}
