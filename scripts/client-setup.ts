import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { clientIdSchema, extensionOriginPattern } from "@thunder-mcp/protocol";
import { version } from "../package.json";
import { Access } from "../packages/server/src/access";
import { loadConfig, type Config } from "../packages/server/src/config";
import { runStdio } from "../packages/server/src/stdio";
import { probe } from "./native-host";

// A local selector, never an HTTP credential. Bind to this exact token so a
// reset or a new client with the same name cannot revive an old configuration.
function selector(client: { clientId: string; token: string }) {
  return createHash("sha256").update("thunder-mcp:stdio:v1\0" + client.clientId + "\0" + client.token)
    .digest("hex").slice(0, 32);
}

export function clientEntry(config: Config, executable: string, id: string) {
  const client = new Access(config).enabledClients.find(c => c.clientId === id);
  if (!client || !clientIdSchema.safeParse(id).success) throw new Error("客户端不存在或令牌已禁用。");
  return { command: executable, args: ["stdio", selector(client)] };
}

export function resolveClient(config: Config, ref: string) {
  const client = new Access(config).enabledClients.find(c => selector(c) === ref);
  if (!client) throw new Error("客户端已失效或令牌已禁用。");
  return client;
}

// Both the Windows installer and source installs register a versioned helper.
// Never take a config directory, URL, token or shell fragment from the MCP entry.
export async function runClientCommand() {
  const [command, arg, ...extra] = process.argv.slice(2);
  try {
    const executable = process.execPath;
    const folder = dirname(executable);
    if (!["app-" + version, "native-" + version].includes(basename(folder)) || !arg || extra.length) {
      throw new Error();
    }
    const dir = dirname(folder);
    const config = loadConfig(dir);
    if (command === "mcp-config") {
      console.log(JSON.stringify(clientEntry(config, executable, arg)));
      return;
    }
    if (command !== "stdio" || config.mcpEnabled === false) throw new Error();
    const { token } = resolveClient(config, arg);
    const origin = readFileSync(join(dir, "extension.origin"), "utf8").trim();
    if (!extensionOriginPattern.test(origin)) throw new Error();
    // The helper only verifies the server challenge. It never authenticates
    // as Thunderbird, claims a profile or opens a second mail session.
    const hello = { origin, extensionVersion: version, thunderbirdVersion: "0.0" };
    await runStdio(config.port, token, async () => await probe(hello, config.port, config.pairingKey) === "ready");
  } catch {
    console.error("Thunder MCP 无法接入。请检查本机安装、配对和令牌是否启用，令牌重置后需重新配置。");
    process.exitCode = 1;
  }
}
