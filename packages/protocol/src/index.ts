import { z } from "zod";
import { mailErrorSchema, mailRequestSchema, mailResponseSchema } from "./mail";
import { adminCommandSchema, adminResultSchema } from "./admin";
export * from "./mail";
export * from "./admin";

export const PROTOCOL_VERSION = 6;
export const DEFAULT_PORT = 38173;

const hex32 = z.string().regex(/^[0-9a-f]{64}$/);
export const pairingKeySchema = hex32;

// Accept dotted releases as well as versions such as 162.0a1 and 140.4.0esr.
const softwareVersion = z.string().max(32).regex(
  /^\d+(?:\.\d+){1,3}(?:[a-z][a-z0-9]*|-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i,
);

const helloSchema = z.strictObject({
  type: z.literal("hello"),
  // Let the server distinguish unsupported versions from malformed frames.
  version: z.int().positive().max(65535),
  clientNonce: hex32,
  extensionVersion: softwareVersion,
  thunderbirdVersion: softwareVersion,
});

export const clientFrameSchema = z.union([
  helloSchema,
  z.strictObject({ type: z.literal("authenticate"), proof: hex32 }),
  z.strictObject({ type: z.literal("pong") }),
  z.strictObject({ type: z.literal("admin"), requestId: z.uuid(), command: adminCommandSchema }),
  mailResponseSchema,
  z.strictObject({ type: z.literal("error"), requestId: z.uuid(), code: mailErrorSchema }),
]);

export const serverFrameSchema = z.union([
  mailRequestSchema,
  z.strictObject({ type: z.literal("cancel"), requestId: z.uuid() }),
  z.strictObject({ type: z.literal("challenge"), serverNonce: hex32, proof: hex32 }),
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("adminResult"), requestId: z.uuid(), result: adminResultSchema }),
  z.strictObject({ type: z.literal("ping") }),
]);

export type Hello = z.infer<typeof helloSchema>;
export type ClientFrame = z.infer<typeof clientFrameSchema>;
export type ServerFrame = z.infer<typeof serverFrameSchema>;

type Role = "server" | "extension";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Called only after the 32-byte hex schema has succeeded.
function fromHex(hex: string) {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  }
  return bytes;
}

export function nonce(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

function importKey(key: string, usage: "sign" | "verify") {
  return crypto.subtle.importKey(
    "raw",
    fromHex(pairingKeySchema.parse(key)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

function transcript(role: Role, hello: Hello, serverNonce: string) {
  // Fixed field order makes the proof independent of JSON object key order.
  const fields = [
    "thunder-mcp/pairing",
    hello.version,
    role,
    hello.clientNonce,
    serverNonce,
    hello.extensionVersion,
    hello.thunderbirdVersion,
  ];
  return new TextEncoder().encode(JSON.stringify(fields));
}

export async function makeProof(
  key: string,
  role: Role,
  hello: Hello,
  serverNonce: string,
): Promise<string> {
  const data = transcript(role, hello, serverNonce);
  const signature = await crypto.subtle.sign("HMAC", await importKey(key, "sign"), data);
  return toHex(new Uint8Array(signature));
}

export async function verifyProof(
  key: string,
  role: Role,
  hello: Hello,
  serverNonce: string,
  proof: string,
): Promise<boolean> {
  if (!hex32.safeParse(proof).success) return false;
  const data = transcript(role, hello, serverNonce);
  return crypto.subtle.verify("HMAC", await importKey(key, "verify"), fromHex(proof), data);
}
