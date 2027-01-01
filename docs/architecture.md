# Thunder MCP 1.2 架构

**简体中文** | [English](architecture.en.md)

[使用指南](../README.md) · [版本记录](../CHANGELOG.md)

## 运行边界

每个本机用户运行一个常驻服务，支持多个 MCP 客户端。一个服务只配对一个 Thunderbird 配置文件。首次配对时，Thunderbird 按需启动本机配对助手。扩展主动发起 WebSocket 连接，所有邮件操作均由 Thunderbird 的 MailExtension API 执行。服务无需 IMAP 或 SMTP 密码。

```mermaid
flowchart TB
  A["本机 MCP 客户端"] -->|Streamable HTTP| M
  H["当前用户的本机配对助手"]
  A -->|stdio| L["配对助手的 stdio 模式"]
  L -->|Streamable HTTP| M
  subgraph S["Bun.serve · 127.0.0.1"]
    M["/mcp · Bearer 令牌"] --> P["工具注册与账户范围"]
    P --> G["请求关联、超时与取消"]
    G --> W["/bridge · 已配对连接"]
    P --> D["下载文件"]
    W <--> X["接入开关、客户端与令牌管理"]
  end
  subgraph T["Thunderbird"]
    B["扩展后台"] <-->|WebSocket| W
    B <-->|Native Messaging| H
    O["本机扩展设置"] <--> B
    B --> R["只读查询与短期引用"]
    B --> J["待确认操作和结果记录"]
    J --> U["本机审阅页"]
    U -->|本人批准| E["核对清单和权限"]
    J -->|允许自动执行| E
    E --> F["MailExtension API"]
    R --> F
    E --> J
  end
```

