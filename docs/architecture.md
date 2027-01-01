# Thunder MCP 1.0 架构

**简体中文** | [English](architecture.en.md)

[使用指南](../README.md) · [版本记录](../CHANGELOG.md)

## 运行边界

每个本机用户运行一个 Bun 进程，支持多个 MCP 客户端。一个服务只配对一个 Thunderbird 配置文件。扩展主动发起 WebSocket 连接，所有邮件操作均由 Thunderbird 的 MailExtension API 执行。服务无需 IMAP 或 SMTP 密码。

```mermaid
flowchart TB
  A["Codex 等 MCP 客户端"] -->|Streamable HTTP| M
  subgraph S["Bun.serve · 127.0.0.1"]
    M["/mcp · Bearer 令牌"] --> P["工具注册与账户范围"]
    P --> G["请求关联、超时与取消"]
    G --> W["/bridge · 已配对连接"]
    P --> D["下载文件"]
  end
  subgraph T["Thunderbird"]
    B["扩展后台"] <--> W
    B --> R["只读查询与短期引用"]
    B --> J["待确认操作和结果记录"]
    J --> U["本机审阅页"]
    U -->|本人批准| E["核对清单和权限"]
    E --> F["MailExtension API"]
    R --> F
    E --> J
  end
```

采用 [MCP SDK 的 HTTP 处理器](https://ts.sdk.modelcontextprotocol.io/v2/serving/web-standard.html) 和 [Bun WebSocket](https://bun.com/docs/runtime/http/websockets)。多个客户端共用一条扩展连接。每个 HTTP 请求独立创建工具实例，扩展连接在工厂外共享。服务离线时 URL 不会自动拉起进程。扩展离线时服务仍可响应初始化、列出工具和 `mail_status`。

## 源码位置

```text
packages/
├── server/src/
│   ├── main.ts                 进程生命周期
│   ├── config.ts               私有配置和凭据校验
│   ├── http.ts                 唯一监听器、路径与身份分发
│   ├── auth.ts                 令牌校验及扩展来源绑定
│   ├── bridge/                 连接、握手、心跳和请求关联
│   ├── mail/                   账户范围、响应复查、附件落盘
│   └── mcp/register.ts         MCP 工具、输入输出和错误映射
├── extension/
│   ├── manifest.json           Manifest V2 持久后台及可选权限
│   ├── src/
│   │   ├── background.ts       配对恢复及本地界面消息
│   │   ├── bridge/             WebSocket 客户端和请求分发
│   │   ├── mail/               账户、查询、短期引用、附件、移动与撰写
│   │   ├── operations/         待确认清单、串行执行、去重与收据
│   │   └── ui/                 设置页和本机审阅页
│   └── tests/                  扩展隔离测试
└── protocol/src/
    ├── index.ts                版本、帧格式、身份验证
    └── mail.ts                 Zod 命令、结果和错误类型
scripts/                        配置初始化、扩展打包、Windows 分发
tests/
├── contract/                   协议契约
├── integration/                多客户端、连接、附件和错误
├── thunderbird/                临时配置、合成邮件和回环 SMTP 接收器
└── windows/                    发行包安装和卸载验收
```

依赖方向为 `server → protocol ← extension`。两端不直接引用对方的生产代码。Zod 在运行时校验命令和结果，协议中没有任意脚本执行、修改权限或对待确认清单投票的远程入口。

## 身份和数据

- HTTP 仅绑定 IPv4 回环地址，检查 Host、端口、路径、请求大小和 Bearer 凭据。拒绝网页 Origin 和 URL 查询参数。本机传输不提供 TLS，勿转发到公网或局域网。
- 扩展使用独立密钥。握手中的 HMAC-SHA256 证明绑定随机数、角色、扩展和协议版本以及 Thunderbird 版本。首次通过验证后记录扩展来源。其他配置文件无法替换已连接的扩展。
- `clientId` 与 `accountIds` 由服务依据令牌注入，不接受客户端自行声明。主令牌可按配置限制账户。附加客户端默认隐藏修改工具。共享一个令牌的会话会拥有相同的客户端身份。
- 配对密钥和服务凭据保存在用户私有目录。扩展通过 `storage.local` 保存配对设置和限时操作记录。日志不记录邮件和凭据。正文和预览只在内存中短期处理，显式下载、保存的草稿和实际邮件由各自的存储位置保留。
- 扩展必需 `accountsRead`、`messagesRead`、本地存储及回环连接。可选权限分别为 `messagesMove`、`messagesUpdate`、`compose` 与 `compose.save`、`compose.send`。用户授权不会让客户端跳过逐次确认。

### 协议 v5

```mermaid
sequenceDiagram
    participant E as 扩展
    participant S as 本机服务
    participant C as MCP 客户端
    E->>S: hello
    S->>E: challenge
    E->>S: authenticate
    S->>E: ready
    C->>S: 调用工具
    S->>E: request（新 UUID 和客户端范围）
    E->>S: result 或 error
    S->>C: 工具结果
    opt 超时或取消
        S->>E: cancel（原请求 ID）
    end
```

限制握手帧 4 KiB，扩展收到的业务帧 64 KiB，返回帧 2 MiB。同时最多 16 个在途调用。每个桥接请求单独分配 UUID，超时或断线时回收并忽略迟到响应。心跳周期 10 秒。断线后指数退避重连，最大间隔约 30 秒。关闭码 4400、4401、4406、4408、4409 分别代表格式错误、认证失败、版本不兼容、超时及连接占用。

## 邮件操作的约束

1. 搜索只查指定账户的真实文件夹。原生列表以单次可用游标分页。最多保留 32 条游标和 1000 个短期引用，5 分钟过期，连接关闭即清理。读取前后都核对邮件快照。HTML 借助 Thunderbird 自带工具转为文本。
2. 附件按 512 KiB 分块传输，单文件最大 20 MiB。服务核验偏移、大小、名称和范围，使用随机文件名前缀及排他创建，禁止任意路径。只在收到完整内容后写文件。
3. 改动申请先固定内容，以客户端身份、账户授权和操作编号去重。操作记录仅保存摘要及逐项状态。扩展同时最多持有 8 个待处理清单，重叠目标不能重复申请。确认页只接受可信本地用户交互。
4. 确认前断线、超时或拒绝均不执行。确认后全批预检，逐项执行并记录。写入开始前先将该项标为未知，遇错停止。重启后不恢复未确认的清单，也不重试结果不明的写入。
5. [Thunderbird 消息 API](https://webextension-api.thunderbird.net/en/mv2/messages.html) 的邮件 ID 在移动或重启后会失效。移动时可能只产生副本，扩展核对移动事件、源和目标位置，区分完成、仅复制和未知。
6. [撰写接口](https://webextension-api.thunderbird.net/en/mv2/compose.html) 创建纯文本草稿和原生回复。发送只接受同客户端、同一连接、仍打开且未变动的草稿。保存的验证信息在 30 分钟后失效，最多 32 项。发送前核对身份、收件人、正文及附件，发送边界再次验证并消费一次性记录。带有附件、特殊收件人、加密设置或用户修改的草稿需自行核对，手动发送。

## 验收范围

常规测试覆盖隔离协议、错误、超时、凭据、权限与操作状态。实机验收先在临时配置中加载原始 XPI，再通过测试副本驱动选项和审阅页面。测试副本预授可选权限，审阅决定从测试页面发送，真实点击限制由独立测试验证。测试邮件只来自临时本地文件夹，SMTP 只监听本机且不转发。该验收不包括真实 IMAP 服务商或公网 SMTP 投递。
