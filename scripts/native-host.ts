import { readFileSync, readSync, realpathSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { endianness } from "node:os";
import {
  NATIVE_HOST, PROTOCOL_VERSION, nativeRequestSchema, nonce, serverFrameSchema, verifyProof,
  type Hello, type NativeRequest, type NativeReply,
} from "@thunder-mcp/protocol";
import manifest from "../packages/extension/manifest.json";
import { OriginPin } from "../packages/server/src/auth";
import { loadConfig } from "../packages/server/src/config";

type ProbeResult = "ready" | "untrusted" | "offline" | "mismatch";

// Probe only the configured loopback port. Never answer the challenge here:
// only the extension can open a mail session, after the user approves pairing.
export function probe(request: Pick<NativeRequest, "origin" | "extensionVersion" | "thunderbirdVersion">,
  port: number, key: string) {
  const hello: Hello = {
    type: "hello", version: PROTOCOL_VERSION, clientNonce: nonce(),
    extensionVersion: request.extensionVersion, thunderbirdVersion: request.thunderbirdVersion,
  };
  return new Promise<ProbeResult>(resolve => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/bridge`, { headers: { Origin: request.origin } });
    const timer = setTimeout(() => finish("offline"), 2000);
    function finish(state: ProbeResult) {
      clearTimeout(timer);
      socket.onclose = socket.onmessage = socket.onopen = null;
      resolve(state);
      socket.close();
    }
    socket.onopen = () => socket.send(JSON.stringify(hello));
    socket.onerror = () => finish("offline");
    socket.onclose = event => finish(event.code === 4406 ? "mismatch" : "offline");
    socket.onmessage = async ({ data }) => {
      socket.onmessage = null;
      try {
        if (typeof data !== "string" || data.length > 4096) return finish("untrusted");
        const frame = serverFrameSchema.parse(JSON.parse(data));
        if (frame.type === "challenge" && await verifyProof(key, "server", hello, frame.serverNonce, frame.proof)) {
          return finish("ready");
        }
      } catch { /* An invalid challenge is never a candidate. */ }
      finish("untrusted");
    };
  });
}

export async function handleNativeRequest(dir: string, input: unknown): Promise<NativeReply> {
  const request = nativeRequestSchema.safeParse(input).data;
  if (!request) return { state: "untrusted" };
  if (request.version !== PROTOCOL_VERSION) return { state: "mismatch" };
  try {
    const { port, pairingKey } = loadConfig(dir);
    if (request.type === "pair" && request.port !== port) return { state: "untrusted" };
    if (!new OriginPin(join(dir, "extension.origin")).accepts(request.origin)) return { state: "in_use" };
    const state = await probe(request, port, pairingKey);
    if (state !== "ready") return { state };
    if (request.type === "discover") return { state, port };
    return { state: "paired", port, pairingKey };
  } catch {
    return { state: "untrusted" };
  }
}

// Native Messaging uses a 32-bit length in native byte order. Read one bounded
// message without waiting for EOF, since Thunderbird keeps the input pipe open.
function readBytes(count: number) {
  const bytes = Buffer.alloc(count);
  for (let offset = 0; offset < count;) {
    const n = readSync(0, bytes, offset, count - offset, null);
    if (!n) throw new Error("Incomplete native message");
    offset += n;
  }
  return bytes;
}

export async function runNativeHost() {
  try {
    const [path, caller] = process.argv.slice(2);
    if (!path || !isAbsolute(path) || caller !== manifest.browser_specific_settings.gecko.id) throw new Error();
    const host = JSON.parse(readFileSync(path, "utf8"));
    if (host.name !== NATIVE_HOST && !host.name?.startsWith(NATIVE_HOST + ".test_")) throw new Error();
    if (basename(path) !== host.name + ".json" || host.type !== "stdio" ||
        host.allowed_extensions?.length !== 1 || host.allowed_extensions[0] !== caller) throw new Error();
    // Windows may register an 8.3 path while the running EXE has its long name.
    // Resolve both through the OS before comparing the full executable paths.
    if (!isAbsolute(host.path) || realpathSync.native(host.path) !== realpathSync.native(process.execPath)) {
      throw new Error();
    }
    const header = readBytes(4);
    const little = endianness() === "LE";
    const size = little ? header.readUInt32LE() : header.readUInt32BE();
    if (!size || size > 4096) throw new Error();
    const request: unknown = JSON.parse(readBytes(size).toString("utf8"));
    // The installed binary locates its own configuration. No path comes from the extension.
    const dir = dirname(dirname(process.execPath));
    const response = await handleNativeRequest(dir, request);
    const body = Buffer.from(JSON.stringify(response));
    if (little) header.writeUInt32LE(body.length);
    else header.writeUInt32BE(body.length);
    writeSync(1, Buffer.concat([header, body]));
  } catch {
    // Never log request data, credentials or parse errors on either pipe.
    process.exitCode = 1;
  }
}
