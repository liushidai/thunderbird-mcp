import type { BridgeState } from "./bridge/client";
import type { AdminCommand, DiscoveryState } from "@thunder-mcp/protocol";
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
  accessRevision?: string;
}
