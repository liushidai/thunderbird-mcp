import { configDir, setup } from "../packages/server/src/config";
import { compileHelper, helperConfig } from "./build-helper";
import { registerNativeHost, unregisterNativeHost } from "./native-registration";

try {
  const host = helperConfig(configDir());
  if (process.argv[2] === "--unregister") {
    console.log(unregisterNativeHost(host) ? "已注销配对助手，保留本地配置。" : "此版本未注册配对助手。");
  } else {
    const { created } = setup();
    console.log(created ? "已生成 Thunder MCP 私有配置" : "已有私有配置，保留原有密钥");
    compileHelper(host);
    registerNativeHost(host);
    console.log("已注册本机配对助手。启动服务后，在 Thunderbird 的扩展设置中点击「允许配对」。");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : "初始化失败");
  process.exitCode = 1;
}
