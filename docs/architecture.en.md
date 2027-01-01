# Thunder MCP 1.1 Architecture

[简体中文](architecture.md) | **English**

[User guide](../README.en.md) · [Changelog](../CHANGELOG.en.md)

## Runtime architecture

Each local user runs one Bun process that can serve multiple MCP clients. The server pairs with a single Thunderbird profile. The extension initiates the WebSocket connection and performs all mail operations through Thunderbird’s MailExtension APIs. The server needs no IMAP or SMTP passwords.

```mermaid
flowchart TB
  A["Local MCP clients"] -->|Streamable HTTP| M
  subgraph S["Bun.serve · 127.0.0.1"]
    M["/mcp · Bearer token"] --> P["Tool registration and account scope"]
    P --> G["Request tracking, timeouts and cancellation"]
    G --> W["/bridge · Paired connection"]
    P --> D["Downloaded files"]
    W <--> X["MCP access, clients and tokens"]
  end
  subgraph T["Thunderbird"]
    B["Extension background page"] <--> W
    O["Local extension settings"] <--> B
    B --> R["Read-only queries and short-lived references"]
    B --> J["Pending operations and results"]
    J --> U["Local review page"]
    U -->|User approval| E["Recheck the plan and permissions"]
    J -->|Deletion with confirmation off| E
    E --> F["MailExtension APIs"]
    R --> F
    E --> J
  end
```

