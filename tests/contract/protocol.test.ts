import { describe, expect, test } from "bun:test";
import {
  type ClientFrame,
  type Hello,
  PROTOCOL_VERSION,
  type ServerFrame,
  clientFrameSchema,
  makeProof,
  nonce,
  pairingKeySchema,
  serverFrameSchema,
  verifyProof,
} from "@thunder-mcp/protocol";

const key = "01".repeat(32);
const hello: Hello = {
  type: "hello",
  version: 1, // The fixed v1 signing vector remains valid across protocol revisions.
  clientNonce: "02".repeat(32),
  extensionVersion: "0.1.0",
  thunderbirdVersion: "162.0a1",
};
const serverNonce = "03".repeat(32);

// Independent HMAC-SHA256 fixtures pin the protocol's byte encoding and field order.
const serverProof = "9cd0ce391c1d32bcbc68f1855c958aa7b9f6dab2a501724400ee7f485ce2ea4e";
const extensionProof = "3c393002969d90925d24cec4d434f1ce9c7fea8e153d3ea9a8a968db197ad004";

describe("wire frames", () => {
  test("accepts each frame in one direction only and rejects extra fields", () => {
    const client: ClientFrame[] = [
      hello,
      { type: "authenticate", proof: extensionProof },
      { type: "pong" },
    ];
    const server: ServerFrame[] = [
      { type: "challenge", serverNonce, proof: serverProof },
      { type: "ready" },
      { type: "ping" },
    ];
    for (const frame of client) {
      expect(clientFrameSchema.parse(frame)).toEqual(frame);
      expect(serverFrameSchema.safeParse(frame).success).toBe(false);
      expect(clientFrameSchema.safeParse({ ...frame, key }).success).toBe(false);
    }
    for (const frame of server) {
      expect(serverFrameSchema.parse(frame)).toEqual(frame);
      expect(clientFrameSchema.safeParse(frame).success).toBe(false);
      expect(serverFrameSchema.safeParse({ ...frame, key }).success).toBe(false);
    }
  });

  test("keeps a future protocol version distinguishable from a malformed hello", () => {
    const future = { ...hello, version: PROTOCOL_VERSION + 1 };
    expect(clientFrameSchema.parse(future)).toEqual(future);
    for (const version of [0, -1, 1.5, 65536, "1", null]) {
      expect(clientFrameSchema.safeParse({ ...hello, version }).success).toBe(false);
    }
  });

  test("permanent deletion accepts neither an approval nor an arbitrary folder or query", () => {
    const base = { type: "request" as const, requestId: crypto.randomUUID(), clientId: "agent", accountIds: ["acct"] };
    const operationId = crypto.randomUUID();
    const remove: ServerFrame = { ...base, method: "delete.request", params: { operationId, refs: [nonce()] } };
    const empty: ServerFrame = { ...base, method: "emptyTrash.request", params: { operationId, accountId: "acct" } };
    for (const valid of [remove, empty]) {
      expect(serverFrameSchema.parse(valid)).toEqual(valid);
      for (const extra of [{ approve: true }, { confirm: true }, { folderId: "inbox" }, { query: "*" }]) {
        expect(serverFrameSchema.safeParse({ ...valid, params: { ...valid.params, ...extra } }).success).toBe(false);
      }
    }
    for (const refs of [[], Array(21).fill(nonce()), ["not-a-reference"]]) {
      expect(serverFrameSchema.safeParse({ ...remove, params: { operationId, refs } }).success).toBe(false);
    }
    expect(serverFrameSchema.safeParse({ ...empty, params: { operationId } }).success).toBe(false);
    expect(serverFrameSchema.safeParse({ ...remove, method: "review.decide" }).success).toBe(false);
  });

  test("bounds software versions and allows release, ESR, beta and nightly strings", () => {
    for (const value of ["153.0", "140.4.0esr", "162.0b2", "162.0a1", "1.0.0-beta.1"]) {
      expect(clientFrameSchema.safeParse({ ...hello, thunderbirdVersion: value }).success).toBe(true);
    }
    for (const value of ["", "hello", "1..0", "0.1\n", "1.0/2", "1".repeat(32) + ".0"]) {
      expect(clientFrameSchema.safeParse({ ...hello, extensionVersion: value }).success).toBe(false);
      expect(clientFrameSchema.safeParse({ ...hello, thunderbirdVersion: value }).success).toBe(false);
    }
  });

  test("requires canonical lowercase hex for keys, nonces and proofs", () => {
    const challenge = { type: "challenge", proof: serverProof, serverNonce };
    for (const value of ["", "a".repeat(63), "b".repeat(65), "AA".repeat(32), "zz".repeat(32)]) {
      expect(pairingKeySchema.safeParse(value).success).toBe(false);
      expect(clientFrameSchema.safeParse({ ...hello, clientNonce: value }).success).toBe(false);
      expect(serverFrameSchema.safeParse({ ...challenge, serverNonce: value }).success).toBe(false);
      expect(serverFrameSchema.safeParse({ ...challenge, proof: value }).success).toBe(false);
      expect(clientFrameSchema.safeParse({ type: "authenticate", proof: value }).success).toBe(false);
    }
    const random = nonce();
    expect(random).toMatch(/^[a-f0-9]{64}$/);
    expect(random).not.toBe(nonce());
  });
});

describe("pairing proofs", () => {
  test("matches known proofs and separates the two roles", async () => {
    expect(await makeProof(key, "server", hello, serverNonce)).toBe(serverProof);
    expect(await makeProof(key, "extension", hello, serverNonce)).toBe(extensionProof);
    expect(await verifyProof(key, "server", hello, serverNonce, serverProof)).toBe(true);
    expect(await verifyProof(key, "extension", hello, serverNonce, extensionProof)).toBe(true);
    expect(await verifyProof(key, "extension", hello, serverNonce, serverProof)).toBe(false);
  });

  test("binds all versions and both nonces to the pairing key", async () => {
    for (const patch of [
      { version: PROTOCOL_VERSION },
      { extensionVersion: "0.1.1" },
      { thunderbirdVersion: "161.0" },
      { clientNonce: nonce() },
    ]) {
      const changed = { ...hello, ...patch };
      expect(await verifyProof(key, "server", changed, serverNonce, serverProof)).toBe(false);
    }
    expect(await verifyProof(key, "server", hello, nonce(), serverProof)).toBe(false);
    expect(await verifyProof(nonce(), "server", hello, serverNonce, serverProof)).toBe(false);
    expect(await verifyProof(key, "server", hello, serverNonce, serverProof.toUpperCase())).toBe(false);
    expect(await verifyProof(key, "server", hello, serverNonce, "bad")).toBe(false);
  });
});
