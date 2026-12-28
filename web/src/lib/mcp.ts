export type McpClient = "claude" | "codex" | "json" | "agent";

export const MCP_CLIENTS: { id: McpClient; label: string; hint: string }[] = [
  { id: "claude", label: "Claude Code", hint: "Run this in a terminal on the computer where you use Claude Code." },
  { id: "codex", label: "Codex", hint: "Add this to ~/.codex/config.toml and restart Codex." },
  { id: "json", label: "JSON", hint: "For Cursor and other clients set up with JSON. The exact keys can vary by client." },
  { id: "agent", label: "Ask an agent", hint: "Paste this into your AI agent and it does the setup." },
];

export const TOKEN_PLACEHOLDER = "<token>";

export const mcpUrl = (server: string) => `${server.replace(/\/+$/, "")}/api/mcp`;

/** Ready-to-paste setup for one client. `token: null` = the server has no password, so no header is needed. */
export function mcpSetup(client: McpClient, url: string, token: string | null): string {
  const bearer = token && `Bearer ${token}`;
  switch (client) {
    case "claude":
      return [
        `claude mcp add --transport http --scope user car-info "${url}"`,
        ...(bearer ? [`--header "Authorization: ${bearer}"`] : []),
      ].join(" \\\n  ");
    case "codex":
      return [
        "[mcp_servers.car-info]",
        `url = ${JSON.stringify(url)}`,
        ...(bearer ? [`http_headers = { "Authorization" = ${JSON.stringify(bearer)} }`] : []),
      ].join("\n");
    case "json":
      return JSON.stringify(
        { mcpServers: { "car-info": { url, ...(bearer ? { headers: { Authorization: bearer } } : {}) } } },
        null,
        2,
      );
    case "agent":
      return [
        "Set up the Car Info MCP server in this client, for all my projects.",
        "",
        "- Name: car-info",
        "- Transport: Streamable HTTP",
        `- URL: ${url}`,
        bearer ? `- Header: Authorization: ${bearer}` : "- Authentication: none",
        "",
        ...(bearer ? ["The token is a secret: keep it in my user configuration, never in a repository, and don't repeat it."] : []),
        "When it's connected, call list_vehicles to check that it works. Don't change any records.",
      ].join("\n");
  }
}
