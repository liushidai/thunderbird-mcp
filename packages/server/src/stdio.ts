import { MAX_FRAME_BYTES, pairingKeySchema } from "@thunder-mcp/protocol";

type Id = string | number;
const maxLine = 64 * 1024; // Same limit as /mcp.

// A line reader must bound memory even when the peer never sends a newline.
// Discard an oversized line in full, never interpreting its suffix as a command.
async function* lines() {
  const buffer = Buffer.alloc(maxLine);
  let size = 0;
  for await (const chunk of Bun.stdin.stream()) {
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      if (size + end - start <= maxLine) buffer.set(chunk.subarray(start, end), size);
      size += end - start;
      if (newline === -1) break;
      if (size) yield size <= maxLine ? buffer.subarray(0, size) : null;
      size = 0;
      start = end + 1;
    }
  }
}

// This server is stateless. Each POST completes with a single JSON-RPC reply,
// either as JSON or as an SSE event, possibly preceded by a keepalive.
async function readReply(response: Response, id: Id) {
  const type = response.headers.get("content-type")?.split(";")[0]?.trim();
  if (!response.body || (type !== "application/json" && type !== "text/event-stream")) throw new Error();
  const decoder = new TextDecoder("utf8", { fatal: true });
  let text = "";
  let size = 0;
  for await (const chunk of response.body) {
    // The tool result carries both structured content and a JSON text copy.
    size += chunk.length;
    if (size > MAX_FRAME_BYTES * 4) throw new Error();
    text += decoder.decode(chunk, { stream: true });
  }
  text += decoder.decode();
  const json = type === "application/json" ? text :
    text.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5)).join("\n");
  const reply = JSON.parse(json);
  if (reply?.jsonrpc !== "2.0" || reply.id !== id || "method" in reply ||
      ("result" in reply) === ("error" in reply)) throw new Error();
  return reply;
}

function failure(id: Id | null, code: number, message: string) {
  return Bun.write(Bun.stdout, JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
}

export async function runStdio(port: number, token: string, verifyServer: () => Promise<boolean>) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !pairingKeySchema.safeParse(token).success) {
    throw new Error("Invalid local MCP configuration");
  }
  const endpoint = "http://127.0.0.1:" + port + "/mcp";
  const decoder = new TextDecoder("utf8", { fatal: true });
  let protocol = "2025-11-25";
  // Process requests in order, applying backpressure to both pipes. Never
  // retry a failed request, which might have already changed mailbox state.
  for await (const bytes of lines()) {
    if (bytes === null) {
      await failure(null, -32600, "Request too large");
      continue;
    }
    let line, frame;
    try {
      line = decoder.decode(bytes);
      frame = JSON.parse(line);
    } catch {
      await failure(null, -32700, "Parse error");
      continue;
    }
    const id = frame?.id;
    if (frame?.jsonrpc !== "2.0" || typeof frame.method !== "string" ||
        (id === undefined ? !frame.method.startsWith("notifications/") :
          typeof id !== "string" && !Number.isSafeInteger(id))) {
      await failure(null, -32600, "Invalid request");
      continue;
    }
    let output: string;
    try {
      if ((await verifyServer()) !== true) throw new Error();
      const response = await fetch(endpoint, {
        method: "POST", body: line, redirect: "error", proxy: false, verbose: false,
        signal: AbortSignal.timeout(60_000),
        headers: {
          "Content-Type": "application/json", Accept: "application/json, text/event-stream",
          Authorization: "Bearer " + token, "MCP-Protocol-Version": protocol,
        },
      });
      if (!response.ok || id === undefined) {
        await response.body?.cancel();
        if (id === undefined) continue;
        throw new Error();
      }
      const reply = await readReply(response, id);
      const negotiated = reply.result?.protocolVersion;
      if (frame.method === "initialize" && typeof negotiated === "string" && /^\d{4}-\d\d-\d\d$/.test(negotiated)) {
        protocol = negotiated;
      }
      output = JSON.stringify(reply);
      if (output.includes(token)) throw new Error();
    } catch {
      if (id !== undefined) await failure(id, -32000, "Local Thunder MCP unavailable");
      continue;
    }
    await Bun.write(Bun.stdout, output + "\n");
  }
}
