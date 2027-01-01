import { expect, test } from "bun:test";
import { connectionTemplate, setupPrompt, templateParts } from "../../packages/extension/src/ui/options/templates";

test("setup prompts use registered local helpers, a single client argument and explicit scope", () => {
  for (const [platform, location] of [
    ["Win32", "HKCU\\Software\\Mozilla\\NativeMessagingHosts\\"],
    ["MacIntel", "~/Library/Mozilla/NativeMessagingHosts/"],
    ["Linux x86_64", "~/.mozilla/native-messaging-hosts/"],
  ] as const) {
    const zh = setupPrompt("project", "work-1_2", platform);
    const en = setupPrompt("global", "work-1_2", platform, (_, english) => english);
    expect(zh).toContain("不改全局配置");
    expect(en).toContain("Leave project settings unchanged");
    for (const prompt of [zh, en]) {
      expect(prompt).toContain(location + "net.thundermcp.pairing");
      expect(prompt).toContain("mcp-config work-1_2");
      expect(prompt).toContain("stdio");
      expect(prompt).toContain("mail_status");
      expect(prompt).not.toMatch(/\n|Bearer|<TOKEN>|THUNDER_MCP_TOKEN|config\.json/);
    }
  }
  for (const input of ["", "default\n--help", "a && b", "a".repeat(65)]) {
    expect(() => setupPrompt("project", input, "Win32")).toThrow();
  }
});

test("all six previews preserve the copied template and highlight the entire credential placeholder", () => {
  const variable = "THUNDER_MCP_TOKEN_WORK_D1_U2";
  for (const [format, placeholder] of [
    ["generic", "<TOKEN>"],
    ["codex", variable],
    ["opencode", "{env:" + variable + "}"],
    ["dsh", "${credential:" + variable + "}"],
    ["cursor", "${env:" + variable + "}"],
    ["vscode", "${" + variable + "}"],
  ] as const) {
    const zh = connectionTemplate(format, 48123, "work-1_2");
    const en = connectionTemplate(format, 48123, "work-1_2", (_, english) => english);
    expect(en.text).toBe(zh.text);
    const parts = templateParts(zh.text);
    expect(parts.map(part => part.text).join("")).toBe(zh.text);
    expect(parts.filter(part => part.kind === "variable").map(part => part.text)).toEqual([placeholder]);
    expect(parts.some(part => part.kind === "key")).toBe(true);
    expect(parts.some(part => part.kind === "value" && part.text.includes("http://127.0.0.1:48123/mcp"))).toBe(true);
    if (format === "codex" || format === "opencode") {
      expect(parts[0]).toEqual({ kind: "command", text: format + " mcp add" });
    }
    expect(zh.hint).toContain("原始令牌");
    expect(en.hint).toContain("raw token");
    expect(en.hint).not.toMatch(/[\u4e00-\u9fff]/);
    for (const hint of [zh.hint, en.hint]) {
      expect(hint).toContain(format === "generic" ? "<TOKEN>" : variable);
    }
  }
});

test("empty, unrecognized and multiline content round-trip as plain text", () => {
  for (const text of ["", "    ", "\r\n # 中文 '<script>'\r\n", "  \t\"<TOKEN> and <TOKEN>\"  "]) {
    expect(templateParts(text).map(part => part.text).join("")).toBe(text);
  }
});
