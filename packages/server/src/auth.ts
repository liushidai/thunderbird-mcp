import { timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { extensionOriginPattern } from "@thunder-mcp/protocol";

export function isExtensionOrigin(origin: string | null): origin is string {
  return !!origin && extensionOriginPattern.test(origin);
}

export function authorized(request: Request, token: string) {
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

// Pin only *after* the client has authenticated. An unauthenticated WebSocket
// must never be able to reserve the single profile slot.
export class OriginPin {
  private origin?: string;
  constructor(private readonly file?: string) {
    if (!file) return;
    try {
      const origin = readFileSync(file, "utf8").trim();
      if (!isExtensionOrigin(origin)) throw new Error("Invalid origin");
      this.origin = origin;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error("扩展配对记录无效或无法读取 " + file);
      }
    }
  }

  accepts(origin: string) {
    return isExtensionOrigin(origin) && (!this.origin || this.origin === origin);
  }

  claim(origin: string) {
    if (!this.accepts(origin)) return false;
    if (this.origin) return true;
    if (this.file) writeFileSync(this.file, origin + "\n", { flag: "wx", mode: 0o600 });
    this.origin = origin;
    return true;
  }
}
