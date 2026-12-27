import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createApp } from "../src/app";
import { openDb } from "../src/db";

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

const setup = (password?: string) => {
  const filesDir = mkdtempSync(join(tmpdir(), "car-info-mcp-"));
  const app = createApp(openDb(":memory:"), { password, filesDir });
  /** A real MCP client whose fetch goes through the whole Hono app, auth included. */
  const connect = async ({ token, modern = true }: { token?: string; modern?: boolean } = {}) => {
    const client = new Client({ name: "test", version: "1.0.0" }, modern ? { versionNegotiation: { mode: "auto" } } : {});
    const transport = new StreamableHTTPClientTransport(new URL("http://car-info.test/api/mcp"), {
      fetch: async (url, init) => app.request(new Request(String(url), init)),
      requestInit: token ? { headers: { authorization: `Bearer ${token}` } } : undefined,
    });
    await client.connect(transport);
    clients.push(client);
    const raw = async (name: string, args: Record<string, unknown> = {}) =>
      (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: any[] };
    const ok = async (name: string, args?: Record<string, unknown>) => {
      const r = await raw(name, args);
      if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
      return JSON.parse(r.content[0].text);
    };
    const fail = async (name: string, args?: Record<string, unknown>) => {
      const r = await raw(name, args);
      expect(r.isError).toBe(true);
      return r.content[0].text as string;
    };
    return { client, raw, ok, fail };
  };
  return { app, connect, filesDir };
};

const withCar = async () => {
  const s = setup();
  const mcp = await s.connect();
  const car = await mcp.ok("create_vehicle", { name: "Civic", fuel_type: "Ethanol", purchase_odometer: 100_000 });
  return { ...s, ...mcp, car };
};

const localIso = (daysAgo: number) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

