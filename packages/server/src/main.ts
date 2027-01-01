import { join } from "node:path";
import { configDir, loadConfig } from "./config";
import { startServer } from "./http";

try {
  const dir = configDir();
  const server = startServer({
    ...loadConfig(dir), configFile: join(dir, "config.json"), pinFile: join(dir, "extension.origin"),
  });
  console.log("Thunder MCP 已启动 http://127.0.0.1:" + server.port + "/mcp");
  const stop = async () => {
    await server.stop();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
    console.error("本地端口已被占用，请检查是否已有 Thunder MCP 实例在运行。");
  } else {
    console.error(err instanceof Error ? err.message : "Thunder MCP 启动失败");
  }
  process.exitCode = 1;
}
