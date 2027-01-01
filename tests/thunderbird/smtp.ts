import { randomUUID } from "node:crypto";

// Bind the numeric loopback address, accept only this synthetic envelope and
// retain DATA in memory. This sink never resolves destinations or relays mail.
export function smtpSink() {
  const recipient = "sink-" + randomUUID() + "@example.invalid";
  const messages: string[] = [];
  type Session = { step: "hello" | "from" | "to" | "data" | "body"; input: string; body: string };
  const listener = Bun.listen<Session>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { step: "hello", input: "", body: "" };
        socket.write("220 localhost ESMTP fixture\r\n");
      },
      data(socket, bytes) {
        const s = socket.data;
        s.input += bytes.toString("latin1");
        if (s.input.length + s.body.length > 128 * 1024) {
          socket.end("552 Fixture message too large\r\n");
          return;
        }
        let end: number;
        while ((end = s.input.indexOf("\r\n")) >= 0) {
          const line = s.input.slice(0, end);
          s.input = s.input.slice(end + 2);
          if (s.step === "body") {
            if (line !== ".") {
              s.body += line.replace(/^\.\./, ".") + "\r\n";
              continue;
            }
            messages.push(s.body);
            s.body = "";
            s.step = "from";
          } else if (line === "QUIT") {
            socket.end("221 Bye\r\n");
            return;
          } else if (/^(EHLO|HELO) /i.test(line) || line === "RSET") {
            s.step = "from";
          } else if (s.step === "from" && /^MAIL FROM:\s*<receiver@example\.invalid>( |$)/i.test(line)) {
            s.step = "to";
          } else if (s.step === "to" && /^RCPT TO:\s*<([^>]+)>/i.exec(line)?.[1] === recipient) {
            s.step = "data";
          } else if (s.step === "data" && line === "DATA") {
            s.step = "body";
            socket.write("354 End with dot\r\n");
            continue;
          } else {
            socket.end("550 Only the isolated test envelope is accepted\r\n");
            return;
          }
          socket.write("250 localhost OK\r\n");
        }
      },
    },
  });
  return { port: listener.port, recipient, messages, stop: () => listener.stop(true) };
}
