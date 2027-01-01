import {
  chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, unlinkSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { version } from "../package.json";
import { configDir, setup } from "../packages/server/src/config";
import { NATIVE_HOST } from "@thunder-mcp/protocol";
import manifest from "../packages/extension/manifest.json";
import { runNativeHost } from "./native-host";
import { runClientCommand } from "./client-setup";
import { defaultNativeManifestPath, registerNativeHost, unregisterNativeHost } from "./native-registration";

async function digest(path: string) {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

// Each platform ships one binary for installation, serving, native messaging and stdio.
async function run() {
  const command = process.argv[2] ?? "serve";
  if (isAbsolute(command) && command.endsWith(".json")) return runNativeHost();
  if (command === "--version") return console.log(version);
  if (command === "mcp-config" || command === "stdio") return runClientCommand();
  if (command === "serve") {
    await import("../packages/server/src/main");
    return;
  }
  const windows = process.platform === "win32";
  const binary = windows ? "thunder-mcp.exe" : "thunder-mcp";
  if (command !== "install" && command !== "uninstall") {
    throw new Error(`用法  ${binary} [install | serve | uninstall | --version | mcp-config <client> | stdio <ref>]`);
  }
  const source = dirname(process.execPath);
  const folder = resolve(configDir(), "app-" + version);
  if (existsSync(folder)) {
    if (!lstatSync(folder).isDirectory()) throw new Error("目标目录无效。");
    // Reject aliases of the installed directory, including symlinked parent paths.
    const canonical = (path: string) => windows ? realpathSync.native(path).toLowerCase() : realpathSync.native(path);
    if (canonical(folder) === canonical(source)) {
      throw new Error("请从解压后的原始发布包执行安装或卸载。");
    }
  }
  const xpi = "thunder-mcp-" + version + ".xpi";
  const names = [binary, xpi];
  // Installer verification must never change the user's real host registration.
  const testName = process.env.THUNDER_MCP_TEST_HOST;
  if (testName !== undefined && (!process.env.THUNDER_MCP_HOME ||
      !/^net\.thundermcp\.pairing\.test_[a-f0-9]{32}$/.test(testName))) throw new Error("无效的隔离测试目录或名称。");
  const name = testName ?? NATIVE_HOST;
  const testHome = testName && !windows ? process.env.HOME : undefined;
  if (testName && !windows && (!testHome || !isAbsolute(testHome))) throw new Error("请指定隔离测试的 HOME 目录。");
  const host = { name, executable: join(folder, binary), extensionId: manifest.browser_specific_settings.gecko.id,
    manifestPath: defaultNativeManifestPath(name, folder, process.platform, testHome) };
  // A different installation or a modified file must never be overwritten or removed.
  for (const name of names) {
    const target = join(folder, name);
    const original = join(source, name);
    if (!existsSync(original) || !lstatSync(original).isFile()) throw new Error("请完整解压发布包。");
    if (existsSync(target) && (!lstatSync(target).isFile() || await digest(target) !== await digest(original))) {
      throw new Error("目标文件已被修改，请先核对 " + target);
    }
  }
  if (command === "uninstall") {
    unregisterNativeHost(host);
    for (const name of names) {
      const path = join(folder, name);
      if (existsSync(path)) unlinkSync(path);
    }
    if (existsSync(folder) && !readdirSync(folder).length) rmdirSync(folder);
    console.log("已移除本版本程序。保留配置及下载文件。请另外在 Thunderbird 中移除扩展。");
    return;
  }
  setup();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const name of names) {
    const target = join(folder, name);
    if (!existsSync(target)) copyFileSync(join(source, name), target, constants.COPYFILE_EXCL);
  }
  if (!windows) chmodSync(host.executable, 0o700);
  registerNativeHost(host);
  console.log("已安装 Thunder MCP " + version);
  console.log("1. 启动本地服务并保持窗口打开\n" + host.executable);
  console.log("2. 在 Thunderbird 中从文件安装扩展\n" + join(folder, xpi));
  console.log("3. 扩展自动发现本机服务后，点击「允许配对」。连接后在「MCP 接入」中管理客户端和令牌。");
}

try { await run(); } catch (err) {
  console.error(err instanceof Error ? err.message : "操作失败");
  process.exitCode = 1;
}
