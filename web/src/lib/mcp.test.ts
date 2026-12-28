import { describe, expect, test } from "bun:test";
import { MCP_CLIENTS, mcpSetup, mcpUrl } from "./mcp";

const url = "https://cars.example.com/api/mcp";

describe("mcp setup", () => {
  test("url comes from the server address, with or without a trailing slash", () => {
    expect(mcpUrl("https://cars.example.com")).toBe(url);
    expect(mcpUrl("https://cars.example.com/")).toBe(url);
  });

  test("every client gets the url and the token", () => {
    for (const { id } of MCP_CLIENTS) {
      expect(mcpSetup(id, url, "carinfo_abc")).toContain(url);
      expect(mcpSetup(id, url, "carinfo_abc")).toContain("Bearer carinfo_abc");
    }
  });

  test("config snippets parse", () => {
    const server = { url, headers: { Authorization: "Bearer carinfo_abc" } };
    expect(JSON.parse(mcpSetup("json", url, "carinfo_abc"))).toEqual({ mcpServers: { "car-info": server } });
    expect(Bun.TOML.parse(mcpSetup("codex", url, "carinfo_abc"))).toEqual({
      mcp_servers: { "car-info": { url, http_headers: server.headers } },
    });
  });

  test("a server without a password needs no credentials", () => {
    for (const { id } of MCP_CLIENTS) {
      expect(mcpSetup(id, url, null)).toContain(url);
      expect(mcpSetup(id, url, null)).not.toMatch(/bearer|token|null/i);
    }
  });
});