describe("mcp protocol", () => {
  for (const modern of [true, false]) {
    test(`${modern ? "2026-07-28" : "2025-era"} client: handshake, tool list, call`, async () => {
      const { connect } = setup();
      const { client, ok } = await connect({ modern });
      expect(client.getProtocolEra()).toBe(modern ? "modern" : "legacy");
      expect(client.getServerVersion()?.name).toBe("car-info");
      expect(client.getInstructions()).toContain("list_vehicles");
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "create_entry", "create_reminder", "create_vehicle",
        "delete_entry", "delete_reminder", "delete_vehicle",
        "get_attachment", "get_entry", "get_stats",
        "list_attachments", "list_entries", "list_reminders", "list_vehicles",
        "update_entry", "update_reminder", "update_vehicle",
      ]);
      const create = tools.find((t) => t.name === "create_entry")!;
      expect(create.inputSchema.required?.sort()).toEqual(["date", "kind", "vehicle_id"]);
      expect(create.inputSchema.additionalProperties).toBe(false);
      for (const t of tools) {
        expect(t.description).toBeTruthy();
        expect(t.annotations?.readOnlyHint).toBe(/^(list|get)_/.test(t.name));
      }
      expect(await ok("list_vehicles")).toEqual([]);
    });
  }

  test("uses the app's login tokens and rejects everyone else", async () => {
    const { app, connect } = setup("hunter2");
    await expect(connect()).rejects.toThrow();
    await expect(connect({ token: "nope" })).rejects.toThrow();
    const res = await app.request("/api/mcp", { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    const login = await app.request("/api/login", { method: "POST", body: JSON.stringify({ password: "hunter2" }) });
    const { token } = (await login.json()) as { token: string };
    const { ok, client } = await connect({ token });
    expect(await ok("list_vehicles")).toEqual([]);
    // Logging out revokes a connected client.
    await app.request("/api/logout", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    await expect(client.listTools()).rejects.toThrow();
  });

  test("web pages can't reach it, even without a password", async () => {
    const { app } = setup();
    for (const origin of ["https://evil.example", "http://localhost"]) {
      const res = await app.request("/api/mcp", {
        method: "POST",
        headers: { origin, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(res.status).toBe(403);
    }
  });

  test("invalid arguments come back as tool errors and write nothing", async () => {
    const { ok, fail, car } = await withCar();
    const base = { vehicle_id: car.id, kind: "expense", category: "toll", date: "2026-01-01", total: 10 };
    expect(await fail("create_entry", { ...base, date: "2026-13-45" })).toContain("date");
    expect(await fail("create_entry", { ...base, kind: "gift" })).toContain("kind");
    expect(await fail("create_entry", { ...base, odometr: 5 })).toContain("odometr");
    expect(await fail("create_entry", { ...base, vehicle_id: "nope" })).toContain("list_vehicles");
    expect(await fail("create_entry", { ...base, category: undefined })).toContain("category is required");
    expect(await fail("create_entry", { ...base, category: "oil" })).toContain("insurance");
    expect(await fail("create_entry", { ...base, category: "toString" })).toContain("unknown expense category");
    expect(await fail("create_entry", { ...base, fuel_liters: 10 })).toContain("only applies to fuel");
    expect(await fail("create_entry", { ...base, kind: "service", category: "odometer", odometer_after: 5 })).toContain("needs odometer");
    expect(await fail("create_entry", { vehicle_id: car.id, kind: "fuel", date: "2026-01-01", total: 0 })).toContain("needs total");
    expect((await ok("list_entries")).matches).toBe(0);
  });
});

describe("mcp vehicles", () => {
  test("create, edit, clear a field, delete with confirmation", async () => {
    const { app, ok, fail, car } = await withCar();
    expect(car).toMatchObject({ name: "Civic", type: "car", archived: 0, current_odometer: 100_000 });
    const edited = await ok("update_vehicle", { id: car.id, plate: "ABC1D23", fuel_type: null, archived: true });
    expect(edited).toMatchObject({ name: "Civic", plate: "ABC1D23", fuel_type: null, archived: 1 });
    // Same database the app reads.
    expect(((await (await app.request("/api/vehicles")).json()) as any)[0].plate).toBe("ABC1D23");
    expect(await fail("update_vehicle", { id: car.id })).toBe("nothing to update");
    expect(await fail("update_vehicle", { id: "nope", name: "x" })).toContain("no vehicle");

    await ok("create_entry", { vehicle_id: car.id, kind: "expense", category: "toll", date: "2026-01-01", total: 5 });
    expect(await fail("delete_vehicle", { id: car.id, confirm_name: "Fit" })).toContain("Civic");
    expect(await ok("delete_vehicle", { id: car.id, confirm_name: "Civic" })).toEqual({ deleted: "Civic", records_deleted: 1 });
    expect(await ok("list_vehicles")).toEqual([]);
  });
});

describe("mcp records", () => {
  test("fuel: derives the third number and defaults like the form", async () => {
    const { ok, car } = await withCar();
    const fuel = { vehicle_id: car.id, kind: "fuel", date: "2026-10-16" };
    const first = await ok("create_entry", { ...fuel, total: 154.54, fuel_price: 6.89 });
    expect(first).toMatchObject({ fuel_liters: 22.43, full_tank: 1, fuel_type: "Ethanol", category: null });
    await ok("create_entry", { ...fuel, date: "2026-10-20", total: 100, fuel_liters: 20, fuel_type: "Premium", full_tank: false });
    const third = await ok("create_entry", { ...fuel, date: "2026-10-25", fuel_liters: 10, fuel_price: 5 });
    expect(third).toMatchObject({ total: 50, fuel_type: "Premium" });
  });

  test("fuel edits keep total, price and liters consistent", async () => {
    const { ok, car } = await withCar();
    const e = await ok("create_entry", { vehicle_id: car.id, kind: "fuel", date: "2026-10-16", total: 100, fuel_price: 5 });
    const edit = (changes: object) => ok("update_entry", { id: e.id, ...changes });
    expect(await edit({ fuel_price: 4 })).toMatchObject({ total: 100, fuel_price: 4, fuel_liters: 25 });
    expect(await edit({ fuel_liters: 20 })).toMatchObject({ total: 100, fuel_price: 5, fuel_liters: 20 });
    expect(await edit({ total: 150 })).toMatchObject({ total: 150, fuel_price: 5, fuel_liters: 30 });
    expect(await edit({ fuel_price: 6, fuel_liters: 10 })).toMatchObject({ total: 60 });
    expect(await edit({ notes: "Shell" })).toMatchObject({ total: 60, fuel_price: 6, fuel_liters: 10, notes: "Shell", kind: "fuel" });
  });

  test("fuel logged with only a total gets its price from the liters added later", async () => {
    const { ok, car } = await withCar();
    const e = await ok("create_entry", { vehicle_id: car.id, kind: "fuel", date: "2026-10-16", total: 100 });
    expect(e.fuel_liters).toBeNull();
    expect(await ok("update_entry", { id: e.id, fuel_liters: 20 })).toMatchObject({ total: 100, fuel_price: 5 });
  });

  test("service totals follow parts and labor through edits", async () => {
    const { ok, fail, car } = await withCar();
    const e = await ok("create_entry", {
      vehicle_id: car.id, kind: "service", category: "oil", date: "2026-10-01", odometer: 101_000, labor: 50,
      items: [{ name: "Oil 5W30", qty: 4, unit_price: 40 }, { name: "Filter", unit_price: 25 }],
    });
    expect(e.total).toBe(235);
    const labor = await ok("update_entry", { id: e.id, labor: 80 });
    expect(labor.total).toBe(265);
    expect(labor.items).toHaveLength(2);
    // Replacing the parts must not drop the labor from the total.
    expect(await ok("update_entry", { id: e.id, items: [{ name: "Oil 5W30", unit_price: 100 }] })).toMatchObject({ total: 180, labor: 80 });
    expect(await fail("update_entry", { id: e.id, total: 1 })).toContain("parts + labor");
    expect(await fail("update_entry", { id: e.id, full_tank: true })).toContain("only applies to fuel");
    expect((await ok("get_entry", { id: e.id })).total).toBe(180);
    expect(await ok("update_entry", { id: e.id, items: [], total: 90 })).toMatchObject({ total: 90, items: [] });
    expect((await ok("delete_entry", { id: e.id })).deleted.label).toBe("Oil & filter");
    expect(await fail("get_entry", { id: e.id })).toContain("no record");
  });

  test("search: filters, paging, totals, and economy unaffected by the filter", async () => {
    const { ok, car } = await withCar();
    const bike = await ok("create_vehicle", { name: "Nx 200", type: "motorcycle" });
    const add = (e: object) => ok("create_entry", { vehicle_id: car.id, ...e });
    await add({ kind: "fuel", date: "2026-01-01", odometer: 1000, fuel_liters: 40, total: 200 });
    await add({ kind: "fuel", date: "2026-02-01", odometer: 1500, fuel_liters: 50, total: 250 });
    await add({ kind: "service", category: "brake_pads", date: "2026-02-10", items: [{ name: "Pads", brand: "Bosch", unit_price: 300 }] });
    await add({ kind: "expense", category: "tax", date: "2026-03-01", total: 1000 });
    await ok("create_entry", { vehicle_id: bike.id, kind: "expense", category: "tax", date: "2026-03-02", total: 100 });

    expect(await ok("list_entries", { query: "bosch" })).toMatchObject({ matches: 1, matches_total: 300 });
    expect((await ok("list_entries", { query: "ipva" })).matches).toBe(2);
    expect((await ok("list_entries", { vehicle_id: car.id, category: "tax" })).matches).toBe(1);
    const feb = await ok("list_entries", { kind: "fuel", from: "2026-02-01", to: "2026-02-28" });
    expect(feb.entries).toHaveLength(1);
    expect(feb.entries[0].km_per_liter).toBe(10);
    const page = await ok("list_entries", { limit: 2, offset: 1 });
    expect(page).toMatchObject({ matches: 5, matches_total: 1850 });
    expect(page.entries.map((e: any) => e.date)).toEqual(["2026-03-01", "2026-02-10"]);
  });
});

describe("mcp reminders", () => {
  test("status, reset by logging the service, edit and delete", async () => {
    const { ok, fail, car } = await withCar();
    expect(await fail("create_reminder", { vehicle_id: car.id, title: "Oil" })).toContain("interval");
    const r = await ok("create_reminder", {
      vehicle_id: car.id, category: "oil", interval_km: 10_000, interval_months: 12,
      last_date: localIso(400), last_odometer: 95_000,
    });
    expect(r).toMatchObject({ title: "Oil & filter", state: "overdue", due_km: 105_000, km_left: 5_000 });
    expect(r.days_left).toBeLessThan(0);
    await ok("create_entry", { vehicle_id: car.id, kind: "service", category: "oil", date: localIso(0), odometer: 101_000, total: 200 });
    const [after] = await ok("list_reminders", { vehicle_id: car.id });
    expect(after).toMatchObject({ state: "ok", due_km: 111_000, km_left: 10_000, vehicle: "Civic" });
    expect(await fail("update_reminder", { id: r.id, interval_km: null, interval_months: null })).toContain("interval");
    expect(await ok("update_reminder", { id: r.id, interval_km: 5_000 })).toMatchObject({ due_km: 106_000, interval_months: 12 });
    await ok("delete_reminder", { id: r.id });
    expect(await ok("list_reminders")).toEqual([]);
  });
});

describe("mcp stats", () => {
  test("same numbers as the app, odometer swap included", async () => {
    const { ok, fail } = await withCar();
    const v = await ok("create_vehicle", { name: "Golf", purchase_price: 50_000 });
    const add = (e: object) => ok("create_entry", { vehicle_id: v.id, ...e });
    await add({ kind: "fuel", date: "2025-12-01", odometer: 10_000, fuel_liters: 30, total: 100 });
    await add({ kind: "fuel", date: "2026-02-01", odometer: 10_300, fuel_liters: 30, total: 100 });
    await add({ kind: "service", category: "odometer", date: "2026-02-10", odometer: 10_400, odometer_after: 50_000, total: 300 });
    await add({ kind: "fuel", date: "2026-03-01", odometer: 50_200, fuel_liters: 30, total: 100 });

    const all = await ok("get_stats", { vehicle_id: v.id, period: "all" });
    expect(all).toMatchObject({
      total: 600, records: 4, distance_km: 600, cost_per_km: 1, km_per_liter: 10, total_cost_of_ownership: 50_600,
      by_kind: { fuel: 300, service: 300 },
    });
    expect(all.by_month.map((m: any) => m.month)).toEqual(["2025-12", "2026-01", "2026-02", "2026-03"]);
    expect((await ok("list_vehicles")).find((x: any) => x.id === v.id).current_odometer).toBe(50_200);
    expect(await ok("get_stats", { vehicle_id: v.id, period: "2026", include_fuel: false })).toMatchObject({ total: 300, records: 1 });
    expect(await ok("get_stats", { vehicle_id: v.id, period: "2026-02" })).toMatchObject({ total: 400 });

    const fleet = await ok("get_stats", { period: "all" });
    expect(fleet.by_vehicle).toEqual([expect.objectContaining({ name: "Golf", total: 600 })]);
    expect(fleet.distance_km).toBeUndefined();
    expect(await fail("get_stats", { period: "last week" })).toContain("12m");
  });
});

describe("mcp attachments", () => {
  test("lists and opens receipts; deleting the record removes the file", async () => {
    const { app, ok, raw, fail, car, filesDir } = await withCar();
    const e = await ok("create_entry", { vehicle_id: car.id, kind: "expense", category: "insurance", date: "2026-01-01", total: 900 });
    const upload = async (name: string, type: string, body: string) => {
      const form = new FormData();
      form.set("file", new File([body], name, { type }));
      const res = await app.request(`/api/attachments?entry_id=${e.id}`, { method: "POST", body: form });
      return (await res.json()) as { id: string };
    };
    const pdf = await upload("policy.pdf", "application/pdf", "%PDF-1.4");
    const png = await upload("receipt.png", "image/png", "img");
    expect((await ok("get_entry", { id: e.id })).attachments).toHaveLength(2);
    expect(await ok("list_attachments", { vehicle_id: car.id })).toHaveLength(2);
    expect((await raw("get_attachment", { id: png.id })).content[1]).toEqual({ type: "image", data: btoa("img"), mimeType: "image/png" });
    expect((await raw("get_attachment", { id: pdf.id })).content[1].resource).toMatchObject({ mimeType: "application/pdf", blob: btoa("%PDF-1.4") });
    const big = await upload("big.pdf", "application/pdf", "x".repeat(5 * 1024 * 1024 + 1));
    expect(await fail("get_attachment", { id: big.id })).toContain("5 MB");
    await ok("delete_entry", { id: e.id });
    expect(readdirSync(filesDir)).toEqual([]);
  });
});
