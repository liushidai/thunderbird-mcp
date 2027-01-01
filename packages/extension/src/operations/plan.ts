import type { ReviewItem } from "../review";
import type { ItemResult } from "@thunder-mcp/protocol";

export interface Plan {
  preview: Omit<ReviewItem, "reviewId" | "operationId" | "clientId" | "expiresAt">;
  locks: string[];
  validate(): Promise<void>;
  run(index: number, stopped?: () => boolean): Promise<ItemResult>;
}
