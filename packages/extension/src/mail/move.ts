import { MailError, type ItemResult } from "@thunder-mcp/protocol";
import type { Header, MailAPI, MoveListener } from "./api";
import { physical, snapshot } from "./messages";

export async function requireMove(api: MailAPI) {
  if (!api.messages.move || !api.messages.onMoved || !api.messages.onCopied ||
      !api.folders.getFolderCapabilities ||
      !await api.permissions?.contains({ permissions: ["messagesMove"] })) {
    throw new MailError("FORBIDDEN");
  }
}

// A copied message has a new id and the byte size may change between stores.
function sameMail(before: Header, after: Header) {
  return !after.external && after.headerMessageId === before.headerMessageId &&
    after.author === before.author && after.subject === before.subject &&
    after.date.getTime() === before.date.getTime();
}

interface Evidence {
  moved: boolean;
  destination: Header;
}

/** Observe only the exact one-message operation. Never retry a dispatched move. */
export async function moveVerified(
  api: MailAPI, source: Header, accountId: string, destinationId: string, timeoutMs = 10_000,
): Promise<ItemResult> {
  const { onMoved, onCopied } = api.messages;
  if (!onMoved || !onCopied || !api.messages.move) throw new MailError("FORBIDDEN");

  let record!: (event: Evidence) => void;
  const evidence = new Promise<Evidence>((resolve) => { record = resolve; });
  const listener = (moved: boolean): MoveListener => (before, after) => {
    const original = before.messages[0];
    const destination = after.messages[0];
    if (before.id || after.id || before.messages.length !== 1 || after.messages.length !== 1 ||
        !original || snapshot(original) !== snapshot(source) || !destination ||
        !physical(destination.folder, accountId) || destination.folder.id !== destinationId ||
        !sameMail(source, destination)) return;
    record({ moved, destination });
  };
  const moved = listener(true);
  const copied = listener(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    onMoved.addListener(moved);
    onCopied.addListener(copied);
    // Register first: Thunderbird can dispatch the event before move() settles.
    const issued = api.messages.move([source.id], destinationId, { isUserAction: true });
    const verify = async (): Promise<ItemResult> => {
      const [, event] = await Promise.all([issued, evidence]);
      const destination = await api.messages.get(event.destination.id);
      if (snapshot(destination) !== snapshot(event.destination)) return "unknown";
      try {
        const original = await api.messages.get(source.id);
        return snapshot(original) === snapshot(source) ? "copied_only" : "unknown";
      } catch (err) {
        // Network and permission errors are not evidence of source disappearance.
        const missing = (err as Error)?.message === "Message not found: " + source.id + ".";
        return event.moved && missing ? "moved" : "unknown";
      }
    };
    const deadline = new Promise<"unknown">((resolve) => {
      timer = setTimeout(() => resolve("unknown"), timeoutMs);
    });
    return await Promise.race([verify(), deadline]);
  } catch {
    return "unknown";
  } finally {
    clearTimeout(timer);
    onMoved.removeListener(moved);
    onCopied.removeListener(copied);
  }
}
