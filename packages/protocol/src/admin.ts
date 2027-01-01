import { z } from "zod";
import { accountScopeSchema, clientIdSchema } from "./mail";

// Local extension control plane only. These are deliberately not mail commands.
const revision = z.uuid();
const client = z.strictObject({ clientId: clientIdSchema, revision });
const edit = client.extend({ accountIds: accountScopeSchema, allowChanges: z.boolean() });
export const adminCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("listTokens") }),
  client.extend({ action: z.literal("detail") }),
  client.extend({ action: z.literal("token") }),
  client.extend({ action: z.literal("rotate") }),
  client.extend({ action: z.literal("setTokenEnabled"), enabled: z.boolean() }),
  client.extend({ action: z.literal("remove") }),
  edit.extend({ action: z.literal("create") }),
  edit.extend({ action: z.literal("update") }),
  z.strictObject({ action: z.literal("enable"), revision, enabled: z.boolean() }),
]);
export type AdminCommand = z.infer<typeof adminCommandSchema>;

export const adminResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true), revision, enabled: z.boolean(),
    clients: z.array(z.strictObject({
      clientId: clientIdSchema, allowChanges: z.boolean(), accountCount: z.int().min(0).max(100).nullable(),
      tokenEnabled: z.boolean().optional(),
    })).max(33),
    detail: z.strictObject({ clientId: clientIdSchema, accountIds: accountScopeSchema }).optional(),
    token: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum(["STALE", "INVALID", "NOT_FOUND", "SAVE_FAILED", "UNAVAILABLE", "TOO_LARGE"]),
  }),
]);
export type AdminResult = z.infer<typeof adminResultSchema>;

export function changesAccess(command: AdminCommand) {
  return !["list", "listTokens", "detail", "token"].includes(command.action);
}
