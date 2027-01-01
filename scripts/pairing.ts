import { runNativeHost } from "./native-host";
import { runClientCommand } from "./client-setup";

if (process.argv[2] === "mcp-config" || process.argv[2] === "stdio") await runClientCommand();
else await runNativeHost();
