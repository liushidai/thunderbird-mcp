import {
  MailError, mailRequestSchema, type ClientScope, type MailResult, type Method,
} from "@thunder-mcp/protocol";
import type { Bridge } from "../bridge/connection";

function checkAccount(scope: ClientScope, id: string) {
  if (scope.accountIds && !scope.accountIds.includes(id)) throw new MailError("FORBIDDEN");
}

export async function executeMail(bridge: Bridge, scope: ClientScope, method: Method, params: unknown, signal: AbortSignal) {
  const parsed = mailRequestSchema.safeParse({ type: "request", requestId: crypto.randomUUID(), ...scope, method, params });
  if (!parsed.success) throw new MailError("INVALID_ARGUMENT");
  const request = parsed.data;
  if ("accountId" in request.params) checkAccount(scope, request.params.accountId);
  if (request.method === "messages.search") {
    const { fromDate, toDate } = request.params;
    if (fromDate && toDate && fromDate > toDate) throw new MailError("INVALID_ARGUMENT");
  }
  const result: MailResult = await bridge.request(request, signal);
  // The extension checks scope before accessing Thunderbird. Fail closed if its reply
  // ever contains a different account or folder than the caller asked for.
  if ("accounts" in result) for (const account of result.accounts) checkAccount(scope, account.id);
  if ("identities" in result && request.method === "identities.list") {
    for (const identity of result.identities) {
      if (identity.accountId !== request.params.accountId) throw new MailError("FORBIDDEN");
    }
  }
  if ("folders" in result && request.method === "folders.list") {
    for (const folder of result.folders) if (folder.accountId !== request.params.accountId) throw new MailError("FORBIDDEN");
  }
  if ("messages" in result && request.method === "messages.search") {
    for (const message of result.messages) {
      if (message.accountId !== request.params.accountId || message.folderId !== request.params.folderId) {
        throw new MailError("FORBIDDEN");
      }
    }
  }
  if ("message" in result && request.method === "messages.read") {
    checkAccount(scope, result.message.accountId);
    if (result.message.ref !== request.params.ref) throw new MailError("STALE_REF");
  }
  return result;
}
