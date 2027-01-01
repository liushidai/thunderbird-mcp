# Thunder MCP changelog

[简体中文](CHANGELOG.md) | **English**

## 1.2.6

- GitHub Releases now include x64 and arm64 packages for macOS and Linux (glibc). Extract the archive and run `./Install.sh` to install the local server and pairing helper without installing Bun.
- The release workflow tests installation and removal on every platform. All five packages share one XPI, and the release includes a single SHA-256 checksum file.

## 1.2.5

- Bumped the version for resubmission to Thunderbird Add-ons. Features and permissions are unchanged from 1.2.4. The extension works with the 1.2.4 local service.

## 1.2.4

- **Approvals** replaces **Deletion confirmations**. All 10 actions have independent settings and ask before running by default. Upgrades preserve the three existing deletion settings. Sending still requires a separate request.
- Added **Back to settings** on the review page and updated the Chinese and English wording on both pages.
- Added a local **Activity log** with search and status filters. The default retention period is 90 days. You can keep entries indefinitely, choose 30 days, 7 days or 24 hours, or turn logging off. Turning it off clears the visible log. Status checks and duplicate prevention still use the 24-hour receipts.

## 1.2.3

- Open the full settings from the **Options** or **Preferences** tab in the Add-ons Manager. Select **Open in new tab** for a separate view.
- Settings now have five tabs for MCP access, tokens, mail permissions, deletion confirmations, and the local service. Open **Pending requests** from the header.
- The **Tokens** tab lets you copy, reset, disable, enable and delete tokens. Disabling a token blocks HTTP and stdio access. Deleting it also removes its client configuration. You can disable `default` but cannot delete it.
- AI quick setup lets a local AI client configure stdio through the pairing helper without pasting a token or setting an environment variable. It defaults to the current project and offers a global option. All six HTTP templates remain under **Manual setup**.
- Settings and review pages default to Simplified Chinese. Select **English** in the header to switch languages. Both pages remember the same preference.
- For first-time pairing, the extension discovers the local port and verifies the server. Review the data sharing notice and click **允许配对** (Allow pairing). You no longer need to enter a port, copy a pairing key, or select a configuration file. The extension retries automatically while the server is offline.
- The Windows installer registers a Thunderbird Native Messaging pairing helper for the current user. The uninstaller removes the registration. For source builds on Windows, Linux, and macOS, `bun run setup` compiles and registers the helper. Run `bun run setup --unregister` to unregister just the helper.
- The extension now requires `nativeMessaging`. The helper’s manifest allows only the Thunder MCP extension. The pairing key passes through a dedicated pipe from the helper to the extension background page and stays out of the settings page, HTTP, and WebSocket traffic.
- Existing 1.1.0 pairings continue to work with bridge protocol v6. Client tokens, default access, and deletion confirmation settings are unchanged.

## 1.1.0

- Added `mail_delete_permanently_request` and `mail_empty_trash_request`, bringing the total to 19 MCP tools. The bridge now uses protocol v6. Upgrade the local server and Thunderbird extension together.
- The extension can import pairing details from the local `config.json` and manage MCP access, individual tokens, account scopes and write permissions. New clients start with read-only access. Saved access changes take effect immediately and reset the mail session.
- Added controls to copy the address, token, Bearer value and connection templates. Examples cover Codex, OpenCode, DeepSeek Harness, VS Code, Cursor and generic JSON. Templates omit actual tokens.
- Both new tools require the separate optional `messagesDelete` permission, disabled by default. Moving messages to Trash, permanently deleting messages and emptying Trash each require confirmation by default. Users can disable each confirmation separately after acknowledging the risk in the extension. New requests for that action from any authorized client then run directly. Revoking the corresponding permission or unpairing restores confirmation. Other changes and sending still require approval.
- Permanent deletion supports 1 to 20 messages in one folder, including messages already in Trash. It bypasses Trash for other folders. Emptying Trash covers only messages directly in the account’s Trash folder at request time. It excludes subfolders and later arrivals. Requests for more than 50,000 messages are rejected in full.
- Permanent deletion returns a result for each selected message. Emptying Trash returns the snapshot count and a single aggregate result. An empty snapshot completes immediately.

## 1.0.1

- Added a GitHub Actions workflow that publishes releases from version tags. The build applies the tag version to the server, extension and source archive.
- Added checks for the Windows bundle, standalone XPI and source archive before publication. The XPI in the bundle must match the standalone download.

## 1.0.0

- Brought together 17 MCP tools and shipped a standalone Windows x64 executable, install and uninstall scripts, the XPI, checksums and an installation test.
- Kept bridge protocol v5 from v0.5.0. Install matching server and extension versions. If upgrading from v0.1 through v0.3, pair again to enable attachment downloads.
- Added separate tokens and account scopes for multiple clients running under one local user. Mail changes and sending require both extension permissions and user confirmation.

## 0.5.0

- Added sender identity lookup and plain-text drafts for new messages and replies. Sending requires a separate request and confirmation. Only the same client on the same connection can request sending a verified draft that is still open.
- Tested sending, duplicate requests and replies with an in-memory SMTP receiver on the local machine. No test messages went to external addresses.

## 0.4.0

- Added moves within one account, archiving, read and unread status changes, and tools to list, add and remove tags.
- Added chunked downloads for individual attachments up to 20 MiB. The local service chooses the destination.

## 0.3.0

- Added requests to move a fixed list of messages to Trash. Added local review, expiration, duplicate detection, operation history and verification for each message.
- Kept read-only access by default. This release had no permanent deletion tool.

## 0.2.0

- Added account and folder listings, paginated search, plain-text reading, HTML-to-text conversion and attachment metadata.
- Added short-lived message references scoped to each session, client isolation, timeouts and cleanup on disconnect.

## 0.1.0

- Created the Bun and TypeScript workspace. Added the MCP status tool, extension authentication, heartbeats and automatic reconnection.
