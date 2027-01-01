// Exercise the actual HTTP endpoint, including the Streamable HTTP event format.
export function postMcp(port: number, token: string, data: object, headers: Record<string, string> = {}, path = "/mcp") {
  return fetch("http://127.0.0.1:" + port + path, {
    method: "POST",
    proxy: false, redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer " + token,
      "MCP-Protocol-Version": "2025-11-25",
      ...headers,
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(3000),
  });
}

export function parseMcpResponse(body: string) {
  const line = body.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : body);
}
