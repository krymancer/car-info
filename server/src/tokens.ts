import type { Database } from "bun:sqlite";
import type { IntegrationToken } from "../../shared/types";
import { newId, now } from "./db";
import { BadRequest } from "./fields";

const MAX_NAME = 60;
const COLUMNS = "id, name, created_at, last_used_at";

const hash = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

/**
 * Tokens for AI clients, created and revoked in Settings. They live apart from login sessions and only open
 * /api/mcp (see app.ts). Only a hash is stored, so neither the list nor a database backup gives a token away.
 */
export function createTokens(db: Database) {
  return {
    list: () =>
      db.prepare(`SELECT ${COLUMNS} FROM integration_tokens ORDER BY created_at DESC, rowid DESC`).all() as IntegrationToken[],

    /** The only moment the token itself is available. */
    create(input: unknown): IntegrationToken & { token: string } {
      const given = (input as { name?: unknown } | null)?.name;
      const name = typeof given === "string" ? given.trim() : "";
      if (!name) throw new BadRequest("name is required");
      if (name.length > MAX_NAME) throw new BadRequest(`name must be at most ${MAX_NAME} characters`);
      const token = `carinfo_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`;
      const row: IntegrationToken = { id: newId(), name, created_at: now(), last_used_at: null };
      db.prepare("INSERT INTO integration_tokens (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)").run(
        row.id, row.name, hash(token), row.created_at,
      );
      return { ...row, token };
    },

    revoke: (id: string) => db.prepare("DELETE FROM integration_tokens WHERE id = ?").run(id).changes > 0,

    /** Checks a token and notes when it was last used, at most once a minute. */
    use(token?: string): boolean {
      if (!token) return false;
      const row = db.prepare("SELECT id FROM integration_tokens WHERE token_hash = ?").get(hash(token)) as { id: string } | null;
      if (!row) return false;
      db.prepare("UPDATE integration_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)").run(
        now(), row.id, new Date(Date.now() - 60_000).toISOString(),
      );
      return true;
    },
  };
}
