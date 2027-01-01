import { z } from "zod";

export const MAX_FRAME_BYTES = 2 * 1024 * 1024;
export const accountIdSchema = z.string().min(1).max(256);
export const folderIdSchema = z.string().min(1).max(4096);
export const clientIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const accountScopeSchema = z.array(accountIdSchema).max(100).nullable();
export const refSchema = z.string().regex(/^[a-f0-9]{64}$/);
const label = z.string().max(1024);
const account = z.strictObject({ id: accountIdSchema, name: label, type: label });
const folder = z.strictObject({
  id: folderIdSchema, accountId: accountIdSchema, name: label, path: folderIdSchema,
  specialUse: z.array(z.string().max(64)).max(32),
});
const summary = z.strictObject({
  ref: refSchema, accountId: accountIdSchema, folderId: folderIdSchema,
  subject: label, author: label, recipients: z.array(label).max(50),
  date: z.iso.datetime(), read: z.boolean(), flagged: z.boolean(),
  tags: z.array(label).max(256).optional(),
});
export type MessageSummary = z.infer<typeof summary>;
const attachment = z.strictObject({
  name: label, contentType: label, size: z.int().nonnegative(),
});

export const operationId = z.uuid();
export const batchInput = z.strictObject({
  operationId, refs: z.array(refSchema).min(1).max(20),
});
export const MAX_TRASH_MESSAGES = 50_000;
const itemResult = z.enum(["not_attempted", "moved", "copied_only", "deleted", "updated", "drafted", "sent", "failed", "unknown"]);
export const receiptSchema = z.strictObject({
  operationId,
  kind: z.enum(["trash", "delete", "emptyTrash", "move", "archive", "mark", "tags", "draft", "reply", "send"]),
  state: z.enum(["pending", "running", "completed", "rejected", "expired", "failed", "partial", "unknown"]),
  // Emptying Trash is a single native operation over a fixed set of messages.
  total: z.int().min(0).max(MAX_TRASH_MESSAGES).optional(),
  results: z.array(itemResult).max(20),
});
export type ItemResult = z.infer<typeof itemResult>;
export type Receipt = z.infer<typeof receiptSchema>;

export const CHUNK_SIZE = 512 * 1024;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const downloadInput = z.strictObject({ ref: refSchema, index: z.int().min(0).max(499) });
export const downloadOutput = attachment.extend({ path: z.string() });
const tagKeys = z.array(z.string().min(1).max(256)).max(32);
const identityId = z.string().min(1).max(256);
const addresses = z.array(z.email().max(254)).max(20);
const body = z.string().min(1).max(12000).regex(/^[^\x00]+$/);
const subject = z.string().min(1).max(512).regex(/^[^\r\n\x00]+$/);