采用 [MCP SDK 的 HTTP 处理器](https://ts.sdk.modelcontextprotocol.io/v2/serving/web-standard.html) 和 [Bun WebSocket](https://bun.com/docs/runtime/http/websockets)。每个客户端使用自己的令牌和账户范围，所有客户端共用一条扩展连接。服务离线时 URL 不会自动拉起进程。启用 MCP 接入后，即使扩展离线，服务仍可响应初始化、列出工具和 `mail_status`。Codex、OpenCode、DeepSeek Harness、VS Code 和 Cursor 的接入示例见[使用指南](../README.md#连接-mcp-客户端)。

## 源码位置

```text
packages/
├── server/src/
│   ├── main.ts                 进程生命周期
│   ├── config.ts               私有配置和凭据校验
│   ├── access.ts               本机接入开关、客户端、权限与令牌管理
│   ├── http.ts                 唯一监听器、路径与身份分发
│   ├── auth.ts                 令牌校验及扩展来源绑定
│   ├── bridge/                 连接、握手、心跳和请求关联
│   ├── mail/                   账户范围、响应复查、附件落盘
│   └── mcp/register.ts         MCP 工具、输入输出和错误映射
├── extension/
│   ├── manifest.json           Manifest V2 持久后台及可选权限
│   ├── src/
│   │   ├── background.ts       配对恢复及本地界面消息
│   │   ├── confirmation.ts     10 类写操作的确认设置和权限检查
│   │   ├── bridge/             WebSocket 客户端和请求分发
│   │   ├── mail/               账户、查询、短期引用、附件、移动、删除与撰写
│   │   ├── operations/         待确认清单、串行执行、去重回执与本地日志
│   │   └── ui/                 设置页和本机审阅页
│   └── tests/                  扩展隔离测试
└── protocol/src/
    ├── index.ts                版本、帧格式、身份验证
    ├── admin.ts                仅供已配对扩展使用的接入管理消息
    └── mail.ts                 Zod 命令、结果和错误类型
scripts/
├── native-host.ts              查找并核实本机服务，处理配对请求
├── native-registration.ts      注册和注销当前用户的配对助手
├── pairing.ts                  独立配对助手入口
├── build-helper.ts             编译用于源码安装的配对助手
├── setup.ts                    初始化开发环境并安装配对助手
├── build-extension.ts          构建扩展
├── release.ts                  打包发行版及源码
├── release-version.ts          同步发布版本
└── desktop.ts                  Windows、macOS 和 Linux 安装、启动和卸载
tests/
├── contract/                   协议契约
├── integration/                多客户端、连接、附件和错误
├── thunderbird/                临时配置、合成邮件和回环 SMTP 接收器
└── desktop/                    发行包安装和卸载验收
```

依赖方向为 `server → protocol ← extension`。两端不直接引用对方的生产代码。Zod 在运行时校验命令和结果，协议中没有任意脚本执行、修改权限或对待确认清单投票的远程入口。

## 身份和数据

- HTTP 仅绑定 IPv4 回环地址，检查 Host、端口、路径、请求大小和 Bearer 凭据。拒绝网页 Origin 和 URL 查询参数。本机传输不提供 TLS，勿转发到公网或局域网。
- 扩展使用独立密钥。握手中的 HMAC-SHA256 证明绑定随机数、角色、扩展和协议版本以及 Thunderbird 版本。首次通过验证后记录扩展来源。其他配置文件无法替换已连接的扩展。
- `clientId` 与 `accountIds` 由服务依据令牌注入，不接受客户端自行声明。主令牌可按配置限制账户。附加客户端默认隐藏修改工具。共享一个令牌的会话会拥有相同的客户端身份。
- 配对密钥和服务凭据保存在用户私有目录。扩展通过 `storage.local` 保存配对设置、确认策略、操作回执和日志。日志不记录邮件内容和凭据。正文和预览只在内存中短期处理，显式下载、保存的草稿和实际邮件由各自的存储位置保留。
- 扩展需要 `accountsRead`、`messagesRead`、`nativeMessaging`、本地存储及回环连接。可选权限包括移动邮件（`messagesMove`）、标记和标签（`messagesUpdate`）、永久删除和清空垃圾箱（`messagesDelete`）、草稿（`compose` 与 `compose.save`）。发送还需要 `compose.send`。永久删除权限默认关闭，独立于移动权限。

### 配对与接入管理

各平台的发行版将本机配对助手 `net.thundermcp.pairing` 和服务编译为同一个程序，Windows 上为 `thunder-mcp.exe`，macOS 和 Linux 上为 `thunder-mcp`。安装脚本为当前用户注册助手，卸载脚本只注销指向该版本的注册。源码用户可用 `bun run setup` 编译并注册独立助手 `thunder-mcp-pairing`（Windows 上为 `thunder-mcp-pairing.exe`），用 `bun run setup --unregister` 单独注销。助手的注册清单只允许 Thunder MCP 的扩展 ID。

扩展后台通过 Thunderbird 的 [Native Messaging 接口](https://webextension-api.thunderbird.net/en/mv2/runtime.html) 与助手通信。首次配对分为两步。

1. **发现服务。** 设置页可见时，扩展后台通过 `discover` 请求助手核实本机服务。助手只探测私有配置指定的回环端口，检查扩展来源，再用 `/bridge` 握手验证服务端证明。探测不会建立邮件会话。服务离线时扩展自动重试。核验成功后，助手只返回就绪状态和端口，设置页显示实际回环地址和数据共享范围。
2. **用户授权。** 用户点击“允许配对”后，扩展后台用已发现的端口发送 `pair` 请求。助手重新核对端口和服务身份，再通过专用管道向扩展后台返回配对密钥。密钥不交给设置页，也不通过 HTTP 或 WebSocket 发送。扩展保存配对信息并建立经过身份验证的桥接连接。已有的 1.1.0 配对继续有效。

`discover` 和 `pair` 只用于本机助手。它们既不是 MCP 工具，也不能通过桥接协议调用。

`/mcp` 只向持有有效 Bearer 令牌的客户端提供工具。授权管理由扩展设置页发起，经过扩展后台和已验证的 `/bridge` 连接，使用独立的 `admin` 和 `adminResult` 帧。MCP 客户端没有相应管理工具。暂停接入后 `/mcp` 返回 HTTP 403，管理员仍可通过配对连接恢复接入。

“令牌管理”可管理 `default` 和最多 32 个附加客户端的令牌、账户范围和修改权限。附加客户端默认只读，删除令牌时一并移除该客户端配置。`default` 可以禁用，不能删除。

桥接协议 v6 新增两个管理命令。`listTokens` 只返回状态和权限摘要，复制凭据时才单独申请令牌。`setTokenEnabled` 修改单个客户端的 `tokenEnabled`，主令牌的开关保存在配置根节点。旧配置缺少该字段时视为启用。禁用后，HTTP 请求返回 401，助手拒绝生成和使用该客户端的 stdio 配置。重置令牌不改变启用状态，全局暂停也不改变各令牌的开关。

“AI 快速配置”默认仅用于当前项目，可切换到当前用户的全局配置。提示词让本机 AI 调用已注册助手的 `mcp-config <客户端名称>` 命令，合并输出的 stdio 配置项 `{ command, args }`，再用 `mail_status` 验证连接。提示词和输出均不含令牌。

MCP 客户端通过 stdio 启动助手。助手根据绑定标识在本机读取对应令牌，将请求转发到已运行的 HTTP 服务，沿用该客户端的账户范围和权限。重置令牌或移除客户端会使原绑定失效。手动配置仍可直接使用 HTTP。

管理写入使用版本号避免旧页面覆盖新设置。服务核对磁盘内容，通过临时文件替换配置，成功后立即切换访问权限。服务停止使用旧请求处理器，扩展重建邮件会话。旧引用、游标、草稿发送资格和待审清单随之失效。读取设置或复制凭据不会重置会话。

### 桥接协议 v6

1.2.4 沿用 1.1.0 和 1.2.3 的桥接协议 v6。单击配对不改变 MCP 工具、回执格式或默认授权。桥接协议版本与 MCP 客户端使用的传输方式相互独立。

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
3. 改动申请先固定内容，以客户端身份、账户授权和操作编号去重。操作记录保留摘要及回执，不保存邮件内容。扩展同时最多持有 8 个待处理清单，重叠目标不能重复申请。确认页只接受可信本地用户交互。
4. 需要确认的请求在批准前断线、超时或被拒绝均不执行。所有请求在写入前都要全批预检，按执行项记录结果。清空垃圾箱时整批算作一项。写入开始前先将该项标为未知，遇错停止。重启后不恢复未确认的清单，也不重试结果不明的写入。
5. [Thunderbird 消息 API](https://webextension-api.thunderbird.net/en/mv2/messages.html) 的邮件 ID 在移动或重启后会失效。移动时可能只产生副本，扩展核对移动事件、源和目标位置，区分完成、仅复制和未知。
6. [撰写接口](https://webextension-api.thunderbird.net/en/mv2/compose.html) 创建纯文本草稿和原生回复。发送只接受同客户端、同一连接、仍打开且未变动的草稿。保存的验证信息在 30 分钟后失效，最多 32 项。发送前核对身份、收件人、正文及附件，发送边界再次验证并消费一次性记录。带有附件、特殊收件人、加密设置或用户修改的草稿需自行核对，手动发送。

### 操作确认

扩展为移动、归档、已读状态、标签、新草稿、回复草稿、发送、移入垃圾箱、永久删除、清空垃圾箱分别保存确认设置。10 项默认执行前询问。升级时沿用 `deletionConfirmations` 中已有的三项选择，其他七项仍需人工确认。

只有用户能在本机设置页将已授权操作改为自动执行。用户需阅读警告并确认风险。设置适用于所有已获相应权限的客户端。自动执行跳过审阅页，仍需检查账户范围、权限、重复请求和邮件快照。起草与发送使用不同的操作编号和确认设置。

等待确认的请求不会自动获批。执行队列在每一项写入前复核自动执行资格。恢复确认或撤销任何必需权限会阻止相关操作继续自动执行，已发出的操作无法撤回。撤权会恢复受影响操作的确认，解除配对会恢复全部确认。

### 操作日志与回执

- `operationJournal` 保留 24 小时的请求摘要和回执，用于 `mail_operation_status` 查询和防止重复执行。关闭日志或修改保留期都不会改变这 24 小时的期限。
- **操作日志** 默认保留 90 天，可选长期（不自动过期）、30 天、7 天、24 小时或关闭。超过 24 小时的记录按天分组，仅保存时间、客户端、操作类型、数量、确认方式、状态及操作编号。旧记录未保存确认方式时显示“未记录”。日志不含邮件内容、账户授权范围、请求摘要或密钥，只有本机扩展设置页能获取日志列表。
- 缩短保留期会清理超期记录。关闭时清空可见日志并停止记录，重新开启后仅记录新申请。日志不增加 MCP 工具，也不改变回执格式。

### 永久删除的范围和回执

`mail_trash_request` 只申请移动邮件。下面两个工具都需要独立授权 `messagesDelete`。启用确认且有邮件待删除时，本机审阅页会显示账户、文件夹和邮件数量。用户可以直接拒绝，批准前必须勾选不可撤销的风险提示并确认。MCP 客户端无法代为勾选或批准。

| MCP 工具 | 请求范围 | 回执 |
|---|---|---|
| `mail_delete_permanently_request` | `operationId` 和 `refs` 指定同一真实文件夹中的 1 到 20 封邮件。可从收件箱等文件夹直接跳过垃圾箱删除，也可删除垃圾箱里的邮件 | `kind` 为 `delete`，逐封返回结果，成功为 `deleted` |
| `mail_empty_trash_request` | `operationId` 和 `accountId` 指定一次账户级申请。扩展定位该账户唯一的真实垃圾箱，固定申请时的直属邮件清单，排除子文件夹和后到邮件 | `kind` 为 `emptyTrash`，`total` 为快照中的邮件数，`results` 只含一个整批结果。全部成功时为 `["deleted"]` |

清空时审阅页最多展示前 20 封，实际操作覆盖全部 `total` 封。超过 50,000 封时整项拒绝并返回 `TOO_LARGE`，不截断清单。若没有直属邮件，则无需审批或写入，直接返回 `state: "completed"`、`total: 0` 和 `results: []`。

清空前，扩展复查删除权限、文件夹和快照中的每封邮件。若其中一封已移走或无法核实，则中止整批操作。核验通过后只向 `messages.delete` 提交快照中的 ID。扩展要同时核实 API 调用成功、`messages.onDeleted` 事件覆盖全部目标，才会报告 `deleted`。调用后若证据不完整，结果为 `unknown`，不会自动重试。

## 验收范围

常规测试覆盖隔离协议、错误、超时、凭据、权限与操作状态。实机验收先在临时配置中加载原始 XPI，再通过测试副本驱动选项和审阅页面。测试副本预授可选权限，审阅决定从测试页面发送，真实点击限制由独立测试验证。测试邮件只来自临时本地文件夹，SMTP 只监听本机且不转发。该验收不包括真实 IMAP 服务商或公网 SMTP 投递。
