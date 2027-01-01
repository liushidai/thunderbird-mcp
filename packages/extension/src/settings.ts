import type { BridgeState } from "./bridge/client";
import type { AdminCommand, DiscoveryState, Receipt } from "@thunder-mcp/protocol";
import type { ConfirmationAction, ConfirmationPolicy } from "./confirmation";

export const CONSENT_VERSION = 4;
export const OPTIONS_PAGE = "options/index.html";
export const DRAFT_PERMISSIONS = ["compose", "compose.save"] as const;
export const OPTIONAL_PERMISSIONS = [
  "messagesMove", "messagesUpdate", ...DRAFT_PERMISSIONS, "compose.send", "messagesDelete",
] as const;
export type OptionalPermission = (typeof OPTIONAL_PERMISSIONS)[number];

export interface Pairing {
  port: number;
  pairingKey: string;
  consent: true;
  consentVersion: typeof CONSENT_VERSION;
}

export interface AccessAction {
  type: "access";
  command: AdminCommand;
}

// A local, read-only projection. The settings page never gets approval handles
// or the journal's account scopes, request digests or message references.
export const retentionOptions = [1, 7, 30, 90, "forever", 0] as const;
export type Retention = typeof retentionOptions[number];
export const DEFAULT_RETENTION: Retention = 90;
export const HISTORY_PAGE_SIZE = 10;
export type OperationLogAction =
  | { type: "history.list"; page?: number; search?: string; state?: string }
  | { type: "history.retention"; retention: Retention; previous: Retention };
export interface OperationLogPage {
  items: OperationLogItem[];
  total: number;
  retention: Retention;
  storageError?: boolean;
}
export interface OperationLogItem extends Pick<Receipt, "operationId" | "kind" | "state"> {
  created: number;
  clientId: string | null;
  mode: "manual" | "automatic" | "none" | "unknown";
  total: number;
  succeeded: number;
}

export type SettingsAction =
  | ConfirmationAction
  | { type: "status" | "reconnect" | "disconnect" }
  | { type: "pair" };

export interface SettingsStatus {
  discovery?: DiscoveryState;
  port: number;
  paired: boolean;
  needsNewConsent: boolean;
  state: BridgeState;
  confirmations: ConfirmationPolicy;
  historyRetention?: Retention;
  accessRevision?: string;
}
