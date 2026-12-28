import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { openDb } from "../src/db";

const PASSWORD = "hunter2";

const start = (db = openDb(":memory:"), password: string | null = PASSWORD) => {
  const app = createApp(db, { password: password ?? undefined, filesDir: mkdtempSync(join(tmpdir(), "car-info-tokens-")) });
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => null)) as any };
  };
  const login = async () => (await call("POST", "/login", undefined, { password: PASSWORD })).json.token as string;
  /** Status of a real tool call through the MCP endpoint. */
  const mcp = async (token?: string) => {
    const res = await app.request("/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_vehicles", arguments: {} } }),
    });
    if (res.status === 200) expect(await res.text()).toContain('"result"');
    return res.status;
  };
  return { app, db, call, login, mcp };
};

describe("integration tokens", () => {
  test("shown once, stored hashed, listed without the secret", async () => {
    const { call, login, db } = start();
    const session = await login();
    const made = await call("POST", "/tokens", session, { name: "  Claude Code  " });
    expect(made.status).toBe(201);
    expect(made.headers.get("cache-control")).toBe("no-store");
    expect(made.json.name).toBe("Claude Code");
    expect(made.json.token).toMatch(/^carinfo_[\w-]{43}$/);
    expect(made.json.token).not.toBe(session);

    const list = await call("GET", "/tokens", session);
    expect(list.json).toEqual([{ id: made.json.id, name: "Claude Code", created_at: made.json.created_at, last_used_at: null }]);
    expect(JSON.stringify(db.prepare("SELECT * FROM integration_tokens").all())).not.toContain(made.json.token);
    expect(JSON.stringify((await call("GET", "/export", session)).json)).not.toContain("Claude Code");
  });

  test("creating, listing and revoking need a signed-in session", async () => {
    const { call, login, mcp } = start();
    const { id, token } = (await call("POST", "/tokens", await login(), { name: "Codex" })).json;
    // Nobody, a made-up token, and an integration token itself.
    for (const t of [undefined, "nope", token]) {
      expect((await call("GET", "/tokens", t)).status).toBe(401);
      expect((await call("POST", "/tokens", t, { name: "x" })).status).toBe(401);
      expect((await call("DELETE", `/tokens/${id}`, t)).status).toBe(401);
    }
    expect(await mcp(token)).toBe(200);
  });

  test("open the MCP endpoint and nothing else", async () => {
    const { app, call, login, mcp } = start();
    const { token } = (await call("POST", "/tokens", await login(), { name: "Codex" })).json;
    expect(await mcp(token)).toBe(200);
    for (const path of ["/vehicles", "/entries", "/export", "/backups", "/backup.sqlite", "/mcp/", "/mcp/x"]) {
      expect((await call("GET", path, token)).status).toBe(401);
    }
    expect((await call("POST", "/import", token, {})).status).toBe(401);
    expect((await app.request(`/api/attachments/x/file?token=${token}`)).status).toBe(401);
    expect((await call("GET", "/session", token)).json.authenticated).toBe(false);
    // Browser pages stay out even with a valid token.
    const page = await app.request("/api/mcp", {
      method: "POST",
      headers: { origin: "https://evil.example", authorization: `Bearer ${token}` },
    });
    expect(page.status).toBe(403);
  });

  test("revoking one leaves the session and the other tokens alone", async () => {
    const { call, login, mcp } = start();
    const session = await login();
    const a = (await call("POST", "/tokens", session, { name: "A" })).json;
    const b = (await call("POST", "/tokens", session, { name: "B" })).json;
    expect((await call("DELETE", `/tokens/${a.id}`, session)).status).toBe(200);
    expect((await call("DELETE", `/tokens/${a.id}`, session)).status).toBe(404);
    expect(await mcp(a.token)).toBe(401);
    expect(await mcp(b.token)).toBe(200);
    expect((await call("GET", "/tokens", session)).json.map((t: any) => t.name)).toEqual(["B"]);
  });

  test("signing out doesn't revoke tokens, and a token can't sign anyone out", async () => {
    const { call, login, mcp } = start();
    const session = await login();
    const { token } = (await call("POST", "/tokens", session, { name: "A" })).json;
    await call("POST", "/logout", token);
    expect((await call("GET", "/tokens", session)).status).toBe(200);
    expect(await mcp(token)).toBe(200);
    await call("POST", "/logout", session);
    expect((await call("GET", "/tokens", session)).status).toBe(401);
    expect(await mcp(token)).toBe(200);
  });

  test("last use is recorded", async () => {
    const { call, login, mcp } = start();
    const session = await login();
    const { token } = (await call("POST", "/tokens", session, { name: "A" })).json;
    await mcp(token);
    expect((await call("GET", "/tokens", session)).json[0].last_used_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test("names are checked", async () => {
    const { call, login } = start();
    const session = await login();
    for (const body of [{}, { name: "  " }, { name: 5 }, { name: "x".repeat(61) }, null]) {
      expect((await call("POST", "/tokens", session, body)).status).toBe(400);
    }
    expect((await call("GET", "/tokens", session)).json).toEqual([]);
  });

  test("without a password there is nothing to create, and MCP stays open", async () => {
    const { call, mcp } = start(undefined, null);
    expect((await call("POST", "/tokens", undefined, { name: "A" })).status).toBe(409);
    expect((await call("GET", "/tokens")).json).toEqual([]);
    expect(await mcp()).toBe(200);
  });

  test("a database from before this feature keeps its sessions and gains tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "car-info-old-"));
    try {
      const path = join(dir, "old.sqlite");
      const old = new Database(path, { create: true });
      old.exec("CREATE TABLE sessions (token TEXT PRIMARY KEY, created_at TEXT NOT NULL)");
      old.exec("INSERT INTO sessions VALUES ('old-session', '2026-01-01T00:00:00.000Z')");
      old.close();
      const { call, mcp, db } = start(openDb(path));
      expect(await mcp("old-session")).toBe(200);
      const { token } = (await call("POST", "/tokens", "old-session", { name: "A" })).json;
      expect(await mcp(token)).toBe(200);
      db.close();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