The server uses the [MCP SDK’s HTTP handler](https://ts.sdk.modelcontextprotocol.io/v2/serving/web-standard.html) and [Bun WebSockets](https://bun.com/docs/runtime/http/websockets). Each client uses its own token and account scope. All clients share one extension connection. Opening the server URL does not start the process. With MCP access enabled, clients can still initialize a session, list tools and call `mail_status` while the extension is offline. See the [user guide](../README.en.md#connect-an-mcp-client) for Codex, OpenCode, DeepSeek Harness, VS Code and Cursor examples.

## Source layout

```text
packages/
├── server/src/
│   ├── main.ts                 Process lifecycle
│   ├── config.ts               Private configuration and credential validation
│   ├── access.ts               Local MCP access, clients, permissions and tokens
│   ├── http.ts                 Single listener, routing and client identification
│   ├── auth.ts                 Token validation and extension origin binding
│   ├── bridge/                 Connections, handshake, heartbeat and request tracking
│   ├── mail/                   Account scope, response checks and attachment downloads
│   └── mcp/register.ts         MCP tools, inputs, outputs and error mapping
├── extension/
│   ├── manifest.json           Manifest V2 persistent background page and optional permissions
│   ├── src/
│   │   ├── background.ts       Pairing recovery and local UI messages
│   │   ├── confirmation.ts     Local confirmation settings for three deletion actions
│   │   ├── bridge/             WebSocket client and request dispatch
│   │   ├── mail/               Accounts, queries, references, attachments, moves, deletion and composition
│   │   ├── operations/         Pending plans, serial execution, deduplication and receipts
│   │   └── ui/                 Settings and local review pages
│   └── tests/                  Isolated extension tests
└── protocol/src/
    ├── index.ts                Versions, frame formats and authentication
    ├── admin.ts                Access management messages for the paired extension
    └── mail.ts                 Zod schemas for commands, results and errors
scripts/                        Initial configuration, extension packaging and Windows distribution
tests/
├── contract/                   Protocol contracts
├── integration/                Multiple clients, connections, attachments and errors
├── thunderbird/                Temporary profile, synthetic messages and loopback SMTP sink
└── windows/                    Release installation and removal tests
```

The dependency graph is `server → protocol ← extension`. Neither side imports production code from the other. Zod validates commands and results at runtime. Remote clients cannot run arbitrary scripts, change permissions or decide the outcome of a pending review.

## Identity and data handling

- The HTTP server listens only on the IPv4 loopback interface. It checks the host, port, path, request size and Bearer credentials. It rejects requests with a web page origin or URL query parameters. Local transport uses no TLS. Keep the listener off the LAN and the public internet.
- The extension uses a separate pairing key. The HMAC-SHA256 handshake proof covers the nonces, role, extension version, protocol version and Thunderbird version. After the first successful authentication, the server records the extension’s origin. Another profile cannot replace an active extension connection.
- The server derives `clientId` and `accountIds` from the token. Clients cannot supply their own values. The configuration can limit which accounts the primary token can access. By default, the server hides tools that modify mail from additional clients. Sessions that share a token share a client identity.
- The pairing key and server credentials reside in a private directory for the local user. The extension keeps pairing settings and time-limited operation records in `storage.local`. Logs exclude mail and credentials. The bridge processes message bodies and previews temporarily in memory. Explicit downloads, saved drafts and mail remain in their respective storage locations.
- The extension requires `accountsRead`, `messagesRead`, local storage and loopback access. Optional permissions cover moving messages (`messagesMove`), changing read status and tags (`messagesUpdate`), permanent deletion and emptying Trash (`messagesDelete`), saving drafts (`compose` and `compose.save`) and sending mail (`compose.send`). Permanent deletion is disabled by default and requires a separate grant from moving messages. Only the three deletion actions described below support turning off confirmation.

### Pairing and access management

For initial pairing, the user enters the port and pairing key or selects the local server’s `config.json` in the extension settings. Import uses only `port` and `pairingKey` to populate the form and leaves the file unchanged. The extension saves the pairing details and connects after the user reviews the data sharing notice and consents.

The `/mcp` endpoint serves tools to clients with valid Bearer tokens. Access management starts in the extension’s settings page. The background page uses separate `admin` and `adminResult` frames over the authenticated `/bridge` connection. MCP clients have no access management tools. Pausing access makes `/mcp` return HTTP 403. Administrators can still resume access through the paired connection.

Administrators can manage individual tokens, account scopes and write access for `default` and up to 32 additional clients. Additional clients start with read-only access and can be removed individually. The settings page can copy the address, token or Bearer value. Templates use placeholders or variable references and leave third-party configuration files untouched.

Access updates include a revision to prevent stale settings pages from overwriting newer changes. The server checks the file on disk and writes the new configuration to a temporary file before replacing the original. Once the save succeeds, the new access settings take effect immediately. The server retires the old request handlers, and the extension creates a new mail session. Message references, cursors, draft sending eligibility and pending reviews from the old session expire. Viewing settings or copying credentials preserves the session.

### Bridge protocol v6

Upgrade the local server and extension together. Version 6 adds the `delete.request` and `emptyTrash.request` commands. Both sides use the same receipt schema. The bridge protocol version is independent of the Streamable HTTP transport used by MCP clients.

```mermaid
sequenceDiagram
    participant E as Extension
    participant S as Local server
    participant C as MCP client
    E->>S: hello
    S->>E: challenge
    E->>S: authenticate
    S->>E: ready
    C->>S: Call a tool
    S->>E: request (new UUID and client scope)
    E->>S: result or error
    S->>C: Tool result
    opt Timeout or cancellation
        S->>E: cancel (original request ID)
    end
```

Handshake frames have a 4 KiB limit. After the handshake, the extension accepts request frames up to 64 KiB and returns response frames up to 2 MiB. The bridge allows up to 16 concurrent calls. It assigns each request a UUID, removes pending requests on timeout or disconnect and ignores late responses.

Heartbeats run every 10 seconds. After a disconnect, the extension uses exponential backoff to reconnect, with a maximum delay of about 30 seconds. Close codes 4400, 4401, 4406, 4408 and 4409 indicate a malformed frame, authentication failure, version mismatch, timeout and an existing connection, respectively.

## Mail operation safeguards

1. Searches target a physical folder in the specified account. Single-use cursors page through Thunderbird’s native message lists. The extension keeps up to 32 cursors and 1,000 short-lived message references. Both expire after five minutes and are cleared on disconnect. The extension checks the message snapshot before and after reading and uses Thunderbird’s built-in converter to turn HTML into text.
2. Attachments travel in 512 KiB chunks, with a 20 MiB limit per file. The server checks the offset, size, name and account scope. It accepts no arbitrary destination paths. Once the entire file arrives, the server adds a random filename prefix and creates the file exclusively to avoid overwriting existing files.
3. The extension takes a snapshot of each proposed change for review. It deduplicates requests by client identity, account scope and operation ID. The journal retains a digest and receipt without the message content. Up to eight plans can be pending at once, provided their targets do not overlap. The review page accepts only trusted local user interactions.
4. Requests awaiting approval do not run if the connection drops, the request expires or the user rejects it. The extension validates every batch before writing and records each operation’s result. Emptying Trash counts as one operation for the entire batch. The extension marks each outcome as unknown before starting the write and stops on error. On restart it discards unapproved plans and never retries writes with uncertain outcomes.
5. [Thunderbird message IDs](https://webextension-api.thunderbird.net/en/mv2/messages.html) can become invalid after a move or restart. A move may produce only a copy. The extension checks the move event and both folder locations to distinguish a completed move, a copy alone and an unknown outcome.
6. The [Compose API](https://webextension-api.thunderbird.net/en/mv2/compose.html) creates plain-text drafts and native replies. A client can send only an unchanged draft that it created on the same connection and that remains open in Thunderbird. The extension keeps up to 32 verification records, each valid for 30 minutes. It checks the sender identity, recipients, body and attachments before sending, consumes the single-use record and checks again in Thunderbird’s pre-send event. Users must review and send drafts manually if they have attachments, special recipients, encryption settings or user edits.

### Deletion confirmations

Moving messages to Trash, permanently deleting messages and emptying Trash each have an independent confirmation setting. All three default to reviewing every batch. Only the local user can disable a confirmation in the extension settings after reading the warning and acknowledging the risk. The extension stores the choice in `storage.local` and applies it to all authorized clients. Pending requests still require a decision. New requests for that action enter `running` without review. Permission, scope, duplicate and snapshot checks still apply. Other changes and sending always require review.

The queue checks the confirmation setting before starting each item. Restoring confirmation stops further automatic execution for that action. It cannot recall an operation already dispatched. Revoking `messagesMove` restores confirmation for moves to Trash. Revoking `messagesDelete` restores confirmation for permanent deletion and emptying Trash. Unpairing restores all defaults.

### Permanent deletion and receipts

`mail_trash_request` only moves messages. The two tools below require the separate `messagesDelete` permission. When confirmation is enabled and there are messages to delete, the local review page shows the account, folder and message count. Users can reject the request immediately. Approval requires checking a box to acknowledge that deletion is irreversible and then confirming. MCP clients cannot check the box or approve a request.

| MCP tool | Request scope | Receipt |
|---|---|---|
| `mail_delete_permanently_request` | Pass `operationId` and `refs` for 1 to 20 messages in one physical folder. Deletion can bypass Trash from the Inbox or another folder, or remove selected messages already in Trash. | `kind` is `delete`. Each message has a separate result, with `deleted` indicating success. |
| `mail_empty_trash_request` | Pass `operationId` and `accountId`. The extension locates the account’s single physical Trash folder and takes a snapshot of its direct contents at request time. It excludes subfolders and messages added later. | `kind` is `emptyTrash`. The `total` field counts messages in the snapshot. The `results` array holds one aggregate result, `["deleted"]` on full success. |

When emptying Trash, the review page previews at most the first 20 messages. The operation covers all `total` messages. If the snapshot exceeds 50,000 messages, the extension rejects the entire request with `TOO_LARGE` without truncating the list. An empty snapshot needs no approval or mail operation. The receipt immediately shows `state: "completed"`, `total: 0` and `results: []`.

Before emptying Trash, the extension rechecks the deletion permission, the folder and every message in the snapshot. It stops the whole operation if a message has moved or cannot be verified. Once the checks pass, the extension sends only the IDs from the snapshot to `messages.delete`. It reports `deleted` only after the call succeeds and `messages.onDeleted` events account for every target. If the evidence is incomplete after the call, the result is `unknown` and the extension does not retry.

## Test coverage

Routine tests cover the protocol in isolation, errors, timeouts, credentials, permissions and operation states. The Thunderbird acceptance test first loads the original XPI in a temporary profile, then uses a test copy to drive the settings and review pages. The test copy has optional permissions pre-granted and submits review decisions from a test page. Separate tests verify the requirement for genuine user clicks.

All test mail comes from temporary local folders. The SMTP sink listens only on loopback and never forwards mail. These tests do not cover live IMAP providers or delivery through public SMTP servers.
