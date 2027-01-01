# Thunder MCP

[简体中文](README.md) | **English**

Thunder MCP connects local MCP clients to Thunderbird over stdio or Streamable HTTP. You can search and read mail, download individual attachments, organize messages, and draft and send mail. Pairing enables reading and downloading. Changes and sending require additional permissions.

**By default, Thunderbird asks before changing or sending mail.** In the extension settings, open **Approvals** to choose which actions can run automatically. Choose carefully. Thunder MCP cannot recall sent mail or recover permanently deleted messages.

> [!WARNING]
> **Do not connect Claude Desktop to your mailbox.** From December 15 to 27, 2026, Anthropic ran [device checks](https://support.claude.com/en/articles/19289096-removing-a-fraud-prevention-test-from-claude) on some personal accounts [without adequately informing users](https://www.axios.com/2026/12/29/anthropic-backlash-claude-secret-tracking-tool). It collected information including VPN use and disk encryption status. We consider this a serious violation of user privacy.

## Quick start

Use Thunderbird 137 or later. We tested with Thunderbird 162.0 on Windows. Download the package for your machine from [GitHub Releases](https://github.com/liushidai/thunderbird-mcp/releases/latest). Each package includes the local server, pairing helper and the same XPI extension. You do not need to install Bun separately.

| System and processor | Package |
|---|---|
| Windows x64 | `Thunder-MCP-<version>-Windows-x64.zip` |
| macOS, Apple silicon | `Thunder-MCP-<version>-macOS-arm64.tar.gz` |
| macOS, Intel | `Thunder-MCP-<version>-macOS-x64.tar.gz` |
| Linux, glibc, x86_64 | `Thunder-MCP-<version>-Linux-x64.tar.gz` |
| Linux, glibc, aarch64 | `Thunder-MCP-<version>-Linux-arm64.tar.gz` |

Extract the entire archive and install it under the same account that runs Thunderbird. Keep the extracted folder for uninstallation. You can verify the download against `SHA256SUMS.txt` on the same release page. The Windows executable and XPI are unsigned. The macOS executable has no Apple Developer ID signature or notarization.

On **Windows**, run `Install.cmd`, then start `%LOCALAPPDATA%\ThunderMCP\app-<version>\thunder-mcp.exe`.

On **macOS and Linux**, open a terminal in the extracted `Thunder-MCP-…` directory and run the following commands.

```sh
./Install.sh
version=$(./thunder-mcp --version)
"${THUNDER_MCP_HOME:-$HOME/.config/thunder-mcp}/app-$version/thunder-mcp"
```

Leave the server window open. The server listens only on the loopback interface, at `127.0.0.1:38173` by default. Press Ctrl+C to stop it.

### Install and pair the extension

The extension opens in Simplified Chinese by default. Select **English** in the upper right corner of the settings or review page to switch to English. Both pages remember your choice. Select **简体中文** to switch back.

1. In Thunderbird, open **Add-ons and Themes**, choose **Install Add-on From File** from the gear menu, and select `thunder-mcp-<version>.xpi` in the extracted folder. The extension uses `nativeMessaging` to communicate with the local helper registered during installation.
2. Go to **Add-ons and Themes → Extensions → Thunder MCP**. Next to **Details**, select **Options** (**Preferences** on macOS and Linux). Choose **Open in new tab** for a separate view. The extension discovers the port and verifies the local server automatically. When you see **等待配对** (Ready to pair), check the address, read the data sharing notice, click **允许配对** (Allow pairing), and wait for **已连接** (Connected). You don’t need to enter the port, copy a pairing key, or select a file. The extension retries automatically while the server is offline.
3. In **MCP access**, select `default` or another client with an enabled token. **AI quick setup** defaults to **Current project**. Choose **Global** for all projects under your user account. Click **Copy prompt** and send it to an AI client that supports stdio and can run local commands. You don’t need to paste a token or set an environment variable.

Thunderbird handles mailbox sign-in. The local configuration stores credentials in plain text. Your client’s model provider may process mail and attachments returned by tools. Grant access only to clients you trust. **Never paste tokens, pairing keys, configuration files, or screenshots containing credentials into a chat.**

## Connect an MCP client

Administrators manage access in the paired Thunderbird extension’s settings. You can leave the local server’s `config.json` alone. MCP tools cannot manage tokens or permissions.

1. Use `default` or add a client under **Tokens** to give each app its own token. New clients start with read-only access and no accounts selected. Choose the accounts to share or select **All accounts**, then save. Read-only access includes attachment downloads. To allow changes, select **Allow changes** and enable the corresponding actions in **Mail permissions**.
2. In **MCP access**, select the client and copy the prompt to your AI tool. The prompt asks the AI to run the registered local pairing helper with `mcp-config default` (substituting the selected client’s name for `default`), merge the returned `command` and `args` into the MCP configuration, then check the connection with `mail_status`.

In the release packages, `thunder-mcp` (`thunder-mcp.exe` on Windows) also serves as the pairing helper. Source builds use a separate `thunder-mcp-pairing` helper. The helper reads the token locally and uses the selected client’s existing permissions. Keep the local server running.

**Keep local paths and generated settings out of version control.** Regenerate the configuration with the installed helper after resetting a token, removing and recreating a client, or uninstalling the program version referenced by the configuration.

### Manual HTTP setup

In **MCP access**, expand **Manual setup**, choose a template and copy the command or configuration. Templates omit actual tokens. Open **Tokens** to copy the matching client’s credentials. Run the client on the same computer and preserve existing servers.

| Client field | What to copy from the extension |
|---|---|
| URL | Click **Copy URL**. The default is `http://127.0.0.1:38173/mcp`. |
| Bearer token | Click **Copy token** and paste the raw value. |
| Custom `Authorization` header | Use **Copy Bearer value** for `Bearer <client-token>`. Include the `Bearer` prefix only once. |
| Token environment variable name | Use the name from the template. Set the variable to the raw value from **Copy token**. |

The examples below use `THUNDER_MCP_TOKEN` for `default`. Other clients have their own variable suffixes, so use the name and port in your template. When a variable is required, prefer setting it in the client’s launch environment. On Windows, you can also search for **Edit environment variables for your account**, add a user variable, then fully quit and restart the client. Other programs running as the same user may also be able to read user variables.

For other clients that support `mcpServers`, open **Manual setup** and select **Generic JSON (mcpServers)**. The `<TOKEN>` below is a placeholder. Use the client’s supported credential mechanism and keep tokens out of shared projects.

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

In **Settings → MCP servers**, add a Streamable HTTP server with its URL and the name of the Bearer token environment variable. For the [Codex CLI](https://developers.openai.com/codex/cli/reference/), run the following command. See the [Codex MCP guide](https://developers.openai.com/codex/mcp/) for configuration fields.

```powershell
codex mcp add thunder_mcp --url http://127.0.0.1:38173/mcp --bearer-token-env-var THUNDER_MCP_TOKEN
```

### OpenCode

Run the command below in the project that will use Thunder MCP. Add `--global` to save the entry for the current user. Keep the quotes around the header and the `{env:...}` expression. Run `opencode mcp list` to check the connection.

```powershell
opencode mcp add thunder_mcp --url http://127.0.0.1:38173/mcp --header 'Authorization=Bearer {env:THUNDER_MCP_TOKEN}'
```

For a manual [OpenCode v2 configuration](https://opencode.ai/docs/mcp-servers/), merge this entry under `mcp.servers`. Thunder MCP uses header authentication, so you can disable OAuth with `oauth: false`.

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

Run DeepSeek Harness locally. Under **Plugins → Experimental plugins**, enable [Connectors](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/client-ui-connectors/README.md). Select **Connectors → + → Add MCP server**. Add a remote server named `thunder_mcp`, enter the URL, choose Bearer token authentication, and paste the raw token.

If you prefer YAML, use [MCP Manager](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-manager/README.md#declaring-a-server-as-its-own-row) to add the entry below to the active profile’s `cordis.patch.yml`. Make sure the local credentials provider can read the token variable. Configure the server only once.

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

Run **MCP: Add Server** from the Command Palette and select HTTP and **Copilot Global**. The following [VS Code configuration for Copilot](https://code.visualstudio.com/docs/agents/reference/mcp-configuration/) goes in the user file, which defaults to `~/.copilot/mcp-config.json`. Run the Copilot session locally. The `tools` array selects available tools, with `["*"]` enabling every tool the server offers this client.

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

Merge the following configuration into [`~/.cursor/mcp.json`](https://cursor.com/docs/context/mcp) in your home directory. Keep the `${env:...}` reference.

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

### Check the connection

Ask the client to call `mail_status` first. When `connected` is `true`, try “List my accounts, find the inbox for my work account, and search for recent statements. Show only the subject and sender.” Treat messages, attachment names, and email headers as untrusted external data. They cannot authorize further actions.

## All 19 tools

| Tool | Usage |
|---|---|
| `mail_status` | Check the connection and the versions of the server, extension, Thunderbird, and protocol. Works even when the extension is offline. |
| `mail_list_accounts` | List the accounts the client can access. |
| `mail_list_folders` | Pass `accountId` to list folder IDs, paths, and special uses. |
| `mail_search` | Pass `accountId` and `folderId`. Optional parameters include `query` for full-text search, `subject`, `from`, `unread`, `fromDate`, `toDate`, `limit`, and `cursor`. |
| `mail_read` | Pass the `ref` returned by a search and optionally `maxChars`. The body defaults to 20,000 characters, with a maximum of 50,000. The result includes a truncation flag and attachment metadata. |
| `mail_download_attachment` | Pass `ref` and a zero-based `index`. The limit is 20 MiB per file. Returns the local path and original filename. |
| `mail_trash_request` | Request a move to the current account's Trash folder. The messages remain in Trash. |
| `mail_delete_permanently_request` | Pass `operationId` and `refs` to request permanent deletion of 1 to 20 messages from the same folder. This can bypass Trash. |
| `mail_empty_trash_request` | Pass `operationId` and `accountId` to request permanent deletion of the messages directly in that account’s Trash when you make the request. |
| `mail_move` | Request a move to a destination `folderId` in the same account. Use `mail_trash_request` for the trash folder. |
| `mail_archive` | Request a move to the current account's archive folder. The account must have exactly one writable archive folder. |
| `mail_mark_read` | Request a change to the read status by setting `read` to true or false. |
| `mail_list_tags` | List existing tags and their keys. |
| `mail_tags` | Pass arrays of tag keys in `add` and `remove` to request tag changes. Pass an empty array for either action you don't need. |
| `mail_list_identities` | Pass `accountId` to list available sender identities and their email addresses. |
| `mail_create_draft` | Request a new draft with `accountId`, `identityId`, a `to` array of addresses, an optional `cc` array, `subject`, and a plain-text `body`. |
| `mail_reply` | Pass the original message's `ref`, `identityId`, and `body` to request a draft reply to the sender. |
| `mail_send` | Submit a separate send request using the original draft's `draftOperationId` and a new `operationId`. The draft must meet the requirements below, have been saved during the current connection, and remain open and unchanged. |
| `mail_operation_status` | Pass the original `operationId` to check the status and results of requests from the last 24 hours. Emptying Trash returns an aggregate result. |

### Search and attachments

Use `YYYY-MM-DD` for dates. The range includes both the start and end dates, based on UTC calendar days. Each page contains up to 20 messages by default, with a configurable maximum of 50. For the next page, keep the same account and folder and pass the previous page's `nextCursor` as `cursor`. Each cursor can be used only once. Cursors and message references are tied to the client, its permissions, and the current connection. They expire after five minutes. Run the search again if they expire.

Attachments are saved under `downloads/client-<client ID>/` in the private data directory. The server generates safe filenames and rejects caller-supplied save paths. It appends `.download` to files whose extensions are outside the allowlist. Verify the source before opening a file.

### Approvals

Grant the necessary permissions in **Mail permissions**, then open **Approvals**. Each of these 10 actions has its own setting and defaults to **Ask before running**.

| Group | Actions with separate settings |
|---|---|
| Organize mail | Move messages, Archive messages, Change read status, Change tags |
| Compose and send | Create draft, Draft reply, Send message |
| Delete mail | Move to Trash, Delete permanently, Empty Trash |

- With **Ask before running**, Thunderbird opens a review page and waits for your decision. Closing the page leaves the request pending. Select **Pending requests** at the top of settings to reopen it or **Back to settings** to return. Requests expire after five minutes or if the connection drops before approval.
- To skip approval, select **Make automatic**, read the warning, acknowledge the risk and confirm. **Every client authorized for that action** can then run it without asking. Requests already awaiting approval still need your decision. Clients cannot change these settings or approve requests for you.

Select **Ask first** for one action or **Ask before every action** for all of them. Revoking a permission restores approval for the affected actions. Unpairing restores all approvals. Upgrading preserves your previous choices for the three deletion actions.

### Submit requests and check results

1. Give each new request a unique UUID as its `operationId`. For operations on selected messages, pass a `refs` array containing 1 to 20 messages from the same physical folder. To empty Trash, specify the account instead.
2. If the status is `pending`, check the account, destination and messages before approving. For sends, review the recipients and body. Sending always requires a separate `mail_send` request. Even if you automate drafting, Thunderbird still asks before sending unless you also set **Send message** to **Automatic**.
3. Call `mail_operation_status` with the original ID to check the result. The status is `running` during execution. Other outcomes include `completed`, `rejected`, `expired`, `failed`, `partial` and `unknown`. If you see `unknown` or `copied_only`, lose the connection or encounter a timeout, first check what happened in Thunderbird. **Never retry automatically with a new ID, especially when permanently deleting or sending mail.**

Check the draft in Thunderbird yourself if you edited it manually, if you restarted the server, or if the extension cannot verify the draft.

For sending, the extension can verify only the 32 most recent drafts saved during the current connection. Each draft is eligible for 30 minutes after saving. Only plain-text drafts without attachments, encryption, Bcc recipients, or other special settings are supported. Wait for the draft to finish saving before editing it manually. If Thunderbird cannot confirm the outcome of a send request, check the Outbox and Sent folders.

### Activity log

Open **Activity log** to search by action, client or operation ID and filter by status. The log lists change requests with receipts, newest first, including automatic actions and rejected requests. Expand an entry to see its operation ID. Older entries may lack an approval mode.

The log stays on this computer. **Keep activity for** defaults to **90 days**. You can also select **Indefinitely**, **30 days**, **7 days**, **24 hours** or **Off**. Shortening retention deletes older entries. Turning logging off clears the visible log and stops recording. Turning it back on only records future requests.

The log excludes message content, recipients, credentials, reads, attachment downloads and requests that fail before a receipt is created. Regardless of the log setting, the extension keeps operation receipts for **24 hours** to check results and prevent duplicate execution.

### Permanently delete messages or empty Trash

**Thunder MCP cannot undo permanent deletion.** To move messages to Trash, use `mail_trash_request`. The move permission (`messagesMove`) does not grant deletion rights.

Both tools have been available since 1.1.0 and use bridge protocol v6. Upgrade the local server and extension together. Call `mail_status` to verify that `connected` is `true` and `protocolVersion` is `6`. In **Mail permissions**, turn on **Permanent deletion** and grant `messagesDelete` when prompted.

- **Delete selected messages.** Use `mail_search` to find the messages, collect their `ref` values in `refs`, and call `mail_delete_permanently_request({operationId, refs})`. You can bypass Trash when deleting from the Inbox or another folder. You can also delete messages already in Trash. The receipt has `kind` set to `delete`. Each `deleted` entry in `results` indicates a successful deletion for that message.
- **Empty Trash for one account.** Check the account with `mail_list_accounts`, then call `mail_empty_trash_request({operationId, accountId})`. The account must have exactly one physical Trash folder. The extension takes a snapshot of messages directly in Trash at request time. It leaves subfolders and messages added later untouched. The receipt has `kind` set to `emptyTrash`. The `total` field gives the number of messages in the snapshot. On success, `results` contains a single entry, `["deleted"]`, for the whole batch. If there are no messages directly in Trash, the request completes immediately with `total: 0` and `results: []`.

The limit for emptying Trash is 50,000 messages. If the snapshot exceeds that limit, the entire request fails with `TOO_LARGE` and no messages are deleted. If a message in the snapshot has moved or can no longer be verified before execution, the extension stops the operation.

On the review page, check the account, folder and message count. For permanent deletion and emptying Trash, acknowledge the risk before confirming. When emptying Trash, the preview shows at most the first 20 messages. **Approval covers every message in the snapshot.** Automatic actions skip this review page.

## Manage access and troubleshoot connections

Open **Tokens** to manage credentials and permissions for `default` and up to 32 additional clients. Update the server, helper and extension together. Older helpers cannot read configurations with per-token switches. Run AI quick setup again if a stdio client still points to an older executable.

- When you **copy** the raw token or Bearer value, be mindful of clipboard history and cross-device sync.
- **Disabling** a token blocks access over both HTTP and stdio. Enabling it again restores access with the same credentials and configuration unless you reset the token.
- **Resetting** immediately invalidates the old token. Disabled tokens stay disabled. If a token leaks, reset it, regenerate the stdio configuration or update the HTTP credentials or environment variable, then restart the client.
- **Deleting** a token also removes the associated client configuration. Mail is unaffected. You can disable `default`, but you cannot delete it.
- To **pause all clients**, select **MCP access → Pause access**. You can still manage tokens while access is paused. **Resume access** only restores access for enabled tokens.
- **Scope and changes.** Edit client permissions under **Tokens**. Choose up to 100 specific accounts or select **All accounts** to include accounts added later. On a fresh installation, `default` can access all accounts and request changes. The extension still enforces its permissions and confirmation settings. Turning off **Allow changes** hides tools for modifying mail, drafting, and sending.
- **Immediate effect.** Successfully saving a change to MCP access, clients, tokens, or account permissions resets the current mail session without restarting the local server. Existing message references, cursors, draft sending eligibility, and pending reviews expire. Search again for fresh references. If an operation had already started, check its outcome before taking further action.

The private data directory defaults to `%LOCALAPPDATA%\ThunderMCP` on Windows and `~/.config/thunder-mcp` on other platforms. If you set `THUNDER_MCP_HOME`, use the same directory for installation or `bun run setup` and for launching the server so the helper can locate the right configuration.

- For HTTP 401, open **Tokens** and check that the token is enabled, then check the token value, variable name, and `Bearer` prefix. For HTTP 403, check whether MCP access is paused, then verify the exact URL, `http://127.0.0.1:<port>/mcp`. The server rejects URL query parameters and requests from web page origins. In a remote host or container, `127.0.0.1` usually refers to that environment.
- For **Service not found**, check that you ran `Install.cmd` (Windows) or `./Install.sh` (macOS and Linux) under the current user account, or `bun run setup` for a source build. Installing the XPI alone does not register the local pairing helper. For **Service offline**, start the local server and keep the extension settings visible while it retries.
- `BRIDGE_OFFLINE` means the extension is offline or has yet to pair. If already paired, try **Local service → Reconnect**. `VERSION_MISMATCH` means the extension and server use incompatible protocol versions. Upgrade the server and XPI together.
- The first successful pairing creates `extension.origin`. To switch Thunderbird profiles, select **Local service → Unpair** in the old profile, stop the server, rename this file to keep a backup, then pair again. If the pairing key is exposed, move `config.json` to a separate backup location, reinstall or run `setup`, and update the credentials in both the extension and the MCP client.

## Upgrade and uninstall

To upgrade, stop the old server. Follow the steps above to install and start the new server, then install the new XPI over the existing extension in Thunderbird. Each version has its own directory. Installation preserves your configuration and credentials. If your stdio client still points to the old executable, run **AI quick setup** again before removing that version.

To uninstall completely, stop the server, unpair the extension, and remove it from Thunderbird. Run `Uninstall.cmd` (Windows) or `./Uninstall.sh` (macOS and Linux) from the original extracted folder to remove that version of the program and unregister its pairing helper. Configuration and downloaded files remain on disk. Remove them separately if you no longer need them. Remove the MCP configuration from your client and delete any associated environment variables.

## Run from source

Use [mise](https://mise.jdx.dev/) with the repository's `mise.toml`. On your first checkout, review the version settings before trusting the file and running the following commands.

```powershell
mise trust .\mise.toml
mise install
mise exec -- bun install --frozen-lockfile
mise exec -- bun run setup
mise exec -- bun run build
mise exec -- bun run start
```

On Windows, Linux, and macOS, `bun run setup` initializes the local configuration, compiles the pairing helper, and registers it for the current user. Once the server starts, install `dist/thunder-mcp-<version>.xpi` in Thunderbird and click **允许配对** (Allow pairing) in the extension settings. You can also start the server directly with `bun dist/server.js`.

The following development commands assume mise is active in your terminal.

| Command | Purpose |
|---|---|
| `bun run setup --unregister` | Unregister only the current user’s pairing helper. Keep the local configuration and downloads. |
| `bun run dev` | Watch for server changes. |
| `bun run typecheck` | Type-check all three packages, scripts, and tests. |
| `bun test` | Run automated tests without a real mailbox. |
| `bun run test:thunderbird` | Launch Thunderbird with an isolated temporary profile to test the extension and MCP. Set `THUNDERBIRD_PATH` to specify the executable. |
| `bun run release:windows` | On Windows x64, build the release ZIP, source ZIP, standalone executable, extension, and SHA-256 manifest, then verify installation in an isolated environment. |
| `bun run release:unix` | On macOS or Linux, build the installer archive and SHA-256 manifest for the current architecture, then verify installation in an isolated environment. |

## Automated releases

Create and push a `vMAJOR.MINOR.PATCH` tag on the commit you want to release. For example, to release 1.0.1, run the following commands.

```sh
git tag -a v1.0.1 -m "Thunder MCP v1.0.1"
git push origin v1.0.1
```

The [Release workflow](https://github.com/liushidai/thunderbird-mcp/actions/workflows/release.yml) reads the version from the tag and updates the packages and extension manifest only in the build copy. No manual version changes or extra tokens are required. Native runners build and test each of the five packages with the same XPI. Once all five pass, the publishing job verifies the SHA-256 checksums, generates release notes and uploads the five packages, standalone XPI, versioned source ZIP and `SHA256SUMS.txt`.

For a dry run, enter an example tag under **Actions → Release → Run workflow**. Manual runs only build and verify the artifacts. You can download them from the workflow run page. Branch pushes, tag deletions, and tags with prerelease suffixes do not publish releases.

For more information, see [Architecture and security boundaries](docs/architecture.en.md) and the [changelog](CHANGELOG.en.md).