export const commands = {
  "identities.list": { input: z.strictObject({ accountId: accountIdSchema }),
    output: z.strictObject({ identities: z.array(z.strictObject({
      id: identityId, accountId: accountIdSchema, name: label, email: label,
    })).max(200) }) },
  "draft.request": { input: z.strictObject({ operationId, accountId: accountIdSchema, identityId,
    to: addresses.min(1), cc: addresses.optional(), subject, body }), output: receiptSchema },
  "reply.request": { input: z.strictObject({ operationId, ref: refSchema, identityId, body }), output: receiptSchema },
  "send.request": { input: z.strictObject({ operationId, draftOperationId: operationId }), output: receiptSchema },
  "move.request": { input: batchInput.extend({ folderId: folderIdSchema }), output: receiptSchema },
  "archive.request": { input: batchInput, output: receiptSchema },
  "mark.request": { input: batchInput.extend({ read: z.boolean() }), output: receiptSchema },
  "tags.request": { input: batchInput.extend({ add: tagKeys, remove: tagKeys }), output: receiptSchema },
  "tags.list": { input: z.strictObject({}), output: z.strictObject({
    tags: z.array(z.strictObject({ key: label, tag: label, color: label })).max(1000),
  }) },
  "attachments.chunk": {
    input: downloadInput.extend({ offset: z.int().min(0).max(MAX_ATTACHMENT_BYTES), transfer: refSchema }),
    output: attachment.extend({
      accountId: accountIdSchema, offset: z.int().min(0).max(MAX_ATTACHMENT_BYTES),
      base64: z.string().max(4 * Math.ceil(CHUNK_SIZE / 3)).regex(/^[a-zA-Z0-9+/]*={0,2}$/),
    }),
  },
  "trash.request": { input: batchInput, output: receiptSchema },
  "delete.request": { input: batchInput, output: receiptSchema },
  "emptyTrash.request": { input: z.strictObject({ operationId, accountId: accountIdSchema }), output: receiptSchema },
  "operations.get": { input: z.strictObject({ operationId }), output: receiptSchema },
  "accounts.list": {
    input: z.strictObject({}),
    output: z.strictObject({ accounts: z.array(account).max(500) }),
  },
  "folders.list": {
    input: z.strictObject({ accountId: accountIdSchema }),
    output: z.strictObject({ folders: z.array(folder).max(10000) }),
  },
  "messages.search": {
    input: z.strictObject({
      accountId: accountIdSchema, folderId: folderIdSchema,
      query: label.optional(), subject: label.optional(), from: label.optional(),
      unread: z.boolean().optional(), fromDate: z.iso.date().optional(), toDate: z.iso.date().optional(),
      limit: z.int().min(1).max(50).optional(), cursor: refSchema.optional(),
    }),
    output: z.strictObject({
      messages: z.array(summary).max(50), nextCursor: refSchema.nullable(),
    }),
  },
  "messages.read": {
    input: z.strictObject({ ref: refSchema, maxChars: z.int().min(1).max(50000).optional() }),
    output: z.strictObject({
      message: summary, body: z.string().max(100000), truncated: z.boolean(),
      attachments: z.array(attachment).max(500),
    }),
  },
} as const;

export const mailErrorSchema = z.enum([
  "FORBIDDEN", "STALE_REF", "STALE_CURSOR", "NOT_FOUND", "INVALID_ARGUMENT",
  "TIMEOUT", "CANCELLED", "BUSY", "TOO_LARGE", "MAIL_ERROR", "BRIDGE_OFFLINE", "VERSION_MISMATCH",
]);
export type MailErrorCode = z.infer<typeof mailErrorSchema>;
export class MailError extends Error {
  constructor(public readonly code: MailErrorCode) {
    super(code);
    this.name = "MailError";
  }
}

type Commands = typeof commands;
export type Method = keyof Commands;
export type MailResult = z.infer<Commands[Method]["output"]>;
export type MailParams<M extends Method> = z.infer<Commands[M]["input"]>;
const requestBase = z.strictObject({
  type: z.literal("request"), requestId: z.uuid(),
  clientId: clientIdSchema, accountIds: accountScopeSchema,
});
export type ClientScope = Pick<z.infer<typeof requestBase>, "clientId" | "accountIds">;
export type MailRequest = {
  [M in Method]: z.infer<typeof requestBase> & { method: M; params: MailParams<M> };
}[Method];

const methods = Object.keys(commands) as Method[];
function forMethods<T>(f: (method: Method) => T): [T, ...T[]] {
  return methods.map(f) as [T, ...T[]];
}
// Keep wire validation tied to the exact same schemas as MCP tools.
export const mailRequestSchema = z.discriminatedUnion("method", forMethods((method) =>
  requestBase.extend({ method: z.literal(method), params: commands[method].input }),
)) as z.ZodType<MailRequest>;

export const mailResponseSchema = z.discriminatedUnion("method", forMethods((method) =>
  z.strictObject({
    type: z.literal("result"), requestId: z.uuid(), method: z.literal(method), result: commands[method].output,
  }),
));
