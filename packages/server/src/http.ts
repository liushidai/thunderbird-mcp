import { authorized, isExtensionOrigin, OriginPin } from "./auth";
import { Bridge, type BridgeTiming, type SocketData } from "./bridge/connection";
import { createHandler } from "./mcp/register";
import { serverConfigSchema, type Config } from "./config";
import { MAX_FRAME_BYTES } from "@thunder-mcp/protocol";
import { join } from "node:path";
import { configDir } from "./config";

interface Options extends Config {
  downloadDir?: string;
  pinFile?: string;
  timing?: BridgeTiming;
}

export function startServer(options: Options) {
  const { token, pairingKey, port, clients = [], accountIds = null, allowChanges = true } = options;
  if (!serverConfigSchema.safeParse({ token, pairingKey, port, clients, accountIds, allowChanges }).success) {
    throw new Error("无效的端口或本地凭据。");
  }
  const bridge = new Bridge(pairingKey, new OriginPin(options.pinFile), options.timing);
  const handlers = [{ token, clientId: "default", accountIds, allowChanges }, ...clients].map(
    ({ token, clientId, accountIds, allowChanges }) =>
      ({ token, handler: createHandler(bridge, { clientId, accountIds }, allowChanges === true,
        options.downloadDir ?? join(configDir(), "downloads")) }));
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
        const matched = handlers.find((client) => authorized(request, client.token));
        if (!matched) {
          return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
        }
        listener.timeout(request, 60);
        return matched.handler.fetch(request);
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
      await Promise.all(handlers.map(({ handler }) => handler.close()));
    },
  };
}
