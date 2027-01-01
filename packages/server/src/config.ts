import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PORT, nonce, pairingKeySchema, clientIdSchema, accountScopeSchema } from "@thunder-mcp/protocol";
import { z } from "zod";

const portSchema = z.int().min(1024).max(65535);
export const serverConfigSchema = z.strictObject({
  port: z.union([portSchema, z.literal(0)]),
  token: pairingKeySchema,
  tokenEnabled: z.boolean().optional(),
  pairingKey: pairingKeySchema,
  mcpEnabled: z.boolean().optional(),
  accountIds: accountScopeSchema.optional(),
  allowChanges: z.boolean().optional(),
  clients: z.array(z.strictObject({
    clientId: clientIdSchema, token: pairingKeySchema, accountIds: accountScopeSchema,
    tokenEnabled: z.boolean().optional(),
    allowChanges: z.boolean().optional(),
  })).max(32).optional(),
}).refine(({ token, pairingKey, clients = [] }) =>
  new Set([token, pairingKey, ...clients.map((c) => c.token)]).size === clients.length + 2 &&
  // Download folders on Windows are case-insensitive, even when token scopes differ.
  new Set(["default", ...clients.map((c) => c.clientId.toLowerCase())]).size === clients.length + 1);

// Only the in-process API accepts zero, so tests can bind an ephemeral port.
const configSchema = serverConfigSchema.refine(({ port }) => port !== 0);
export type Config = z.infer<typeof serverConfigSchema>;

export function configDir() {
  return process.env.THUNDER_MCP_HOME || (process.platform === "win32" && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, "ThunderMCP")
    : join(homedir(), ".config", "thunder-mcp"));
}

export function setup(dir = configDir()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "config.json");
  const config: Config = { port: DEFAULT_PORT, token: nonce(), pairingKey: nonce() };
  try {
    writeFileSync(path, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return { path, created: true };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    loadConfig(dir);
    return { path, created: false };
  }
}

export function loadConfig(dir = configDir()): Config {
  const path = join(dir, "config.json");
  try {
    const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
    return configSchema.parse(JSON.parse(text));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("请先执行 bun run setup 生成本地配置。");
    }
    // Parsing errors can contain fragments of private credentials.
    throw new Error("无法读取有效的 Thunder MCP 配置，请检查 " + path);
  }
}

// Capture the exact bytes at startup. Cooperative writers use the same lock;
// compare again immediately before the atomic replacement to catch editor saves.
export function configWriter(file: string, initial: Config) {
  let snapshot: Buffer;
  let diskPort: number;
  try {
    if (!lstatSync(file).isFile()) throw new Error();
    snapshot = readFileSync(file);
    const disk = configSchema.parse(JSON.parse(snapshot.toString("utf8").replace(/^\uFEFF/, "")));
    diskPort = disk.port;
    // A test listener may be bound to an ephemeral port. Never persist that override.
    if (!isDeepStrictEqual(disk, { ...initial, port: initial.port || diskPort })) throw new Error();
  } catch {
    throw new Error("本地配置与启动参数不一致或不可读取。");
  }

  return (next: Config) => {
    const bytes = Buffer.from(JSON.stringify({ ...next, port: diskPort }, null, 2) + "\n");
    const lock = file + ".lock";
    const temp = file + "." + crypto.randomUUID() + ".tmp";
    const fd = openSync(lock, "wx", 0o600);
    let created = false;
    try {
      const output = openSync(temp, "wx", 0o600);
      created = true;
      try { writeFileSync(output, bytes); } finally { closeSync(output); }
      if (!lstatSync(file).isFile() || !snapshot.equals(readFileSync(file))) throw new Error("配置已在外部更改");
      renameSync(temp, file);
      created = false;
      snapshot = bytes;
    } finally {
      // Cleanup failures must not undo a committed change in memory.
      if (created) try { unlinkSync(temp); } catch {}
      try { closeSync(fd); } catch {}
      try { unlinkSync(lock); } catch {}
    }
  };
}
