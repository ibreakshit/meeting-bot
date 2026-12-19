# Meeting Bot MCP

Connect from a device on the tailnet that can open the [Meeting Bot dashboard](https://uvm.tail4e2173.ts.net/meeting-bot/). The scheduler serves Streamable HTTP at `https://uvm.tail4e2173.ts.net/meeting-bot/mcp`.

1. Sign in to the dashboard and open **Accounts → MCP API keys**.
2. Name a key for the client or device, then select **Create key**. Copy the key or the Claude Code command before closing the panel. Treat either as a password.
3. To disconnect a client, select **Revoke** beside its key in Accounts. The next request with the revoked key receives HTTP 401.

Each allowed Google login manages its own keys. This deployment has one scheduler recording identity (`SCHEDULER_USER_ID`). Its allowlisted Google logins share that identity’s Schedule, History, and transcripts. A key loses access if its login leaves the allowlist or the scheduler's recording identity changes. The scheduler persists only the key hash, public prefix, owner, and metadata in its state volume. Last use is updated at most once per minute. Each key can make 60 HTTP requests per minute.

## Claude Code

Paste the **Claude Code command** from the creation panel into your terminal, then open Claude Code and use `/mcp` to check the connection. The command has this shape.

```sh
claude mcp add --transport http meeting-bot https://uvm.tail4e2173.ts.net/meeting-bot/mcp --header "Authorization: Bearer YOUR_KEY"
```

The command contains the key. Keep it out of shared terminal histories, logs, and project config. Claude Code saves the header in its local configuration. [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp)

## Claude Desktop

Use a local stdio bridge on the device connected to the tailnet. Install Node.js, then open Claude Desktop’s developer settings and edit its local configuration. Add this entry under `mcpServers` and replace `YOUR_KEY`. Use the absolute path to `npx` if Desktop cannot find it. Fully quit and reopen Desktop after saving.

```json
{
  "mcpServers": {
    "meeting-bot": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote@0.17.4",
        "https://uvm.tail4e2173.ts.net/meeting-bot/mcp",
        "--transport", "http-only",
        "--header", "Authorization:${MEETING_BOT_AUTH}"
      ],
      "env": { "MEETING_BOT_AUTH": "Bearer YOUR_KEY" }
    }
  }
}
```

Keep the local configuration private. [Claude Desktop local configuration](https://py.sdk.modelcontextprotocol.io/get-started/real-host/) · [mcp-remote](https://github.com/geelen/mcp-remote)

## Available tools

- `list_upcoming_meetings` returns upcoming schedule entries and pending bot executions, with the join decision, link, and bot state.
- `list_meeting_history` pages through retained executions, newest meeting first, with processing status. Supply optional title and date filters to narrow the results.
- `get_meeting` returns one execution using the ID from history.
- `get_transcript` reads the published transcript with speaker names and timestamps. Use `format: "text"` for plain text with published paragraph breaks. Structured lines include Unicode code-point break offsets when available. When paging, pass back `nextOffset` as `offset` and preserve the returned `revision` to keep pages consistent.
