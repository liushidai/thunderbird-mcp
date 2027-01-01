import { expect, test } from "bun:test";
import { nonce } from "@thunder-mcp/protocol";
import { clientEntry, resolveClient } from "../scripts/client-setup";

test("disabled tokens cannot generate or resolve stdio entries until re-enabled", () => {
  const work = { clientId: "work", token: nonce(), accountIds: [], tokenEnabled: true };
  const config = { token: nonce(), tokenEnabled: true, port: 38173, pairingKey: nonce(), clients: [work] };
  const executable = "/test/Thunder MCP";
  for (const [id, record] of [["default", config], ["work", work]] as const) {
    const original = clientEntry(config, executable, id);
    const ref = original.args[1]!;
    record.tokenEnabled = false;
    expect(() => clientEntry(config, executable, id)).toThrow();
    expect(() => resolveClient(config, ref)).toThrow();
    const other = id === "default" ? "work" : "default";
    expect(resolveClient(config, clientEntry(config, executable, other).args[1]!).clientId).toBe(other);
    record.tokenEnabled = true;
    expect(clientEntry(config, executable, id)).toEqual(original);
    expect(resolveClient(config, ref).clientId).toBe(id);
  }
});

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
