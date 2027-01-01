import type { ReviewItem } from "../review";

export const operationLabels: Record<ReviewItem["kind"], [string, string]> = {
  trash: ["移入垃圾箱", "Move to Trash"],
  move: ["移动邮件", "Move messages"],
  archive: ["归档邮件", "Archive messages"],
  mark: ["更改已读状态", "Change read status"],
  tags: ["更改标签", "Change tags"],
  draft: ["创建草稿", "Create draft"],
  reply: ["创建回复草稿", "Draft reply"],
  send: ["发送邮件", "Send message"],
  delete: ["永久删除邮件", "Delete permanently"],
  emptyTrash: ["清空垃圾箱", "Empty Trash"],
};
