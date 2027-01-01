# Thunder MCP changelog

[简体中文](CHANGELOG.md) | **English**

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
- Kept read-only access by default. The extension has no permanent deletion tool.

## 0.2.0

- Added account and folder listings, paginated search, plain-text reading, HTML-to-text conversion and attachment metadata.
- Added short-lived message references scoped to each session, client isolation, timeouts and cleanup on disconnect.

## 0.1.0

- Created the Bun and TypeScript workspace. Added the MCP status tool, extension authentication, heartbeats and automatic reconnection.
