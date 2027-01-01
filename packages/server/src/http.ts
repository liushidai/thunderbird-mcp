import { authorized, isExtensionOrigin, OriginPin } from "./auth";
import { Access } from "./access";
import { BridgeConnection, type Bridge, type BridgeTiming, type SocketData } from "./bridge/connection";
import { createHandler } from "./mcp/register";
import { serverConfigSchema, type Config } from "./config";
import { MAX_FRAME_BYTES, changesAccess, MailError } from "@thunder-mcp/protocol";
import { dirname, join } from "node:path";

interface Options extends Config {
  configFile?: string;
  downloadDir?: string;
  pinFile?: string;
  timing?: BridgeTiming;
}

export function startServer(options: Options) {
  const { configFile, pinFile, timing, downloadDir, ...raw } = options;
  const config = serverConfigSchema.safeParse(raw);
  if (!config.success) throw new Error("无效的端口或本地凭据。");
  const { pairingKey, port } = config.data;
  const downloads = downloadDir ?? (configFile ? join(dirname(configFile), "downloads") : "");
  const access = new Access(config.data, configFile);
  const closing = new Set<Promise<void>>();
  let handlers = new Map<string, ReturnType<typeof createHandler>>();
  function retire() {
    const previous = handlers;
    handlers = new Map();
    for (const handler of previous.values()) {
      const task = Promise.resolve().then(() => handler.close()).catch(() => {});
      closing.add(task);
      void task.finally(() => closing.delete(task));
    }
  }
  const bridge = new BridgeConnection(pairingKey, new OriginPin(pinFile), timing, command => {
    const result = access.execute(command);
    if (result.ok && changesAccess(command)) retire();
    return result;
  });

  async function mcp(request: Request) {
    if (!access.enabled) return new Response(null, { status: 403 });
    const client = access.enabledClients.find(entry => authorized(request, entry.token));
    if (!client) return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });

    // A request can outlive its token while the SDK reads a body or streams
    // attachment chunks. Old handlers must never use the replacement gateway.
    const generation = handlers;
    const { clientId, accountIds, allowChanges } = client;
    let handler = generation.get(clientId);
    if (!handler) {
      const view: Bridge = {
        status: () => bridge.status(),
        request(message, signal) {
          if (generation !== handlers || (!downloads && message.method === "attachments.chunk")) {
            throw new MailError("FORBIDDEN");
          }
          return bridge.request(message, signal);
        },
      };
      handler = createHandler(view, { clientId, accountIds }, allowChanges === true, downloads);
      generation.set(clientId, handler);
    }
    const response = await handler.fetch(request);
    if (generation === handlers) return response;
    void response.body?.cancel().catch(() => {});
    return new Response(null, { status: 403 });
  }

  const server = Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port,
    development: false,
    maxRequestBodySize: 64 * 1024,
    fetch(request, listener) {
      const url = new URL(request.url);
      const host = "127.0.0.1:" + listener.port;
      if (request.headers.get("host") !== host || url.host !== host || url.search) {
        return new Response(null, { status: 403 });
      }
      const origin = request.headers.get("origin");
      if (url.pathname === "/mcp") {
        if (origin !== null) return new Response(null, { status: 403 });
        listener.timeout(request, 60);
        return mcp(request);
      }
      if (url.pathname === "/bridge") {
        if (!isExtensionOrigin(origin)) return new Response(null, { status: 403 });
        if (request.method === "GET" && listener.upgrade(request, { data: { origin, phase: "new" } })) return;
        return new Response(null, { status: 400 });
      }
      return new Response(null, { status: 404 });
    },
    websocket: {
      maxPayloadLength: MAX_FRAME_BYTES,
      open: (ws) => bridge.open(ws),
      message: (ws, message) => bridge.message(ws, message),
      close: (ws) => bridge.close(ws),
    },
    error: () => new Response(null, { status: 500 }),
  });
  return {
    port: server.port!,
    status: () => bridge.status(),
    async stop() {
      await server.stop(true);
      retire();
      await Promise.all(closing);
    },
  };
}
