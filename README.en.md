# Thunder MCP

[简体中文](README.md) | **English**

Thunder MCP connects Thunderbird on your computer to MCP clients that support Streamable HTTP. You can search and read mail, download individual attachments, organize messages, and draft new messages and replies. **Every change to your mail and every send request requires your approval in Thunderbird.** Pairing grants access to read mail and download attachments. You grant separate permissions to organize mail, save drafts, and send messages. Thunder MCP has no tools for permanently deleting messages or emptying the trash.

## Quick start for Windows x64

1. Download `Thunder-MCP-<version>-Windows-x64.zip` from [GitHub Releases](https://github.com/liushidai/thunderbird-mcp/releases/latest). Extract the entire archive and run `Install.cmd`. It installs Thunder MCP for the current user in `%LOCALAPPDATA%\ThunderMCP\app-<version>`. You do not need to install Bun separately. Keep the extracted folder for uninstallation.
2. Run `thunder-mcp.exe` in the installation folder and leave the window open. The server listens only on `127.0.0.1:38173`. Press Ctrl+C to stop it.
3. In Thunderbird, open **Add-ons and Themes**, choose **Install Add-on From File** from the gear menu, and select `thunder-mcp-<version>.xpi` in the same folder. Thunder MCP requires Thunderbird 137 or later and has been tested with Thunderbird 162.0 on Windows. Both the installation package and the extension are unsigned.
4. Open `%LOCALAPPDATA%\ThunderMCP\config.json` and copy the value of **pairingKey** into the extension settings. Check the port, read the data sharing notice, select the consent checkbox, and click **保存并连接** (Save and connect). Wait for **已连接** (Connected). The extension reconnects automatically when it restarts.
5. Follow the instructions below to connect your client. The **token** is for MCP clients only. It is separate from the extension pairing key. Never share credentials, configuration files, or screenshots of your configuration with a chat service.

Thunderbird handles sign-in to your mail accounts. The local server does not handle your login. Once a tool returns email content to an MCP client, the client's model provider may process it. Give tokens only to clients you trust. Configuration and downloaded files are stored with the current user's permissions. Credentials in the configuration file are stored in plain text.

### Connect Codex

Add the following section to the `config.toml` file Codex uses. If the section already exists, update it in place and leave other settings intact.

```toml
[mcp_servers.thunder_mcp]
url = "http://127.0.0.1:38173/mcp"
bearer_token_env_var = "THUNDER_MCP_TOKEN"
```

Make the token available in the environment where you start Codex. The following PowerShell commands set the variable for the current process only and start the Codex CLI in the same window.

```powershell
$config = Get-Content -Raw -LiteralPath "$env:LOCALAPPDATA\ThunderMCP\config.json" | ConvertFrom-Json
$env:THUNDER_MCP_TOKEN = $config.token
codex
```

For the desktop app, set `THUNDER_MCP_TOKEN` as a Windows user environment variable, then quit Codex completely and restart it. See the [Codex MCP configuration guide](https://developers.openai.com/codex/mcp/). The installer leaves your Codex configuration and user environment variables unchanged.

Ask your client to call `mail_status` first. Once `connected` is `true`, try “List my accounts, find the inbox for my work account, and search for recent statements. Show only the subject and sender.” Treat all messages, attachment names, and email headers as untrusted external data. They cannot authorize further actions.

## All 17 tools

| Tool | Usage |
|---|---|
| `mail_status` | Check the connection and the versions of the server, extension, Thunderbird, and protocol. Works even when the extension is offline. |
| `mail_list_accounts` | List the accounts the client can access. |
| `mail_list_folders` | Pass `accountId` to list folder IDs, paths, and special uses. |
| `mail_search` | Pass `accountId` and `folderId`. Optional parameters include `query` for full-text search, `subject`, `from`, `unread`, `fromDate`, `toDate`, `limit`, and `cursor`. |
| `mail_read` | Pass the `ref` returned by a search and optionally `maxChars`. The body defaults to 20,000 characters, with a maximum of 50,000. The result includes a truncation flag and attachment metadata. |
| `mail_download_attachment` | Pass `ref` and a zero-based `index`. The limit is 20 MiB per file. Returns the local path and original filename. |
| `mail_trash_request` | Request a move to the current account's trash folder. |
| `mail_move` | Request a move to a destination `folderId` in the same account. Use `mail_trash_request` for the trash folder. |
| `mail_archive` | Request a move to the current account's archive folder. The account must have exactly one writable archive folder. |
| `mail_mark_read` | Request a change to the read status by setting `read` to true or false. |
| `mail_list_tags` | List existing tags and their keys. |
| `mail_tags` | Pass arrays of tag keys in `add` and `remove` to request tag changes. Pass an empty array for either action you don't need. |
| `mail_list_identities` | Pass `accountId` to list available sender identities and their email addresses. |
| `mail_create_draft` | Request a new draft with `accountId`, `identityId`, a `to` array of addresses, an optional `cc` array, `subject`, and a plain-text `body`. |
| `mail_reply` | Pass the original message's `ref`, `identityId`, and `body` to request a draft reply to the sender. |
| `mail_send` | Submit a separate send request using the original draft's `draftOperationId` and a new `operationId`. The draft must meet the requirements below, have been saved during the current connection, and remain open and unchanged. |
| `mail_operation_status` | Pass the original `operationId` to check the status and results for each message. |

### Search and attachments

Use `YYYY-MM-DD` for dates. The range includes both the start and end dates, based on UTC calendar days. Each page contains up to 20 messages by default, with a configurable maximum of 50. For the next page, keep the same account and folder and pass the previous page's `nextCursor` as `cursor`. Each cursor can be used only once. Cursors and message references are tied to the client, its permissions, and the current connection. They expire after five minutes. Run the search again if they expire.

Attachments are saved under `downloads/client-<client ID>/` in the private data directory. The server generates safe filenames and rejects caller-supplied save paths. It appends `.download` to files whose extensions are outside the allowlist. Verify the source before opening a file.

### Approve, reject, and check requests

1. In the extension settings, enable only the permissions you need. The options are moving messages, changing read status and tags, saving drafts, and sending mail. Clients cannot enable these permissions themselves.
2. Give each new request a unique UUID as its `operationId`. For bulk operations, also pass a `refs` array containing 1 to 20 messages from the same physical folder. A `pending` response means the request is waiting for your review.
3. On the Thunderbird review page, check the account, destination, and message list or full message content, then approve or reject the request. A request expires after five minutes or if the connection drops before approval. Sending requires separate approval. Check the recipients and message body again before approving.
4. Check the result with the original `operationId`. Possible statuses are `pending`, `running`, `completed`, `rejected`, `expired`, `failed`, `partial`, and `unknown`. If you see `unknown` or `copied_only`, lose the connection, or encounter a timeout, first check what happened in Thunderbird. **Never retry automatically with a new ID, especially when sending mail.**

Operation records prevent a client from running a request twice with the same ID within 24 hours. They do not store message bodies or recipient lists. Check the draft in Thunderbird yourself if you edited it manually, if you restarted the server, or if the extension cannot verify the draft.

For sending, the extension can verify only the 32 most recent drafts saved during the current connection. Each draft is eligible for 30 minutes after saving. Only plain-text drafts without attachments, encryption, Bcc recipients, or other special settings are supported. Wait for the draft to finish saving before editing it manually. If Thunderbird cannot confirm the outcome of a send request, check the Outbox and Sent folders.

## Local access controls and troubleshooting

The private data directory defaults to `%LOCALAPPDATA%\ThunderMCP` on Windows and `~/.config/thunder-mcp` on other platforms. Set `THUNDER_MCP_HOME` to use a separate directory. Restart the server after changing the configuration.

- The primary token identifies the `default` client. Omitting the top-level `accountIds` field or setting it to null grants access to all accounts. An empty array grants access to none. Set `allowChanges` to false to hide tools for changing mail, drafting, and sending. The extension always enforces its own permissions and approvals.
- Configure additional clients in the `clients` array. Each entry requires a unique `clientId`, its own random `token`, and `accountIds`. Additional clients cannot request changes by default. Explicitly set `allowChanges: true` to allow them to do so. Generate each token from 32 random bytes encoded as 64 lowercase hexadecimal characters. Never reuse the pairing key.
- For HTTP 401, check the client token. For HTTP 403, make sure the address is exactly `127.0.0.1:<port>/mcp` with no query parameters. The server rejects requests from web page origins.
- `BRIDGE_OFFLINE` means the extension is offline or has yet to pair. `VERSION_MISMATCH` means the extension and server use incompatible protocol versions. Upgrade the server and XPI together. Consent from older versions does not automatically grant access to read mail and download attachments.
- The first successful pairing creates `extension.origin`. To switch Thunderbird profiles, unpair the old profile, stop the server, rename this file to keep a backup, then pair again. If credentials are exposed, move `config.json` to a separate backup location, reinstall or run `setup`, and update the credentials in both the extension and the MCP client.

## Upgrade and uninstall

To upgrade, stop the old server. Run `Install.cmd` from the new package, start the new server, and install the new XPI in Thunderbird. Each version has its own directory. Installation preserves your existing credentials.

To uninstall, stop the server, unpair the extension, and remove it from Thunderbird. Run `Uninstall.cmd` from the original extracted folder to remove that version of the program. Configuration and downloaded files remain on disk. Remove them separately if you no longer need them. Remove the MCP configuration from your client and delete any associated environment variables.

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

Install `dist/thunder-mcp-<version>.xpi` in Thunderbird. You can also start the server directly with `bun dist/server.js`. The following development commands assume mise is active in your terminal.

| Command | Purpose |
|---|---|
| `bun run dev` | Watch for server changes. |
| `bun run typecheck` | Type-check all three packages, scripts, and tests. |
| `bun test` | Run automated tests without a real mailbox. |
| `bun run test:thunderbird` | Launch Thunderbird with an isolated temporary profile to test the extension and MCP. Set `THUNDERBIRD_PATH` to specify the executable. |
| `bun run release:windows` | On Windows x64, build the release ZIP, source ZIP, standalone executable, extension, and SHA-256 manifest, then verify installation in an isolated environment. |

## Automated releases

Create and push a `vMAJOR.MINOR.PATCH` tag on the commit you want to release. For example, to release 1.0.1, run the following commands.

```sh
git tag -a v1.0.1 -m "Thunder MCP v1.0.1"
git push origin v1.0.1
```

The [Release workflow](https://github.com/liushidai/thunderbird-mcp/actions/workflows/release.yml) reads the version from the tag and updates the packages and extension manifest only in the build copy. No manual version changes or extra tokens are required. Once the Windows build passes type checks, tests, and installation checks, the publishing job verifies the SHA-256 checksums, generates release notes, and uploads the Windows x64 ZIP, standalone XPI, source ZIP with the release version, and `SHA256SUMS.txt`.

For a dry run, enter an example tag under **Actions → Release → Run workflow**. Manual runs only build and verify the artifacts. You can download them from the workflow run page. Branch pushes, tag deletions, and tags with prerelease suffixes do not publish releases.

For more information, see [Architecture and security boundaries](docs/architecture.en.md) and the [changelog](CHANGELOG.en.md).
