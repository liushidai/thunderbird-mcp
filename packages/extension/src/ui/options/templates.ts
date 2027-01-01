export function connectionTemplate(format: string, port: number, clientId: string) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-zA-Z0-9_-]{1,64}$/.test(clientId)) {
    throw new Error("无效的接入参数");
  }
  const url = "http://127.0.0.1:" + port + "/mcp";
  // Keep per-client variables distinct on Windows, even for names like a-b and a_b.
  const suffix = clientId.toUpperCase().replaceAll("_", "_U").replaceAll("-", "_D");
  const variable = "THUNDER_MCP_TOKEN" + (clientId === "default" ? "" : "_" + suffix);
  const env = "请在运行该客户端的环境中设置 " + variable + "，值为所选客户端的原始令牌。";
  const json = (settings: object) => JSON.stringify({ mcpServers: { thunder_mcp: settings } }, null, 2);
  switch (format) {
    case "codex":
      return { hint: env + "复制命令到本机终端运行。",
        text: "codex mcp add thunder_mcp --url " + url + " --bearer-token-env-var " + variable };
    case "opencode":
      return { hint: env + "复制命令到 PowerShell 或兼容单引号的终端运行。",
        text: "opencode mcp add thunder_mcp --url " + url + " --header 'Authorization=Bearer {env:" + variable + "}'" };
    case "dsh":
      return { hint: "也可在 Connectors 中添加 Remote 服务。下方为 cordis.patch.yml 片段，请将令牌保存为凭据 " + variable + "。",
        text: ["- insert:", "    - id: mcp-server-thunder_mcp", "      name: '@deepseek-ai/dsh-mcp-manager/server'",
          "      config:", "        serverName: thunder_mcp", "        transport: streamable-http",
          "        url: " + url, "        headers:", "          Authorization: 'Bearer ${credential:" + variable + "}'"].join("\n") };
    case "cursor":
      return { hint: env + "合并到 Cursor 的 mcp.json。", text: json({
        url, headers: { Authorization: "Bearer ${env:" + variable + "}" },
      }) };
    case "vscode":
      return { hint: env + "合并到 Copilot Global 的 mcp-config.json。", text: json({
        type: "http", url, headers: { Authorization: "Bearer ${" + variable + "}" }, tools: ["*"],
      }) };
    default:
      return { hint: "模板只包含占位符。按客户端的格式配置凭据，保留原有的其他服务。", text: json({
        type: "http", url, headers: { Authorization: "Bearer <TOKEN>" },
      }) };
  }
}

export function readPairingFile(text: string) {
  const { port, pairingKey } = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
      typeof pairingKey !== "string" || !/^[0-9a-f]{64}$/.test(pairingKey)) {
    throw new Error("无效的配对信息");
  }
  return { port: port as number, pairingKey };
}
