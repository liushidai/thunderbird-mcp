import { commands, MailError, type ClientScope } from "@thunder-mcp/protocol";
import { allows } from "./accounts";
import type { Header } from "./api";
import { clip } from "./messages";

export interface Identity {
  accountId: string;
  id: string;
  email: string;
  name: string;
}

export interface Details {
  type: string;
  identityId: string;
  relatedMessageId?: number;
  isModified: boolean;
  isPlainText: boolean;
  plainTextBody: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  followupTo: string[];
  newsgroups: string[];
  subject: string;
  customHeaders: unknown[];
  priority: string;
  returnReceipt: boolean;
  deliveryStatusNotification: boolean;
  attachPublicPGPKey: boolean;
  attachVCard: boolean;
  additionalFccFolder?: unknown;
  overrideDefaultFccFolder?: unknown;
  selectedEncryptionTechnology?: unknown;
}

type Headers = Record<string, string[]>;
type Tab = { id: number };
type Options = { identityId: string; isPlainText: true };
export type Guard = (tab: Tab, details: Details) => Promise<{ cancel: boolean }> | undefined;

/** Optional Thunderbird APIs. Resolve them at use time, after permission grants. */
export interface ComposeAPI {
  permissions: { contains(options: { permissions: string[] }): Promise<boolean> };
  accounts: {
    get(id: string, folders: false): Promise<{ id: string; name: string; identities: Identity[] } | null>;
  };
  messages: {
    getHeaders?(id: number): Promise<Headers>;
    getFull(id: number, options: {
      decodeContent: false; decodeHeaders: true; decrypt: false;
    }): Promise<{ headers: Headers }>;
  };
  messengerUtilities: {
    parseMailboxString(value: string, preserveGroups: true): Promise<{ email?: string; group?: unknown }[]>;
  };
  compose: {
    beginNew(options: Options & { to: string[]; cc: string[]; subject: string }): Promise<Tab>;
    beginReply(id: number, type: "replyToSender", options: Options): Promise<Tab>;
    getComposeDetails(id: number): Promise<Details>;
    setComposeDetails(id: number, options: { plainTextBody: string }): Promise<void>;
    listAttachments(id: number): Promise<unknown[]>;
    saveMessage(id: number, options: { mode: "draft" }): Promise<{ mode: string; messages: Header[] }>;
    sendMessage(id: number, options: { mode: "sendNow" }): Promise<{ mode: string }>;
    onBeforeSend: {
      addListener(listener: Guard): void;
      removeListener(listener: Guard): void;
    };
  };
}

export async function getAccount(api: ComposeAPI, scope: ClientScope, accountId: string) {
  if (!allows(scope, accountId)) throw new MailError("FORBIDDEN");
  const account = await api.accounts.get(accountId, false);
  if (!account || account.id !== accountId) throw new MailError("NOT_FOUND");
  const identities = account.identities
    .filter(identity => identity.accountId === accountId && identity.id && identity.email)
    .map(({ id, name, email }) => ({ id, accountId, name: clip(name ?? ""), email }));
  if (identities.length > 200) throw new MailError("TOO_LARGE");
  return { accountName: account.name, identities };
}

const address = commands["draft.request"].input.shape.to.element;
export async function mailbox(api: ComposeAPI, value: string) {
  if (!value || /[\r\n\0]/.test(value)) throw new MailError("FORBIDDEN");
  const entries = await api.messengerUtilities.parseMailboxString(value, true);
  const [entry] = entries;
  if (entries.length !== 1 || entry?.group || !entry?.email || !address.safeParse(entry.email).success) {
    throw new MailError("FORBIDDEN");
  }
  return entry.email;
}

export async function replyRecipient(api: ComposeAPI, header: Header) {
  const headers = api.messages.getHeaders ? await api.messages.getHeaders(header.id) :
    (await api.messages.getFull(header.id, { decodeContent: false, decodeHeaders: true, decrypt: false })).headers;
  const values = headers["reply-to"];
  if (values && (values.length !== 1 || !values[0])) throw new MailError("FORBIDDEN");
  return { recipient: await mailbox(api, values?.[0] ?? header.author), replyTo: values?.[0] };
}

// Only simple plain-text composers are eligible. Never silently strip extra
// recipients, special headers, or attachments a person or an add-on has added.
export async function checkComposer(api: ComposeAPI, tabId: number, details: Details) {
  if (details.isPlainText !== true || details.bcc.length || details.replyTo.length ||
      details.newsgroups.length || details.followupTo.length || details.customHeaders.length ||
      details.attachVCard || details.attachPublicPGPKey || details.selectedEncryptionTechnology ||
      details.returnReceipt || details.deliveryStatusNotification || details.priority !== "normal" ||
      details.additionalFccFolder || details.overrideDefaultFccFolder ||
      (await api.compose.listAttachments(tabId)).length) {
    throw new MailError("FORBIDDEN");
  }
  if (details.plainTextBody.length > 100_000) throw new MailError("TOO_LARGE");
}

export async function checkRecipients(
  api: ComposeAPI, details: Details, identity: Identity, to: string[], cc: string[],
) {
  if (details.identityId !== identity.id || await mailbox(api, details.from) !== identity.email ||
      details.to.length !== to.length || details.cc.length !== cc.length) throw new MailError("FORBIDDEN");
  const expected = [...to, ...cc];
  const actual = await Promise.all([...details.to, ...details.cc].map(value => mailbox(api, value)));
  if (actual.some((value, index) => value !== expected[index])) throw new MailError("FORBIDDEN");
}
