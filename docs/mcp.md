# MCP server

The server speaks [MCP](https://modelcontextprotocol.io) at `/api/mcp`, so an AI client can log a fill-up, find when the brake pads were last changed or add up a year of spending. It is part of the normal server: same process, same database, same password. There is nothing extra to deploy.

- **Transport**: Streamable HTTP, stateless. Clients on the 2026-07-28 protocol and 2025-era ones both work.
- **Auth**: `Authorization: Bearer <token>`, with a token you create in the app. If `APP_PASSWORD` is unset, no token is needed and anyone who can reach the server can read and change everything.
- **Reach**: whatever can reach the web app. On the homelab that means LAN or Tailscale.

## Connect

In the app, open **Settings → AI access (MCP)**:

1. Name a token after the client that will use it and create it. Copy it right away, because it's shown only once.
2. Pick your client under *Set up a client* and copy the setup, which has the URL and the new token filled in. *Ask an agent* gives you a message to paste into the agent itself.

The same section lists the active tokens, with when each was last used, and revokes them.

### What a token can do

- Through the [tools](#tools) below, it can read, add, edit and delete every vehicle, record and reminder, and open receipts. There are no read-only tokens.
- It only works on `/api/mcp`. It can't sign in to the app, download or restore backups, or manage tokens.
- It works until you revoke it. Signing out of the app or changing `APP_PASSWORD` doesn't affect it.
- The server stores only a hash, so a lost token can't be recovered. Create another one.

### Setup by client

These are the same snippets the app gives you.

**Claude Code**

```sh
claude mcp add --transport http --scope user car-info https://cars.homelab.krymancer.dev/api/mcp \
  --header "Authorization: Bearer <token>"
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.car-info]
url = "https://cars.homelab.krymancer.dev/api/mcp"
http_headers = { "Authorization" = "Bearer <token>" }
```

To keep the token out of the file, replace the last line with `bearer_token_env_var = "CAR_INFO_TOKEN"` and set that environment variable.

**Clients configured with JSON** (Cursor and others; the exact keys vary by client)

```json
{
  "mcpServers": {
    "car-info": {
      "url": "https://cars.homelab.krymancer.dev/api/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Clients that only start local commands** (Claude Desktop's config file) can go through [`mcp-remote`](https://www.npmjs.com/package/mcp-remote):

```json
{
  "mcpServers": {
    "car-info": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://cars.homelab.krymancer.dev/api/mcp", "--header", "Authorization:${AUTH}"],
      "env": { "AUTH": "Bearer <token>" }
    }
  }
}
```

For a plain `http://` address other than localhost, add `--allow-http` to `args`.

### From a terminal

This creates the same kind of token, listed in Settings like the others. It asks for the app password:

```sh
bun run mcp:token https://cars.homelab.krymancer.dev "Claude Code on my laptop"
```

### Tokens from before the Settings section

`bun run mcp:token` used to print a login token. Those still work, but they have the same access as a signed-in device and don't show up in Settings. Replace each one with a new token, then revoke the old one:

```sh
curl -X POST -H "Authorization: Bearer <old token>" https://cars.homelab.krymancer.dev/api/logout
```

## Tools

| Tool | What it does |
| --- | --- |
| `list_vehicles` | Vehicles with ids and current odometer |
| `create_vehicle`, `update_vehicle`, `delete_vehicle` | Deleting needs the vehicle's exact name, because it takes every record with it |
| `list_entries` | Search records by vehicle, kind, category, text and dates, with the total and km/L per fill-up |
| `get_entry` | One record with its parts and receipts |
| `create_entry`, `update_entry`, `delete_entry` | Fuel, service, upgrade and expense records |
| `list_reminders` | Reminders with status, km and days left, most urgent first |
| `create_reminder`, `update_reminder`, `delete_reminder` | |
| `get_stats` | Spending by kind, category and month, cost per km, economy, cost of ownership |
| `list_attachments`, `get_attachment` | Receipts and documents; opens photos and PDFs up to 5 MB |

Things to ask: "Log 150 reais of ethanol at 4.29, odometer 101,250", "What's overdue on the Civic?", "How much did I spend on tires in 2025?".

The rules are the app's:

- Fuel needs two of total, price per liter and liters; the third is calculated. A new fill-up counts as a full tank unless told otherwise.
- With parts, a service or upgrade costs parts + labor.
- Logging a service resets the reminder in the same category.
- Stats and reminder status come from the same code as the web app (`shared/`).

On top of that, tools reject unknown fields, impossible dates, unknown categories and fields that don't belong to the record's kind. The REST API silently drops or stores those.

## Limits

- No uploading of attachments, backups, restore or imports. Use the app for those.
- Deletes can't be undone except by restoring a backup. Read-only and destructive tools are annotated, so clients can ask before running the latter.
- No OAuth. Hosted clients such as claude.ai on the web connect from the internet, so they can't reach a LAN-only server and can't use these tokens as they are.
- Requests with an `Origin` header get a 403, so web pages can't use the endpoint. Browser-based MCP clients can't either.
- "Today" (reminders, `12m`, `year`) is the server's date. Containers run in UTC by default; set `TZ`, e.g. `TZ=America/Sao_Paulo`, to use yours.

## Try it locally

```sh
DATA_DIR=/var/tmp/car-info-demo bun scripts/seed-demo.ts
DATA_DIR=/var/tmp/car-info-demo bun --cwd server src/index.ts
claude mcp add --transport http car-info-demo http://localhost:8080/api/mcp
```
