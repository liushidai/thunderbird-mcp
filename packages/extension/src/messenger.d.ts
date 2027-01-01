import type { MailAPI } from "./mail";
import type { ReviewAction, ReviewItem } from "./review";
import type { OptionalPermission, SettingsAction, SettingsStatus } from "./settings";

interface PermissionRequest {
  permissions: OptionalPermission[];
}

declare global {
  const messenger: MailAPI & {
    tabs: { create(options: { url: string }): Promise<unknown> };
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
      openOptionsPage(): Promise<void>;
      onInstalled: {
        addListener(listener: (details: { reason: string }) => void): void;
      };
      onMessage: {
        addListener(
          listener: (
            message: SettingsAction | ReviewAction,
            sender: { id?: string; url?: string; frameId?: number },
          ) => Promise<SettingsStatus | ReviewItem[] | { submitted: boolean }> | undefined,
        ): void;
      };
      sendMessage(message: SettingsAction): Promise<SettingsStatus>;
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
