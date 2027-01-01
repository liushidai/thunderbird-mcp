// Only the extension's own review tab receives this projection. It never owns
// the execution plan, message IDs, or a method for editing pending operations.
export interface ReviewItem {
  reviewId: string;
  operationId: string;
  clientId: string;
  kind: "trash" | "move" | "archive" | "mark" | "tags" | "draft" | "reply" | "send" | "delete" | "emptyTrash";
  accountName: string;
  folderName: string;
  destinationName: string;
  expiresAt: number;
  messages: { author: string; subject: string; date: string }[];
  /** Full message count when the trash preview shows only the first 20. */
  total?: number;
  details?: string;
  /** Localized at the source so a language switch never rewrites user-provided text. */
  detailsEn?: string;
  compose?: {
    from: string;
    to: string[];
    cc: string[];
    bcc?: string[];
    subject: string;
    body: string;
  };
}

export type ReviewAction =
  | { type: "review.list" }
  | { type: "review.decide"; reviewId: string; decision: "approve" | "reject" };

export const REVIEW_PAGE = "review/index.html";

export async function notifyReview(): Promise<void> {
  await messenger.tabs.create({ url: messenger.runtime.getURL(REVIEW_PAGE) });
}
