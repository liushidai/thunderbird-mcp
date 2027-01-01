import { setup } from "../packages/server/src/config";

try {
  const { path, created } = setup();
  console.log(created ? "已生成 Thunder MCP 私有配置" : "已有私有配置，保留原有密钥");
  console.log(path);
  console.log("仅将 pairingKey 填入 Thunderbird 扩展。将 token 放入 MCP 客户端的 THUNDER_MCP_TOKEN 环境变量。");
} catch (err) {
  console.error(err instanceof Error ? err.message : "初始化失败");
  process.exitCode = 1;
}
