import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { version } from "../package.json";
import { configDir, setup } from "../packages/server/src/config";

async function digest(path: string) {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

// This entry point is compiled into the distributed Windows executable.
async function run() {
  const command = process.argv[2] ?? "serve";
  if (command === "--version") return console.log(version);
  if (command === "serve") {
    await import("../packages/server/src/main");
    return;
  }
  if (command !== "install" && command !== "uninstall") {
    throw new Error("用法  thunder-mcp.exe [install | serve | uninstall | --version]");
  }
  const source = dirname(process.execPath);
  const folder = resolve(configDir(), "app-" + version);
  if (folder.toLowerCase() === source.toLowerCase()) throw new Error("请从解压后的原始发布包执行安装或卸载。");
  const xpi = "thunder-mcp-" + version + ".xpi";
  const names = ["thunder-mcp.exe", xpi];
  if (existsSync(folder) && (lstatSync(folder).isSymbolicLink() || !lstatSync(folder).isDirectory())) {
    throw new Error("目标目录无效。");
  }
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
    for (const name of names) {
      const path = join(folder, name);
      if (existsSync(path)) unlinkSync(path);
    }
    if (existsSync(folder) && !readdirSync(folder).length) rmdirSync(folder);
    console.log("已移除本版本程序。保留配置及下载文件。请另外在 Thunderbird 中移除扩展。");
    return;
  }
  const { path } = setup();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const name of names) {
    const target = join(folder, name);
    if (!existsSync(target)) copyFileSync(join(source, name), target, constants.COPYFILE_EXCL);
  }
  console.log("已安装 Thunder MCP " + version);
  console.log("1. 启动本地服务并保持窗口打开\n" + join(folder, names[0]!));
  console.log("2. 在 Thunderbird 中从文件安装扩展\n" + join(folder, xpi));
  console.log("3. 用私有配置中的 pairingKey 在扩展设置页配对，token 仅供 MCP 客户端使用\n" + path);
}

try { await run(); } catch (err) {
  console.error(err instanceof Error ? err.message : "操作失败");
  process.exitCode = 1;
}
