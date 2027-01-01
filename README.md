# Thunder MCP

**简体中文** | [English](README.en.md)

Thunder MCP 将本机 Thunderbird 接入支持 Streamable HTTP 和 Bearer 令牌的 MCP 客户端。可搜索和阅读邮件、下载单个附件、整理邮件、起草和发送邮件。配对后可读取和下载，修改和发送需另行授权。

**默认情况下，修改和发送都要在 Thunderbird 中确认。** 移入垃圾箱、永久删除和清空垃圾箱可分别关闭确认。关闭某项后，有权限的客户端可直接执行该操作。永久删除和清空垃圾箱无法通过 Thunder MCP 撤销。

> [!WARNING]
> **请勿将 Claude Desktop 接入邮箱。** 2026 年 12 月 15 日至 27 日，Anthropic 在[未充分告知用户](https://www.axios.com/2026/12/29/anthropic-backlash-claude-secret-tracking-tool)的情况下，对部分个人账户运行[设备检查](https://support.claude.com/en/articles/19289096-removing-a-fraud-prevention-test-from-claude)，采集 VPN 使用情况、磁盘加密状态等信息。我们认为这种做法严重侵犯用户隐私。

## Windows x64 快速安装

1. 从 [GitHub Releases](https://github.com/liushidai/thunderbird-mcp/releases/latest) 下载 `Thunder-MCP-<版本号>-Windows-x64.zip`，完整解压后运行 `Install.cmd`。程序安装到当前用户的 `%LOCALAPPDATA%\ThunderMCP\app-<版本号>`，无需另外安装 Bun。请保留解压目录，卸载时还会用到。
2. 运行安装目录内的 `thunder-mcp.exe`，保持窗口打开。它只监听本机 `127.0.0.1:38173`。停止服务可按 Ctrl+C。
3. 在 Thunderbird 中打开“附加组件和主题”，从齿轮菜单选择“从文件安装附加组件”，选择同一目录内的 `thunder-mcp-<版本号>.xpi`。最低版本为 137，测试环境为 Windows 上的 Thunderbird 162.0。安装包和扩展均未签名。
4. 在 Thunderbird 的 Thunder MCP 扩展设置中点击“导入配对信息”，选择 `%LOCALAPPDATA%\ThunderMCP\config.json`。扩展只用其中的 `port` 和 `pairingKey` 填写表单，导入不会修改文件。也可以手动填写。核对端口、阅读共享说明，勾选同意后点击“保存并连接”。等待“已连接”。扩展重启后会自动重连。
5. 确认“MCP 接入”已开启。选择 `default` 或新增客户端，设置可访问的账户，按下节说明连接。

Thunderbird 负责邮箱登录。本机配置以明文保存凭据。客户端的模型提供方可能会处理工具返回的邮件和附件。只向可信客户端授权，**不要把令牌、配对密钥、配置文件或包含凭据的截图发到聊天中。**

## 连接 MCP 客户端

管理员在已配对的 Thunderbird 扩展设置里管理接入，无需手动修改本机服务的 `config.json`。MCP 工具无法管理令牌或权限。

1. **选择客户端。** 可直接使用 `default`，也可点击“新增客户端”，为每个应用分配独立令牌。新增客户端默认只读，初始未选择账户。勾选需要的账户或“全部账户”后保存。只读也可下载附件。仅在需要时开启“允许修改”，并在扩展中授予相应操作权限。
2. **添加服务。** 在同一台电脑上运行客户端，选择 Streamable HTTP。按下表填写地址，凭据按客户端要求任选一种方式。`pairingKey` 仅供扩展配对。
3. **使用模板。** 需要命令或配置文件时，展开“添加到 MCP 客户端”，选择模板并点击“复制接入配置”。模板不含真实令牌，扩展不会改写客户端文件。已有配置请合并同名项，保留其他服务。

| 客户端字段 | 扩展内的操作 |
|---|---|
| URL | 点击“复制地址”，默认 `http://127.0.0.1:38173/mcp` |
| Bearer token | 点击“复制令牌”，粘贴原始令牌 |
| 自定义请求头 `Authorization` | 点击“复制 Bearer 值”，粘贴 `Bearer <客户端令牌>`，只保留一个 `Bearer` 前缀 |
| 令牌环境变量名 | 使用模板中的变量名，将变量的值设为“复制令牌”得到的原始令牌 |

下面以 `default` 的 `THUNDER_MCP_TOKEN` 为例。其他客户端的变量名带专属后缀，请以扩展显示的变量名和端口为准。需要环境变量时，优先在客户端的启动环境中设置。Windows 也可通过“编辑账户的环境变量”添加用户变量，然后完全退出并重新启动客户端。该用户启动的其他程序也可能读取用户变量。

其他支持 `mcpServers` 的客户端可在“添加到 MCP 客户端”中选择“通用 JSON”。下例的 `<TOKEN>` 是占位符，使用时请按客户端支持的凭据方式设置，避免把真实令牌写入共享项目。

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
| `mail_operation_status` | 用原 `operationId` 查看操作状态与结果。清空垃圾箱返回汇总结果 |

### 搜索与附件

日期使用 `YYYY-MM-DD`，按 UTC 自然日包含首尾两天。默认每页 20 封，最多 50 封。下一页沿用账户和文件夹，传入上一页的 `nextCursor` 作为 `cursor`。游标只能使用一次。游标与邮件引用绑定客户端、授权范围和当前连接，有效期 5 分钟。失效时重新搜索。

附件写入私有目录下的 `downloads/client-<客户端 ID>/`。服务生成安全文件名，不接受调用者指定保存路径。非白名单扩展名会追加 `.download`。打开前请核实来源。

### 确认、拒绝和查询

1. 在扩展设置中按需授权移动邮件、更改已读状态和标签、永久删除、保存草稿或发送。客户端不能自行开启权限。
2. 每次新申请都带一个新的 UUID 格式 `operationId`。按邮件申请的批量操作需传 `refs` 数组，限定同一真实文件夹中的 1 到 20 封邮件。清空垃圾箱按账户申请。返回 `pending` 表示等待本人核对。
3. 收到 `pending` 时，在 Thunderbird 审阅页核对账户、目标、清单或完整邮件内容，点击确认或拒绝。5 分钟未确认或确认前断线会使请求失效。发送必须再次核对收件人和正文，单独批准。
4. 用原编号查询。状态包括 `pending`、`running`、`completed`、`rejected`、`expired`、`failed`、`partial` 和 `unknown`。遇到 `unknown`、`copied_only`、连接中断或超时时，先核对 Thunderbird 中的实际状态。**不要换新编号自动重试，尤其是永久删除和发送。**

操作记录用来防止 24 小时内同一客户端重复执行同一编号的申请。记录不保存正文和收件清单。若手动改过草稿、已重启服务或扩展无法验证草稿，请在 Thunderbird 自行核对。

发送验证限本次连接内最近保存的 32 封草稿，保存后 30 分钟有效。只支持未附带文件、未启用加密且没有密送等特殊设置的纯文本草稿。草稿生成时请等待保存完成后再手动编辑。若 Thunderbird 无法确认投递结果，请核对发件箱和已发送文件夹。

### 永久删除和清空垃圾箱

**永久删除无法通过 Thunder MCP 撤销。** 如果只想把邮件移到垃圾箱，请用 `mail_trash_request`。移动权限 `messagesMove` 不包含永久删除。

这两项工具从 1.1.0 开始提供，使用桥接协议 v6。请同步升级本机服务和扩展，用 `mail_status` 核对 `connected` 为 `true` 且 `protocolVersion` 为 `6`。在 Thunderbird 扩展设置中点击“开启永久删除”，按提示授予 `messagesDelete`。

- **删除指定邮件**。先用 `mail_search` 找到目标，将每封邮件的 `ref` 放入 `refs`，调用 `mail_delete_permanently_request({operationId, refs})`。可直接从收件箱等文件夹跳过垃圾箱删除，也可删除已在垃圾箱里的邮件。回执的 `kind` 为 `delete`，`results` 按邮件列出结果，`deleted` 表示该封已删除。
- **清空一个账户的垃圾箱**。用 `mail_list_accounts` 核对账户后调用 `mail_empty_trash_request({operationId, accountId})`。该账户必须有且仅有一个真实的垃圾箱。扩展只处理申请时直接位于垃圾箱内的邮件，不递归到子文件夹，也不删除申请后进入垃圾箱的邮件。回执的 `kind` 为 `emptyTrash`，`total` 是申请时的邮件总数。全部删除成功时 `results` 为 `["deleted"]`，代表整批。若垃圾箱没有直属邮件，请求直接完成，返回 `total: 0` 和 `results: []`。

清空一次最多处理 50,000 封。超出上限时，整项申请会返回 `TOO_LARGE`，不删除任何邮件。若执行前快照中的邮件已移走或无法核实，扩展会中止本次清空。

### 删除操作确认

移入垃圾箱、永久删除和清空垃圾箱默认逐批弹出审阅页。请核对账户、文件夹和数量。永久删除和清空垃圾箱需勾选风险提示后确认，也可以直接拒绝。清空时最多预览前 20 封，**确认范围包括快照中的全部邮件**。

在扩展设置的“删除操作确认”中，三项开关相互独立。若确需跳过某项审阅，先授予对应权限，点击该项的“关闭确认”，阅读警告、勾选风险提示后确认关闭。

**关闭确认会影响所有获准执行该操作的客户端。** 该类新请求通过检查后直接执行，不再弹窗，也没有拒绝的机会。误操作可能导致邮件丢失。回执为 `running` 时请用原 `operationId` 查询结果。已在等待审阅的请求仍需本人处理，其他修改和发送始终要确认。MCP 客户端无法自行调整开关或代为批准。

点击“恢复确认”可恢复逐批审阅。撤销移动权限会恢复移入垃圾箱的确认。撤销永久删除权限会同时恢复永久删除与清空垃圾箱的确认。解除配对会恢复全部三项。

## 管理接入与排错

在扩展设置的“MCP 接入”中管理客户端。点击“暂停接入”可同时阻止所有客户端访问 `/mcp`。扩展仍可管理令牌，点击“恢复接入”即可重新开放访问。

- **范围和修改权限。** 选择客户端后点击“编辑权限”。可指定最多 100 个账户，或选择“全部账户”以包含将来新增的账户。新安装的 `default` 默认可访问所有账户并申请修改，实际执行仍受扩展权限和确认设置约束。关闭“允许修改”会隐藏修改、草稿和发送工具。
- **令牌。** `default` 和最多 32 个附加客户端各有独立令牌。令牌泄露时点击“重置令牌”，旧令牌立即失效。将新令牌更新到对应客户端的凭据栏或环境变量，并重新启动客户端。不再使用的附加客户端可点“移除客户端”。`default` 不能移除。复制凭据时请留意剪贴板历史和跨设备同步。
- **即时生效。** 更改接入开关、客户端、令牌或账户权限并保存成功后，当前邮件会话会重置，无需重启本机服务。已有引用、游标、草稿发送资格和待审请求失效。请重新搜索获取引用。若已有操作开始执行，先核实结果，切勿假定操作已撤销。

默认私有目录为 Windows 的 `%LOCALAPPDATA%\ThunderMCP` 或其他平台的 `~/.config/thunder-mcp`。可通过 `THUNDER_MCP_HOME` 改用独立目录。

- HTTP 401 时检查客户端令牌、环境变量名和 `Bearer` 前缀。HTTP 403 时先检查“MCP 接入”是否已暂停，再核对地址是否为 `http://127.0.0.1:端口/mcp`。服务拒绝 URL 查询参数和网页来源。远程主机或容器中的 `127.0.0.1` 通常指向该环境自身。
- `BRIDGE_OFFLINE` 表示尚未配对或扩展离线。`VERSION_MISMATCH` 表示扩展与服务的协议不兼容。请成对升级服务及 XPI。旧版本授权不会自动升级到可读取邮件和下载附件的授权。
- 初次成功配对会生成 `extension.origin`。换用其他 Thunderbird 配置文件时，先解除旧配对、停止服务，再将该文件改名备份并重新配对。如果配对密钥泄露，另行备份移走 `config.json` 后重新安装或运行 `setup`，更新两端凭据。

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
