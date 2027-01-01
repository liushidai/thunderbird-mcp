import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CHUNK_SIZE, nonce } from "@thunder-mcp/protocol";
import { startServer } from "../../packages/server/src/http";
import { BridgeClient } from "../../packages/extension/src/bridge/client";
import { parseMcpResponse, postMcp } from "../mcp";

test("bounded multipart downloads preserve bytes and never accept an attachment as a path", async () => {
  const temp = realpathSync(tmpdir());
  const dir = mkdtempSync(join(temp, "thunder-mcp-downloads-"));
  const token = nonce(), pairingKey = nonce();
  const source = Buffer.alloc(CHUNK_SIZE + 5, 0xb4);
  const server = startServer({ port: 0, token, pairingKey, downloadDir: dir });
  const origin = "moz-extension://" + crypto.randomUUID();
  const client = new BridgeClient({ extensionVersion: "0.4.0", thunderbirdVersion: "162.0" },
    url => new WebSocket(url, { headers: { Origin: origin } }), () => ({
      dispose() {},
      async execute(req) {
        if (req.method !== "attachments.chunk") throw new Error("unexpected method");
        const { offset, index } = req.params;
        return {
          offset, size: source.length, accountId: "account1",
          name: index === 1 && offset > 0 ? "swapped" : "../bad.exe", contentType: "application/octet-stream",
          base64: source.subarray(offset, offset + CHUNK_SIZE).toString("base64"),
        };
      },
    }));
  try {
    client.connect({ port: server.port, pairingKey });
    for (let i = 0; i < 150 && client.state !== "connected"; i++) await Bun.sleep(10);
    expect(client.state).toBe("connected");
    async function fetchFile(index: number) {
      const response = await postMcp(server.port, token, { jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "mail_download_attachment", arguments: { index, ref: nonce() } } });
      return parseMcpResponse(await response.text()).result;
    }
    const result = (await fetchFile(0)).structuredContent;
    expect(dirname(result.path)).toBe(join(dir, "client-default"));
    expect(result.path.endsWith("bad.exe.download")).toBe(true);
    expect(readFileSync(result.path).equals(source)).toBe(true);
    const rejected = await fetchFile(1);
    expect(rejected.isError).toBe(true);
    expect(rejected.content[0].text).toContain("STALE_REF");
  } finally {
    client.disconnect();
    await server.stop();
    if (dirname(dir) !== temp || realpathSync(dir) !== dir) throw new Error("Unexpected directory");
    rmSync(dir, { recursive: true, force: true });
  }
});
