import { expect, test } from "bun:test";
import { join } from "node:path";
import { nonce } from "@thunder-mcp/protocol";
import { startServer } from "../../packages/server/src/http";

function launch(port: number, token: string, proxy = "", rejectFirst = false) {
  return Bun.spawn([process.execPath, "-e", [
    'import { runStdio } from "./packages/server/src/stdio";',
    "let probes = 0;",
    "await runStdio(Number(process.env.PORT), process.env.TEST_CREDENTIAL, async () => ++probes > " +
      (rejectFirst ? 1 : 0) + ");",
  ].join("\n")], {
    cwd: join(import.meta.dir, "../.."), stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 10_000,
    env: { ...process.env, PORT: String(port), TEST_CREDENTIAL: token, HTTP_PROXY: proxy, http_proxy: proxy,
      NO_PROXY: "", no_proxy: "" },
  });
}

const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };

test("stdio initializes interactively and uses the selected client's live HTTP permissions", async () => {
  const token = nonce();
  const server = startServer({ port: 0, token: nonce(), pairingKey: nonce(),
    clients: [{ clientId: "work", token, accountIds: [], allowChanges: false }] });
  const child = launch(server.port, token);
  try {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    async function next() {
      while (!buffer.includes("\n")) {
        const { done, value } = await reader.read();
        if (done) throw new Error("Missing reply");
        buffer += decoder.decode(value, { stream: true });
      }
      const end = buffer.indexOf("\n");
      const text = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      expect(text.includes(token)).toBe(false);
      return JSON.parse(text);
    }
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: "startup", method: "initialize", params: {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" },
    } }) + "\r\n");
    await child.stdin.flush();
    expect(await next()).toMatchObject({ id: "startup", result: { serverInfo: { name: "thunder-mcp" } } });
    child.stdin.write([
      { jsonrpc: "2.0", method: "notifications/initialized" },
      list,
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "mail_status", arguments: {} } },
    ].map(frame => JSON.stringify(frame)).join("\n") + "\n");
    await child.stdin.flush();
    const names = (await next()).result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toContain("mail_status");
    expect(names).not.toContain("mail_send");
    expect(await next()).toMatchObject({ id: 2, result: { structuredContent: { connected: false } } });
    await child.stdin.end();
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stderr).text()).toBe("");
  } finally {
    child.kill();
    await server.stop();
  }
}, 20_000);

test("stdio bounds lines, rejects batches, ignores proxies and never follows redirects or echoes credentials", async () => {
  const token = nonce();
  let leaked = false;
  const trap = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { leaked = true; return new Response(); } });
  const target = "http://127.0.0.1:" + trap.port;
  const seen: number[] = [];
  const mock = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (req.headers.get("authorization") !== "Bearer " + token || new URL(req.url).pathname !== "/mcp") {
      return new Response(null, { status: 403 });
    }
    const { id } = await req.json() as { id: number };
    seen.push(id);
    if (id === 1) return Response.redirect(target, 307);
    if (id === 2) return new Response(token, { status: 401 });
    if (id === 3) return Response.json({ jsonrpc: "2.0", id, result: { value: token } });
    if (id === 5) return new Response(': heartbeat\r\n\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":5,"result":{}}\r\n\r\n',
      { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
    return Response.json({ jsonrpc: "2.0", id, result: { ok: true } });
  } });
  const child = launch(mock.port!, token, target, true);
  try {
    const frame = JSON.stringify(list);
    child.stdin.write(" ".repeat(65537) + frame + "\n[" + frame + "]\n{\n");
    // The initial server identity check fails. ID 0 must not reach the listener.
    for (let id = 0; id <= 5; id++) child.stdin.write(JSON.stringify({ ...list, id }) + "\n");
    await child.stdin.end();
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stderr).text()).toBe("");
    expect(out.includes(token)).toBe(false);
    expect(leaked).toBe(false);
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(out.trim().split("\n").map(line => JSON.parse(line).error?.code ?? 0))
      .toEqual([-32600, -32600, -32700, -32000, -32000, -32000, -32000, 0, 0]);
  } finally {
    child.kill();
    await mock.stop(true);
    await trap.stop(true);
  }
}, 20_000);
