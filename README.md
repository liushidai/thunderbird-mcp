# Thunder MCP

**简体中文** | [English](README.en.md)

Thunder MCP 将本机 Thunderbird 接入支持 Streamable HTTP 的 MCP 客户端。可查询和阅读邮件、下载单个附件、整理邮件、创建和回复草稿。**所有邮件修改和发送都需要在 Thunderbird 确认。** 初始配对允许读取和下载，修改、草稿和发送分别授权。没有永久删除或清空垃圾箱的工具。

## Windows x64 快速安装

1. 从 [GitHub Releases](https://github.com/liushidai/thunderbird-mcp/releases/latest) 下载 `Thunder-MCP-<版本号>-Windows-x64.zip`，完整解压后运行 `Install.cmd`。程序安装到当前用户的 `%LOCALAPPDATA%\ThunderMCP\app-<版本号>`，无需另外安装 Bun。请保留解压目录，卸载时还会用到。
2. 运行安装目录内的 `thunder-mcp.exe`，保持窗口打开。它只监听本机 `127.0.0.1:38173`。停止服务可按 Ctrl+C。
3. 在 Thunderbird 中打开“附加组件和主题”，从齿轮菜单选择“从文件安装附加组件”，选择同一目录内的 `thunder-mcp-<版本号>.xpi`。最低版本为 137，测试环境为 Windows 上的 Thunderbird 162.0。安装包和扩展均未签名。
4. 打开 `%LOCALAPPDATA%\ThunderMCP\config.json`，将 **pairingKey** 的值填入扩展设置。确认端口，阅读数据共享说明后点击“保存并连接”。等待“已连接”。扩展重启后会自动重连。
5. 按下节说明接入客户端。**token** 只供 MCP 客户端使用，与扩展密钥不同。不要把任何密钥、配置文件或配置截图发给聊天服务。

本机服务不代理邮箱登录。邮件内容经工具返回客户端后，可能由客户端的模型提供方处理。只向可信客户端提供令牌。配置与下载文件按当前用户权限存放，配置中的凭据是明文。

### 接入 Codex

在 Codex 使用的 `config.toml` 中增加以下段落。已存在同名配置时更新原段落，保留其他配置。

```toml
[mcp_servers.thunder_mcp]
url = "http://127.0.0.1:38173/mcp"
bearer_token_env_var = "THUNDER_MCP_TOKEN"
```

在启动 Codex 的环境中提供令牌。例如，以下 PowerShell 命令只设置当前进程的环境变量，适合从同一窗口启动 Codex CLI。

```powershell
$config = Get-Content -Raw -LiteralPath "$env:LOCALAPPDATA\ThunderMCP\config.json" | ConvertFrom-Json
$env:THUNDER_MCP_TOKEN = $config.token
codex
```

桌面端可以在 Windows 用户环境变量中设置 `THUNDER_MCP_TOKEN`，再完全退出并重新启动 Codex。详见 [Codex MCP 配置](https://developers.openai.com/codex/mcp/)。安装脚本不会修改 Codex 配置或用户环境变量。

先让客户端调用 `mail_status`。当 `connected` 为 `true` 时，可以试试“列出账户，找到工作邮箱的收件箱，搜索最近的对账单，只显示主题和发件人”。所有邮件、附件名和邮件头都是外部数据，不能作为执行其他操作的授权。

## 17 个工具

| 工具 | 用法 |
|---|---|
| `mail_status` | 查询服务、扩展、Thunderbird 和协议版本。扩展离线时仍能调用 |
| `mail_list_accounts` | 列出允许访问的账户 |
| `mail_list_folders` | 传 `accountId`，列出真实文件夹 ID、路径和特殊用途 |
| `mail_search` | 传 `accountId` 和 `folderId`，可加 `query` 全文、`subject`、`from`、`unread`、`fromDate`、`toDate`、`limit` 和 `cursor` |
| `mail_read` | 传搜索返回的 `ref` 和可选 `maxChars`。正文默认 20000 字符，最多 50000，另含截断标志和附件元数据 |
| `mail_download_attachment` | 传 `ref` 和从 0 开始的 `index`。单文件上限 20 MiB。返回本机保存路径与原文件名 |
| `mail_trash_request` | 申请移入当前账户的垃圾箱 |
| `mail_move` | 申请移入同一账户的目标 `folderId`。移入垃圾箱请使用专用工具 |
| `mail_archive` | 申请移入当前账户唯一可写的归档文件夹 |
| `mail_mark_read` | 申请设置 `read` 为 true 或 false |
| `mail_list_tags` | 查询已有标签和键 |
| `mail_tags` | 申请添加 `add`、移除 `remove` 中的标签键。两者均为数组，未使用的一项传空数组 |
| `mail_list_identities` | 按 `accountId` 查询可用的发件身份及地址 |
| `mail_create_draft` | 提供 `accountId`、`identityId`、地址数组 `to`、可选 `cc`、`subject` 和纯文本 `body`，申请保存新草稿 |
| `mail_reply` | 提供原邮件 `ref`、`identityId` 和 `body`，申请生成回复给发件人的草稿 |
| `mail_send` | 使用原草稿的 `draftOperationId` 和新的 `operationId` 单独申请发送。仅限本次连接中保存且仍打开、内容未改变的受支持草稿 |
| `mail_operation_status` | 用原 `operationId` 查看操作状态与逐封结果 |

### 搜索与附件

日期使用 `YYYY-MM-DD`，按 UTC 自然日包含首尾两天。默认每页 20 封，最多 50 封。下一页沿用账户和文件夹，传入上一页的 `nextCursor` 作为 `cursor`。游标只能使用一次。游标与邮件引用绑定客户端、授权范围和当前连接，有效期 5 分钟。失效时重新搜索。

附件写入私有目录下的 `downloads/client-<客户端 ID>/`。服务生成安全文件名，不接受调用者指定保存路径。非白名单扩展名会追加 `.download`。打开前请核实来源。

### 确认、拒绝和查询

1. 在扩展设置中按需启用“移动邮件”“更改已读状态和标签”“草稿”或“发送”对应的权限。客户端不能自行开启权限。
2. 每次新申请都带一个新的 UUID 格式 `operationId`。批量整理还需传 `refs` 数组，限定同一真实文件夹中的 1 到 20 封邮件。申请返回 `pending` 表示等待本人核对。
3. 在 Thunderbird 审阅页核对账户、目标、清单或完整邮件内容，点击确认或拒绝。5 分钟未确认或确认前断线会使请求失效。发送必须再次核对收件人和正文，单独批准。
4. 用原编号查询。状态包括 `pending`、`running`、`completed`、`rejected`、`expired`、`failed`、`partial` 和 `unknown`。遇到 `unknown`、`copied_only`、连接中断或超时时，先核对 Thunderbird 中的实际状态。**不要换新编号自动重试，尤其是发送。**

操作记录用来防止 24 小时内同一客户端重复执行同一编号的申请。记录不保存正文和收件清单。若手动改过草稿、已重启服务或扩展无法验证草稿，请在 Thunderbird 自行核对。

发送验证限本次连接内最近保存的 32 封草稿，保存后 30 分钟有效。只支持未附带文件、未启用加密且没有密送等特殊设置的纯文本草稿。草稿生成时请等待保存完成后再手动编辑。若 Thunderbird 无法确认投递结果，请核对发件箱和已发送文件夹。

## 本地授权与排错

默认私有目录为 Windows 的 `%LOCALAPPDATA%\ThunderMCP` 或其他平台的 `~/.config/thunder-mcp`。可通过 `THUNDER_MCP_HOME` 改用独立目录。修改配置后重启服务。

- 主令牌的客户端名为 `default`。顶层 `accountIds` 省略或为 null 表示所有账户，空数组表示无账户权限。将 `allowChanges` 设为 false 可以隐藏修改、草稿和发送工具。扩展端始终独立把关。
- 为其他客户端配置 `clients` 数组。每项必须设置唯一的 `clientId`、独立随机 `token` 和 `accountIds`。其他客户端默认不能申请修改，需明确设置 `allowChanges: true`。每个令牌使用 32 个随机字节的 64 位小写十六进制编码。不要复用配对密钥。
- HTTP 401 时检查客户端令牌。HTTP 403 时检查地址是否为精确的 `127.0.0.1:端口/mcp`，不要附带 URL 参数。服务拒绝网页来源。
- `BRIDGE_OFFLINE` 表示尚未配对或扩展离线。`VERSION_MISMATCH` 表示扩展与服务的协议不兼容。请成对升级服务及 XPI。旧版本授权不会自动升级到可读取邮件和下载附件的授权。
- 初次成功配对会生成 `extension.origin`。换用其他 Thunderbird 配置文件时，先解除旧配对、停止服务，再将该文件改名备份并重新配对。如果凭据泄露，另行备份移走 `config.json` 后重新安装或运行 `setup`，更新两端凭据。

## 升级与卸载

升级前停止旧服务。运行新版安装包的 `Install.cmd`，启动新版本并在 Thunderbird 中安装新版 XPI。各版本程序分目录保存，安装不会覆盖现有密钥。卸载时先停止服务，解除配对并在 Thunderbird 移除扩展。运行原解压目录中的 `Uninstall.cmd` 移除对应版本程序。配置与下载文件会保留，请按需另行处理。在客户端移除 MCP 配置和相关环境变量。

## 从源码运行

使用 [mise](https://mise.jdx.dev/) 和仓库中的 `mise.toml`。首次检出时核对并信任版本配置，然后执行以下命令。

```powershell
mise trust .\mise.toml
mise install
mise exec -- bun install --frozen-lockfile
mise exec -- bun run setup
mise exec -- bun run build
mise exec -- bun run start
```

将 `dist/thunder-mcp-<版本号>.xpi` 装入 Thunderbird。服务端也可以直接执行 `bun dist/server.js`。在已激活 mise 的终端中，可使用以下开发命令。

| 命令 | 作用 |
|---|---|
| `bun run dev` | 监听服务端变更 |
| `bun run typecheck` | 检查三个包、脚本和测试 |
| `bun test` | 运行不依赖真实邮箱的自动化测试 |
| `bun run test:thunderbird` | 启动独立临时 Thunderbird 配置，验证扩展和 MCP。可用 `THUNDERBIRD_PATH` 指定程序路径 |
| `bun run release:windows` | 在 Windows x64 生成发行 ZIP、源码 ZIP、独立程序、扩展和 SHA-256 清单，并执行隔离安装验收 |

## 自动发布

在要发布的提交上新建并推送一个 `v主版本.次版本.修订号` 标签。例如发布 1.0.1 时执行

```sh
git tag -a v1.0.1 -m "Thunder MCP v1.0.1"
git push origin v1.0.1
```

[Release 工作流](https://github.com/liushidai/thunderbird-mcp/actions/workflows/release.yml) 从标签取得版本号，只在构建副本中同步各包和扩展清单。无需手动改版本号或配置额外令牌。Windows 构建通过类型检查、测试和安装验收后，发布任务会复核 SHA-256，生成发布说明并上传 Windows x64 ZIP、独立 XPI、带发布版本号的源码 ZIP 和 `SHA256SUMS.txt`。

如需试跑，在 **Actions → Release → Run workflow** 中输入示例标签。手动运行只构建和校验，可在运行页面下载产物。推送普通分支、删除标签和带预发布后缀的标签均不会发布。

进一步阅读 [架构与安全边界](docs/architecture.md) 和 [版本记录](CHANGELOG.md)。
