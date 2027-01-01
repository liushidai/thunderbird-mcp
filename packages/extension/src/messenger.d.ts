import type { MailAPI } from "./mail";
import type { ReviewAction, ReviewItem } from "./review";
import type {
  AccessAction, OperationLogAction, OperationLogPage, OptionalPermission, SettingsAction, SettingsStatus,
} from "./settings";
import type { AdminResult } from "@thunder-mcp/protocol";

interface PermissionRequest {
  permissions: OptionalPermission[];
}

declare global {
  const messenger: MailAPI & {
    tabs: {
      getCurrent(): Promise<{ id: number } | undefined>;
      create(options: { url: string }): Promise<unknown>;
    };
    permissions: {
      getAll(): Promise<{ permissions: string[] }>;
      contains(details: PermissionRequest): Promise<boolean>;
      request(details: PermissionRequest): Promise<boolean>;
      remove(details: PermissionRequest): Promise<boolean>;
      onAdded: { addListener(listener: (details: { permissions?: string[] }) => void): void };
      onRemoved: { addListener(listener: (details: { permissions?: string[] }) => void): void };
    };
    runtime: {
      id: string;
      getManifest(): { version: string; optional_permissions?: string[] };
      getBrowserInfo(): Promise<{ version: string }>;
      getURL(path: string): string;
      sendNativeMessage(host: string, message: object): Promise<unknown>;
      openOptionsPage(): Promise<void>;
      onInstalled: {
        addListener(listener: (details: { reason: string }) => void): void;
      };
      onMessage: {
        addListener(
          listener: (
            message: SettingsAction | ReviewAction | AccessAction | OperationLogAction,
            sender: { id?: string; url?: string; frameId?: number },
          ) => Promise<SettingsStatus | ReviewItem[] | { submitted: boolean } | AdminResult | OperationLogPage> | undefined,
        ): void;
      };
      sendMessage(message: SettingsAction): Promise<SettingsStatus>;
      sendMessage(message: AccessAction): Promise<AdminResult>;
      sendMessage(message: OperationLogAction): Promise<OperationLogPage>;
      sendMessage(message: Extract<ReviewAction, { type: "review.list" }>): Promise<ReviewItem[]>;
      sendMessage(message: Extract<ReviewAction, { type: "review.decide" }>): Promise<{ submitted: boolean }>;
    };
    storage: {
      local: {
        get(key: string): Promise<Record<string, unknown>>;
        set(items: Record<string, unknown>): Promise<void>;
        remove(key: string): Promise<void>;
      };
    };
  };
}
