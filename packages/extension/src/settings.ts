import type { BridgeState } from "./bridge/client";

export const CONSENT_VERSION = 4;
export const DRAFT_PERMISSIONS = ["compose", "compose.save"] as const;
export const OPTIONAL_PERMISSIONS = [
  "messagesMove", "messagesUpdate", ...DRAFT_PERMISSIONS, "compose.send",
] as const;
export type OptionalPermission = (typeof OPTIONAL_PERMISSIONS)[number];

export interface Pairing {
  port: number;
  pairingKey: string;
  consent: true;
  consentVersion: typeof CONSENT_VERSION;
}

export type SettingsAction =
  | { type: "status" | "reconnect" | "disconnect" }
  | { type: "pair"; pairing: Pairing };

export interface SettingsStatus {
  port: number;
  paired: boolean;
  needsNewConsent: boolean;
  state: BridgeState;
}
