import { clientIdSchema, NATIVE_HOST } from "@thunder-mcp/protocol";

type Translate = (zh: string, en: string) => string;

export function setupPrompt(scope: "project" | "global", clientId: string, platform: string,
  t: Translate = zh => zh) {
  if (!clientIdSchema.safeParse(clientId).success) throw new Error(t("无效的客户端名称", "Invalid client name"));
  const windows = /^Win/i.test(platform);
  // Refer to the registered helper without copying a username, token or pairing key into chat.
  const location = windows ? "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\" + NATIVE_HOST
    : (/^Mac/i.test(platform) ? "~/Library/Mozilla/NativeMessagingHosts/" : "~/.mozilla/native-messaging-hosts/") +
      NATIVE_HOST + ".json";
  const manifest = windows ? t("从注册表 " + location + " 的默认值找到助手清单。",
    "Find the helper manifest via the default registry value at " + location + ". ")
    : t("打开本机助手清单 " + location + "。", "Open the local helper manifest at " + location + ". ");
  const args = "mcp-config " + clientId;
  const target = scope === "global"
    ? t("请在当前用户的全局 MCP 配置中添加 thunder_mcp，供所有项目使用，不改项目配置。",
      "Add thunder_mcp to this user’s global MCP settings for all projects. Leave project settings unchanged. ")
    : t("请只在当前项目添加 MCP 服务 thunder_mcp，不改全局配置。",
      "Add the thunder_mcp MCP server to the current project only. Leave global settings unchanged. ");
  return target + t("不支持该范围时请停止并说明。", "Stop if this scope is unsupported. ") + manifest + t(
    "用参数「" + args + "」运行清单中 path 指定的程序。按当前工具的格式合并返回的 stdio 配置，保留其他设置。不要读取令牌或提交配置。用 mail_status 验证连接。",
    "Run the executable in its path field with arguments “" + args + "”. Merge the returned stdio entry into this tool’s settings. " +
    "Preserve other entries, don’t read tokens or commit the config, and verify with mail_status.");
}

export function connectionTemplate(format: string, port: number, clientId: string,
  t: Translate = zh => zh) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !clientIdSchema.safeParse(clientId).success) {
    throw new Error(t("无效的接入参数", "Invalid connection settings"));
  }
  const url = "http://127.0.0.1:" + port + "/mcp";
  // Keep per-client variables distinct on Windows, even for names like a-b and a_b.
  const suffix = clientId.toUpperCase().replaceAll("_", "_U").replaceAll("-", "_D");
  const variable = "THUNDER_MCP_TOKEN" + (clientId === "default" ? "" : "_" + suffix);
  const env = t("将环境变量 " + variable + " 设为原始令牌。",
    "Set the " + variable + " environment variable to the raw token. ");
  const json = (settings: object) => JSON.stringify({ mcpServers: { thunder_mcp: settings } }, null, 2);
  switch (format) {
    case "codex":
      return { hint: env + t("在本机终端运行此命令。", "Run this command in a local terminal."),
        text: "codex mcp add thunder_mcp --url " + url + " --bearer-token-env-var " + variable };
    case "opencode":
      return { hint: env + t("在 PowerShell 或支持单引号的终端运行此命令。",
        "Run this in PowerShell or another shell that supports single quotes."),
        text: "opencode mcp add thunder_mcp --url " + url + " --header 'Authorization=Bearer {env:" + variable + "}'" };
    case "dsh":
      return { hint: t("将原始令牌存为凭据 " + variable + "，再将此片段加入 cordis.patch.yml。",
        "Save the raw token as a credential named " + variable + ". Add this snippet to cordis.patch.yml."),
        text: ["- insert:", "    - id: mcp-server-thunder_mcp", "      name: '@deepseek-ai/dsh-mcp-manager/server'",
          "      config:", "        serverName: thunder_mcp", "        transport: streamable-http",
          "        url: " + url, "        headers:", "          Authorization: 'Bearer ${credential:" + variable + "}'"].join("\n") };
    case "cursor":
      return { hint: env + t("将配置合并到 Cursor 的 mcp.json。", "Merge this into Cursor’s mcp.json."), text: json({
        url, headers: { Authorization: "Bearer ${env:" + variable + "}" },
      }) };
    case "vscode":
      return { hint: env + t("将配置合并到 Copilot Global 的 mcp-config.json。", "Merge this into Copilot Global’s mcp-config.json."), text: json({
        type: "http", url, headers: { Authorization: "Bearer ${" + variable + "}" }, tools: ["*"],
      }) };
    default:
      return { hint: t("将模板合并到客户端配置中。用原始令牌替换 <TOKEN>，保留 Bearer 和后面的空格。",
        "Merge this into your client’s configuration. Replace <TOKEN> with the raw token. Keep “Bearer” and the space after it."), text: json({
        type: "http", url, headers: { Authorization: "Bearer <TOKEN>" },
      }) };
  }
}

type TemplatePart = { kind: "key" | "value" | "variable" | "plain" | "command"; text: string };

// Only the formats generated above. Keep punctuation and whitespace verbatim
// so copying the rendered preview always yields the original snippet.
export function templateParts(text: string): TemplatePart[] {
  const token = /(?<command>^(?:codex|opencode) mcp add)|(?<key>--[a-z-]+|(?:"\w+"|\w+)(?=:(?:\s|$)))|http:\/\/\S+|"[^"\r\n]*"|'[^'\r\n]*'|\w[\w-]*/gm;
  const placeholder = /(<TOKEN>|\$?\{(?:env:|credential:)?THUNDER_MCP_TOKEN\w*\}|THUNDER_MCP_TOKEN\w*)/;
  const parts: TemplatePart[] = [];
  let offset = 0;
  for (const match of text.matchAll(token)) {
    if (offset < match.index) parts.push({ kind: "plain", text: text.slice(offset, match.index) });
    const kind = match.groups?.command ? "command" : match.groups?.key ? "key" : "value";
    // A quoted header may contain a placeholder between literal strings.
    for (const [i, part] of match[0].split(placeholder).entries()) {
      if (part) parts.push({ kind: i % 2 ? "variable" : kind, text: part });
    }
    offset = match.index + match[0].length;
  }
  if (offset < text.length) parts.push({ kind: "plain", text: text.slice(offset) });
  return parts;
}
