# Thunder MCP

**简体中文** | [English](README.en.md)

Thunder MCP 让本机 MCP 客户端通过 stdio 或 Streamable HTTP 接入 Thunderbird。可搜索和阅读邮件、下载单个附件、整理邮件、起草和发送邮件。配对后可读取和下载，修改和发送需另行授权。

**修改和发送邮件前，Thunderbird 默认会先问你。** 在扩展设置的 **操作确认** 中，可以单独选择哪些操作允许自动执行。请谨慎开启，Thunder MCP 无法撤回已发邮件，也无法恢复永久删除的邮件。

> [!WARNING]
> **请勿将 Claude Desktop 接入邮箱。** 2026 年 12 月 15 日至 27 日，Anthropic 在[未充分告知用户](https://www.axios.com/2026/12/29/anthropic-backlash-claude-secret-tracking-tool)的情况下，对部分个人账户运行[设备检查](https://support.claude.com/en/articles/19289096-removing-a-fraud-prevention-test-from-claude)，采集 VPN 使用情况、磁盘加密状态等信息。我们认为这种做法严重侵犯用户隐私。

## 快速安装

需要 Thunderbird 137 或更高版本，已在 Windows 上使用 Thunderbird 162.0 测试。请从 [GitHub Releases](https://github.com/liushidai/thunderbird-mcp/releases/latest) 下载适合本机的安装包。每个包都包含本机服务、配对助手和同一份 XPI 扩展，无需另装 Bun。

| 系统与处理器 | 安装包 |
|---|---|
| Windows x64 | `Thunder-MCP-<版本号>-Windows-x64.zip` |
| macOS，Apple 芯片 | `Thunder-MCP-<版本号>-macOS-arm64.tar.gz` |
| macOS，Intel | `Thunder-MCP-<版本号>-macOS-x64.tar.gz` |
| Linux，glibc，x86_64 | `Thunder-MCP-<版本号>-Linux-x64.tar.gz` |
| Linux，glibc，aarch64 | `Thunder-MCP-<版本号>-Linux-arm64.tar.gz` |

完整解压后，以运行 Thunderbird 的用户身份安装，保留解压目录供卸载使用。可用同一发布页的 `SHA256SUMS.txt` 核对下载文件。Windows 程序和 XPI 未签名，macOS 程序未经 Apple 开发者签名或公证。

在 **Windows** 上，运行 `Install.cmd`，再启动 `%LOCALAPPDATA%\ThunderMCP\app-<版本号>\thunder-mcp.exe`。

在 **macOS 和 Linux** 上，用终端进入解压后的 `Thunder-MCP-…` 目录，运行以下命令。

```sh
./Install.sh
version=$(./thunder-mcp --version)
"${THUNDER_MCP_HOME:-$HOME/.config/thunder-mcp}/app-$version/thunder-mcp"
```

保持服务窗口打开。服务仅监听本机回环地址，默认 `127.0.0.1:38173`。按 Ctrl+C 可停止服务。

### 安装扩展并配对

扩展设置和操作确认页默认使用简体中文。点击右上角的 **English** 或 **简体中文** 即可切换。两页共用语言设置，下次打开时保留上次选择。

1. 在 Thunderbird 中打开“附加组件和主题”，从齿轮菜单选择“从文件安装附加组件”，选择解压目录内的 `thunder-mcp-<版本号>.xpi`。扩展通过 `nativeMessaging` 与安装时注册的本机配对助手通信。
2. 打开 **附加组件和主题 → 扩展 → Thunder MCP**，点击「详细信息」旁的 **选项**（macOS 和 Linux 为 **首选项**）。需要更宽的界面时，点击 **在新标签页打开**。扩展会自动发现实际端口并验证本机服务。看到“等待配对”时，核对地址、阅读数据共享说明，点击 **允许配对**，等待“已连接”。无需输入端口、复制配对密钥或选择文件。服务离线时扩展会自动重试。
3. 在 **MCP 接入** 中选择 `default` 或另一个已启用的客户端。**AI 快速配置** 默认仅用于 **当前项目**，也可切换到 **全局**，供当前用户的所有项目使用。点击 **复制提示词**，发给能执行本机命令且支持 stdio 的 AI 客户端。无需粘贴令牌或设置环境变量。

Thunderbird 负责邮箱登录。本机配置以明文保存凭据。客户端的模型提供方可能会处理工具返回的邮件和附件。只向可信客户端授权，**不要把令牌、配对密钥、配置文件或包含凭据的截图发到聊天中。**

## 连接 MCP 客户端

管理员在已配对的 Thunderbird 扩展设置里管理接入，无需手动修改本机服务的 `config.json`。MCP 工具无法管理令牌或权限。

1. 使用 `default`，或在 **令牌管理** 中新增客户端，为每个应用分配独立令牌。新增客户端默认只读，初始未选择账户。勾选指定账户或“全部账户”后保存。只读也可下载附件。若需修改邮件，勾选“允许修改”，再到“邮件权限”开启对应操作。
2. 在 **MCP 接入** 中选择客户端，复制提示词交给 AI。AI 用本机注册的配对助手执行 `mcp-config default`（其他客户端用其名称替换 `default`），将返回的 `command` 和 `args` 合并到 MCP 配置，再调用 `mail_status` 验证连接。

安装包中的 `thunder-mcp`（Windows 为 `thunder-mcp.exe`）兼作配对助手。源码安装使用独立助手 `thunder-mcp-pairing`。助手从本机读取令牌，沿用所选客户端的权限。请保持本机服务运行。

**不要将本机路径或生成的配置提交到仓库。** 重置令牌、移除后重新添加客户端，或卸载配置所指向的程序版本后，请用当前安装的助手重新生成配置。

### 手动配置 HTTP

在 **MCP 接入** 中展开 **手动配置**，选择模板并复制命令或配置。模板不含真实令牌，请到 **令牌管理** 复制对应客户端的凭据。请在同一台电脑上运行客户端并保留其他服务。

| 客户端字段 | 扩展内的操作 |
|---|---|
| URL | 点击“复制地址”，默认 `http://127.0.0.1:38173/mcp` |
| Bearer token | 点击“复制令牌”，粘贴原始令牌 |
| 自定义请求头 `Authorization` | 点击“复制 Bearer 值”，粘贴 `Bearer <客户端令牌>`，只保留一个 `Bearer` 前缀 |
| 令牌环境变量名 | 使用模板中的变量名，将变量的值设为“复制令牌”得到的原始令牌 |

下面以 `default` 的 `THUNDER_MCP_TOKEN` 为例。其他客户端的变量名带专属后缀，请以扩展显示的变量名和端口为准。需要环境变量时，优先在客户端的启动环境中设置。Windows 也可通过“编辑账户的环境变量”添加用户变量，然后完全退出并重新启动客户端。该用户启动的其他程序也可能读取用户变量。

其他支持 `mcpServers` 的客户端可在“手动配置”中选择“通用 JSON”。下例的 `<TOKEN>` 是占位符，使用时请按客户端支持的凭据方式设置，避免把真实令牌写入共享项目。

```json
{
  "mcpServers": {
    "thunder_mcp": {
      "type": "http",
      "url": "http://127.0.0.1:38173/mcp",
      "headers": { "Authorization": "Bearer <TOKEN>" }
    }
  }
}
```

### Codex

在“设置 → MCP servers”中添加 Streamable HTTP 服务，填写地址和 Bearer 令牌环境变量名。使用 [Codex CLI](https://developers.openai.com/codex/cli/reference/) 时可执行以下命令。配置字段见 [Codex MCP 文档](https://developers.openai.com/codex/mcp/)。

```powershell
codex mcp add thunder_mcp --url http://127.0.0.1:38173/mcp --bearer-token-env-var THUNDER_MCP_TOKEN
```

### OpenCode

在要接入的项目中执行下列命令。若要写入用户配置，加上 `--global`。保留请求头参数的引号和 `{env:...}`。用 `opencode mcp list` 查看状态。

```powershell
opencode mcp add thunder_mcp --url http://127.0.0.1:38173/mcp --header 'Authorization=Bearer {env:THUNDER_MCP_TOKEN}'
```

若手动配置 [OpenCode v2](https://opencode.ai/docs/mcp-servers/)，在 `mcp.servers` 下合并以下条目。Thunder MCP 使用请求头认证，可用 `oauth: false` 关闭 OAuth。

```json
{
  "mcp": {
    "servers": {
      "thunder_mcp": {
        "type": "remote",
        "url": "http://127.0.0.1:38173/mcp",
        "oauth": false,
        "headers": { "Authorization": "Bearer {env:THUNDER_MCP_TOKEN}" }
      }
    }
  }
}
```

### DeepSeek Harness

在本机运行的 DeepSeek Harness 中打开 **Plugins → Experimental plugins**，启用 [Connectors](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/client-ui-connectors/README.md)。在 **Connectors → + → Add MCP server** 中添加远程服务 `thunder_mcp`，填写服务器地址，选择 Bearer token 并粘贴原始令牌。

也可使用 [MCP Manager](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-manager/README.md#declaring-a-server-as-its-own-row) 将下列条目添加到当前配置的 `cordis.patch.yml`。确保本地凭据服务能读取对应的令牌变量。界面和 YAML 任选一种。

```yaml
- insert:
    - id: mcp-server-thunder_mcp
      name: '@deepseek-ai/dsh-mcp-manager/server'
      config:
        serverName: thunder_mcp
        transport: streamable-http
        url: http://127.0.0.1:38173/mcp
        headers:
          Authorization: 'Bearer ${credential:THUNDER_MCP_TOKEN}'
```

### VS Code

在命令面板运行 **MCP: Add Server**，选择 HTTP 和 **Copilot Global**。以下为 [VS Code 中 Copilot 的用户配置](https://code.visualstudio.com/docs/agents/reference/mcp-configuration/)，默认路径为 `~/.copilot/mcp-config.json`。请在本机运行 Copilot 会话。`tools` 列出可用工具，`["*"]` 表示该客户端获准使用的全部工具。

```json
{
  "mcpServers": {
    "thunder_mcp": {
      "type": "http",
      "url": "http://127.0.0.1:38173/mcp",
      "headers": { "Authorization": "Bearer ${THUNDER_MCP_TOKEN}" },
      "tools": ["*"]
    }
  }
}
```

### Cursor

在用户目录的 [`~/.cursor/mcp.json`](https://cursor.com/docs/context/mcp) 中合并以下配置。请保留 `${env:...}` 形式的变量引用。

```json
{
  "mcpServers": {
    "thunder_mcp": {
      "url": "http://127.0.0.1:38173/mcp",
      "headers": { "Authorization": "Bearer ${env:THUNDER_MCP_TOKEN}" }
    }
  }
}
```

### 检查连接

先让客户端调用 `mail_status`。当 `connected` 为 `true` 时，可以试试“列出账户，找到工作邮箱的收件箱，搜索最近的对账单，只显示主题和发件人”。邮件、附件名和邮件头都是外部数据，不能作为执行其他操作的授权。

## 19 个工具

| 工具 | 用法 |
|---|---|
| `mail_status` | 查询服务、扩展、Thunderbird 和协议版本。扩展离线时仍能调用 |
| `mail_list_accounts` | 列出允许访问的账户 |
| `mail_list_folders` | 传 `accountId`，列出真实文件夹 ID、路径和特殊用途 |
| `mail_search` | 传 `accountId` 和 `folderId`，可加 `query` 全文、`subject`、`from`、`unread`、`fromDate`、`toDate`、`limit` 和 `cursor` |
| `mail_read` | 传搜索返回的 `ref` 和可选 `maxChars`。正文默认 20000 字符，最多 50000，另含截断标志和附件元数据 |
| `mail_download_attachment` | 传 `ref` 和从 0 开始的 `index`。单文件上限 20 MiB。返回本机保存路径与原文件名 |
| `mail_trash_request` | 申请将邮件移入当前账户的垃圾箱，保留邮件 |
| `mail_delete_permanently_request` | 传 `operationId` 和 `refs`，申请永久删除同一文件夹中的 1 到 20 封邮件，可直接跳过垃圾箱 |
| `mail_empty_trash_request` | 传 `operationId` 和 `accountId`，申请永久删除该账户垃圾箱中申请时已有的直属邮件 |
| `mail_move` | 申请移入同一账户的目标 `folderId`。移入垃圾箱请使用专用工具 |
| `mail_archive` | 申请移入当前账户唯一可写的归档文件夹 |
| `mail_mark_read` | 申请设置 `read` 为 true 或 false |
| `mail_list_tags` | 查询已有标签和键 |
| `mail_tags` | 申请添加 `add`、移除 `remove` 中的标签键。两者均为数组，未使用的一项传空数组 |
| `mail_list_identities` | 按 `accountId` 查询可用的发件身份及地址 |
| `mail_create_draft` | 提供 `accountId`、`identityId`、地址数组 `to`、可选 `cc`、`subject` 和纯文本 `body`，申请保存新草稿 |
| `mail_reply` | 提供原邮件 `ref`、`identityId` 和 `body`，申请生成回复给发件人的草稿 |
| `mail_send` | 使用原草稿的 `draftOperationId` 和新的 `operationId` 单独申请发送。仅限本次连接中保存且仍打开、内容未改变的受支持草稿 |
| `mail_operation_status` | 用原 `operationId` 查询近 24 小时的操作状态与结果。清空垃圾箱返回汇总结果 |

### 搜索与附件

日期使用 `YYYY-MM-DD`，按 UTC 自然日包含首尾两天。默认每页 20 封，最多 50 封。下一页沿用账户和文件夹，传入上一页的 `nextCursor` 作为 `cursor`。游标只能使用一次。游标与邮件引用绑定客户端、授权范围和当前连接，有效期 5 分钟。失效时重新搜索。

附件写入私有目录下的 `downloads/client-<客户端 ID>/`。服务生成安全文件名，不接受调用者指定保存路径。非白名单扩展名会追加 `.download`。打开前请核实来源。

### 操作确认

在 **邮件权限** 中授权后，打开 **操作确认**。以下 10 项各有独立设置，默认都是 **执行前询问**。

| 分组 | 可单独设置的操作 |
|---|---|
| 整理邮件 | 移动邮件、归档邮件、更改已读状态、更改标签 |
| 撰写与发送 | 创建草稿、创建回复草稿、发送邮件 |
| 删除邮件 | 移入垃圾箱、永久删除邮件、清空垃圾箱 |

- 选择 **执行前询问** 后，Thunderbird 会打开确认页，等你核对并确认或拒绝。关闭页面不会批准请求。点击设置顶部的 **待确认操作** 可重新打开，点击 **返回设置** 可回到设置页。请求发出 5 分钟后或确认前断线时失效。
- 如需跳过确认，点击 **改为自动执行**，阅读警告、勾选风险提示并确认。之后，**所有获准执行该操作的客户端** 都能直接执行。已在等待确认的请求仍需你处理。客户端不能自行修改设置或代你批准。

点击 **改为先询问** 可恢复单项确认，点击 **全部改为先询问** 可恢复所有确认。撤销邮件权限会恢复相关操作的确认，解除配对会恢复全部确认。升级时保留已有的三项删除确认设置。

### 申请和查询结果

1. 每次新申请都使用新的 UUID 作为 `operationId`。按邮件申请的批量操作需传 `refs` 数组，限定同一真实文件夹中的 1 到 20 封邮件。清空垃圾箱按账户申请。
2. 收到 `pending` 时，核对账户、目标和邮件清单，发送前还要核对收件人和正文。发送邮件始终需要单独发起 `mail_send` 请求。即使允许自动创建草稿，发送前仍会询问，除非你也将“发送邮件”设为自动执行。
3. 用原编号调用 `mail_operation_status` 查询结果。`running` 表示执行中。其他状态包括 `completed`、`rejected`、`expired`、`failed`、`partial` 和 `unknown`。遇到 `unknown`、`copied_only`、连接中断或超时时，先核对 Thunderbird 中的实际状态。**不要换新编号自动重试，尤其是永久删除和发送。**

若手动改过草稿、已重启服务或扩展无法验证草稿，请在 Thunderbird 自行核对。

发送验证限本次连接内最近保存的 32 封草稿，保存后 30 分钟有效。只支持未附带文件、未启用加密且没有密送等特殊设置的纯文本草稿。草稿生成时请等待保存完成后再手动编辑。若 Thunderbird 无法确认投递结果，请核对发件箱和已发送文件夹。

### 操作日志

打开 **操作日志**，可按操作、客户端或操作编号搜索，按状态筛选。日志按时间倒序显示已生成回执的修改请求，包括自动执行和被拒绝的请求。展开记录可查看操作编号。旧记录可能缺少确认方式。

日志仅保存在本机。**日志保留时间** 默认为 **90 天**，可改为 **长期保留**（不自动过期）、**30 天**、**7 天**、**24 小时** 或 **关闭日志**。缩短保留期会删除超期记录。关闭后会清空可见日志并停止记录，重新开启只记录之后的操作。

日志不含邮件内容、收件人或密钥，不记录读取、附件下载或生成回执前就失败的请求。无论日志如何设置，扩展都保留 **24 小时** 的操作回执，用于查询结果和防止重复执行。

### 永久删除和清空垃圾箱

**永久删除无法通过 Thunder MCP 撤销。** 如果只想把邮件移到垃圾箱，请用 `mail_trash_request`。移动权限 `messagesMove` 不包含永久删除。

这两项工具从 1.1.0 开始提供，使用桥接协议 v6。请同步升级本机服务和扩展，用 `mail_status` 核对 `connected` 为 `true` 且 `protocolVersion` 为 `6`。在“邮件权限”中开启“永久删除”，按提示授予 `messagesDelete`。

- **删除指定邮件**。先用 `mail_search` 找到目标，将每封邮件的 `ref` 放入 `refs`，调用 `mail_delete_permanently_request({operationId, refs})`。可直接从收件箱等文件夹跳过垃圾箱删除，也可删除已在垃圾箱里的邮件。回执的 `kind` 为 `delete`，`results` 按邮件列出结果，`deleted` 表示该封已删除。
- **清空一个账户的垃圾箱**。用 `mail_list_accounts` 核对账户后调用 `mail_empty_trash_request({operationId, accountId})`。该账户必须有且仅有一个真实的垃圾箱。扩展只处理申请时直接位于垃圾箱内的邮件，不递归到子文件夹，也不删除申请后进入垃圾箱的邮件。回执的 `kind` 为 `emptyTrash`，`total` 是申请时的邮件总数。全部删除成功时 `results` 为 `["deleted"]`，代表整批。若垃圾箱没有直属邮件，请求直接完成，返回 `total: 0` 和 `results: []`。

清空一次最多处理 50,000 封。超出上限时，整项申请会返回 `TOO_LARGE`，不删除任何邮件。若执行前快照中的邮件已移走或无法核实，扩展会中止本次清空。

在确认页核对账户、文件夹和数量。永久删除和清空垃圾箱需勾选风险提示后才能批准。清空时最多预览前 20 封，**确认范围包括快照中的全部邮件**。如果已开启自动执行，就不会显示确认页。

## 管理接入与排错

打开 **令牌管理**，可管理 `default` 和最多 32 个附加客户端的令牌与权限。请同步更新本机服务、配对助手和扩展。旧版助手无法读取带有令牌开关的配置。如果 stdio 客户端仍指向旧版程序，请重新运行 AI 快速配置。

- **复制** 原始令牌或 Bearer 值时，请留意剪贴板历史和跨设备同步。
- **禁用** 会阻止该令牌通过 HTTP 和 stdio 访问。重新启用后，未重置的令牌和原有配置可继续使用。
- **重置** 会使旧令牌立即失效，已禁用的令牌仍保持禁用。若令牌泄露，请重置后重新生成 stdio 配置，或更新 HTTP 凭据或环境变量，再重启客户端。
- **删除** 会一并移除对应的客户端配置，不影响邮件。`default` 可以禁用，不能删除。
- 如需**暂停所有客户端**，请在 **MCP 接入** 中点击“暂停接入”。暂停期间仍可管理令牌。“恢复接入”只允许已启用的令牌访问。
- **范围和修改权限。** 在“令牌管理”中编辑客户端权限。可指定最多 100 个账户，或选择“全部账户”以包含将来新增的账户。新安装的 `default` 默认可访问所有账户并申请修改，实际执行仍受扩展权限和确认设置约束。关闭“允许修改”会隐藏修改、草稿和发送工具。
- **即时生效。** 更改接入开关、客户端、令牌或账户权限并保存成功后，当前邮件会话会重置，无需重启本机服务。已有引用、游标、草稿发送资格和待审请求失效。请重新搜索获取引用。若已有操作开始执行，先核实结果，切勿假定操作已撤销。

默认私有目录为 Windows 的 `%LOCALAPPDATA%\ThunderMCP` 或其他平台的 `~/.config/thunder-mcp`。若通过 `THUNDER_MCP_HOME` 改用独立目录，安装或运行 `bun run setup` 时与启动服务时请使用同一目录，确保助手能找到相应的服务配置。

- HTTP 401 时先到“令牌管理”确认令牌已启用，再检查令牌值、环境变量名和 `Bearer` 前缀。HTTP 403 时先检查“MCP 接入”是否已暂停，再核对地址是否为 `http://127.0.0.1:端口/mcp`。服务拒绝 URL 查询参数和网页来源。远程主机或容器中的 `127.0.0.1` 通常指向该环境自身。
- “未找到服务”时，确认已用当前用户运行 `Install.cmd`（Windows）或 `./Install.sh`（macOS 和 Linux），源码安装则运行 `bun run setup`。单独安装 XPI 不会注册本机配对助手。“服务未启动”时，启动本机服务，保持扩展设置页可见，等待自动重试。
- `BRIDGE_OFFLINE` 表示尚未配对或扩展离线。已配对时，可在“本机服务”中点击“重新连接”。`VERSION_MISMATCH` 表示协议不兼容，请同步升级服务及 XPI。
- 初次成功配对会生成 `extension.origin`。换用其他 Thunderbird 配置文件时，先在“本机服务”中点击“解除配对”。停止服务后，将该文件改名备份并重新配对。如果配对密钥泄露，另行备份移走 `config.json` 后重新安装或运行 `setup`，更新两端凭据。

## 升级与卸载

升级前停止旧服务。按上述步骤安装并启动新版，在 Thunderbird 中直接覆盖安装新版 XPI。各版本程序分目录保存，安装保留现有配置和密钥。若 stdio 客户端仍指向旧版程序，请在移除旧版前重新运行 **AI 快速配置**。

完整卸载时，先停止服务，解除配对并在 Thunderbird 移除扩展。在原解压目录中运行 `Uninstall.cmd`（Windows）或 `./Uninstall.sh`（macOS 和 Linux），移除对应版本程序并注销该版本的配对助手。配置与下载文件会保留，请按需另行处理。在客户端移除 MCP 配置和相关环境变量。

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

在 Windows、Linux 和 macOS 上，`bun run setup` 会初始化本机配置，编译配对助手并为当前用户注册。启动服务后，将 `dist/thunder-mcp-<版本号>.xpi` 装入 Thunderbird，在扩展设置中点击“允许配对”。服务端也可以直接执行 `bun dist/server.js`。

在已激活 mise 的终端中，可使用以下开发命令。

| 命令 | 作用 |
|---|---|
| `bun run setup --unregister` | 仅注销当前用户的配对助手，保留本机配置和下载文件 |
| `bun run dev` | 监听服务端变更 |
| `bun run typecheck` | 检查三个包、脚本和测试 |
| `bun test` | 运行不依赖真实邮箱的自动化测试 |
| `bun run test:thunderbird` | 启动独立临时 Thunderbird 配置，验证扩展和 MCP。可用 `THUNDERBIRD_PATH` 指定程序路径 |
| `bun run release:windows` | 在 Windows x64 生成发行 ZIP、源码 ZIP、独立程序、扩展和 SHA-256 清单，并执行隔离安装验收 |
| `bun run release:unix` | 在 macOS 或 Linux 上为当前架构生成安装包和 SHA-256 清单，并执行隔离安装验收 |

## 自动发布

在要发布的提交上新建并推送一个 `v主版本.次版本.修订号` 标签。例如发布 1.0.1 时执行

```sh
git tag -a v1.0.1 -m "Thunder MCP v1.0.1"
git push origin v1.0.1
```

[Release 工作流](https://github.com/liushidai/thunderbird-mcp/actions/workflows/release.yml) 从标签取得版本号，只在构建副本中同步各包和扩展清单。无需手动改版本号或配置额外令牌。五种平台与架构组合分别在对应的运行环境中构建并验证安装包，使用同一份 XPI。全部通过后，发布任务复核 SHA-256，生成发布说明，并上传五个安装包、独立 XPI、源码 ZIP 和 `SHA256SUMS.txt`。

如需试跑，在 **Actions → Release → Run workflow** 中输入示例标签。手动运行只构建和校验，可在运行页面下载产物。推送普通分支、删除标签和带预发布后缀的标签均不会发布。

进一步阅读 [架构与安全边界](docs/architecture.md) 和 [版本记录](CHANGELOG.md)。
