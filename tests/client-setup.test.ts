import { expect, test } from "bun:test";
import { nonce } from "@thunder-mcp/protocol";
import { clientEntry, resolveClient } from "../scripts/client-setup";

test("local stdio entries are scoped to one installation, client and token generation", () => {
  const work = { clientId: "work", token: nonce(), accountIds: ["a"], allowChanges: false };
  const config = { token: nonce(), port: 38173, pairingKey: nonce(), clients: [work] };
  const executable = "/test home/Thunder MCP";
  const primary = clientEntry(config, executable, "default");
  const entry = clientEntry(config, executable, "work");
  const ref = entry.args[1]!;
  expect(entry).toEqual({ command: executable, args: ["stdio", expect.stringMatching(/^[0-9a-f]{32}$/)] });
  for (const secret of [config.token, config.pairingKey, work.token]) {
    expect(JSON.stringify([primary, entry]).includes(secret)).toBe(false);
  }
  expect(() => clientEntry(config, executable, "unknown")).toThrow();
  expect(() => resolveClient(config, "default")).toThrow();
  expect(resolveClient(config, ref).clientId).toBe("work");
  expect(resolveClient(config, primary.args[1]!).clientId).toBe("default");
  work.accountIds = [];
  expect(resolveClient(config, ref).accountIds).toEqual([]);
  expect(() => resolveClient({ ...config, clients: [] }, ref)).toThrow();
  work.token = nonce();
  expect(() => resolveClient(config, ref)).toThrow();
  expect(clientEntry(config, executable, "work").args[1]).not.toBe(ref);
  expect(clientEntry(config, executable, "default")).toEqual(primary);
  config.token = nonce();
  expect(() => resolveClient(config, primary.args[1]!)).toThrow();
});
