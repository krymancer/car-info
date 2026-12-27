// MCP server: the app's records, reminders and stats as tools for AI clients. Writes go through the same store
// as the REST API; the extra checks here mirror what the web forms enforce before they submit.
import { createMcpHandler, McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod";
import { CATEGORY_LABELS, FUEL_TYPES, categoryLabel, entryLabel, entryMatches } from "../../shared/categories";
import {
  currentOdometer,
  fillMonths,
  fuelEconomy,
  inPeriod,
  odometerSwaps,
  reminderStatus,
  summarize,
  type Period,
} from "../../shared/stats";
import type { Entry, Reminder, Vehicle } from "../../shared/types";
import { BadRequest, ENTRY_KINDS } from "./fields";
import type { Files } from "./files";
import type { Store } from "./store";

const MAX_INLINE_FILE = 5 * 1024 * 1024;

const INSTRUCTIONS = `Car Info tracks what the user's vehicles cost: fuel, maintenance ("service"), upgrades and other expenses, plus maintenance reminders.
- Call list_vehicles first: every record belongs to a vehicle_id.
- Distances are km, volumes liters, dates YYYY-MM-DD. Amounts are in the user's own currency (BRL unless they say otherwise).
- Never invent an odometer reading, price or date. Ask, or leave the optional field out.
- Logging a service in a reminder's category resets that reminder; don't also edit the reminder.
- Deletes cannot be undone from here. Confirm with the user before deleting.`;

// ---- input schemas
const id = z.string().min(1);
const date = z.iso.date().describe("YYYY-MM-DD, in the user's time zone");
const whole = z.int().nonnegative();
const amount = z.number().nonnegative();
const text = z.string();

const categoryIds = (kind: keyof typeof CATEGORY_LABELS) =>
  Object.entries(CATEGORY_LABELS[kind]).map(([key, label]) => `${key} (${label})`).join(", ");
const category = z.string().describe(
  `Category id, which depends on the kind. service: ${categoryIds("service")}. upgrade: ${categoryIds("upgrade")}. expense: ${categoryIds("expense")}. Fuel has no category.`,
);
const serviceCategory = z.enum(Object.keys(CATEGORY_LABELS.service) as [string, ...string[]]);

const vehicleShape = {
  name: z.string().trim().min(1),
  type: z.enum(["car", "motorcycle", "truck", "other"]),
  make: text.nullable(),
  model: text.nullable(),
  year: whole.nullable(),
  plate: text.nullable(),
  vin: text.nullable(),
  fuel_type: z.enum(FUEL_TYPES).nullable(),
  tank_capacity: amount.nullable().describe("Liters"),
  purchase_date: date.nullable(),
  purchase_price: amount.nullable(),
  purchase_odometer: whole.nullable(),
  notes: text.nullable(),
  archived: z.boolean().describe("Sold or no longer in use; its records are kept"),
};

const entryShape = {
  category,
  title: text.nullable().describe("Only when the category label isn't specific enough"),
  date,
  odometer: whole.nullable().describe("Odometer reading in km"),
  odometer_after: whole.nullable().describe(
    "Service only, when the odometer/instrument cluster was replaced: the new unit's first reading (`odometer` is then the old unit's last one)",
  ),
  total: z.number().describe("Total paid. Ignored on create when there are parts: it becomes parts + labor"),
  labor: amount.nullable().describe("Service/upgrade only: labor cost"),
  shop: text.nullable().describe("Workshop, store or gas station"),
  notes: text.nullable(),
  fuel_liters: amount.nullable(),
  fuel_price: amount.nullable().describe("Price per liter"),
  fuel_type: z.enum(FUEL_TYPES).nullable(),
  full_tank: z.boolean().describe("Whether the tank was filled up. Fuel economy is measured between full tanks"),
  items: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1),
        brand: text.nullable().optional(),
        part_number: text.nullable().optional(),
        qty: amount.optional().describe("Default 1"),
        unit_price: amount.optional(),
      }),
    )
    .describe("Service/upgrade only: the parts"),
};

const reminderShape = {
  title: z.string().trim().min(1),
  category: serviceCategory.nullable().describe("Service category whose logged records reset this reminder. null = manual only"),
  interval_km: whole.nullable(),
  interval_months: whole.nullable(),
  last_date: date.nullable().describe("When it was last done, if that service isn't logged in the app"),
  last_odometer: whole.nullable().describe("Odometer when it was last done, if that service isn't logged in the app"),
  notes: text.nullable(),
};

const createEntryInput = z.strictObject({
  vehicle_id: id,
  kind: z.enum(ENTRY_KINDS),
  ...z.object(entryShape).partial().shape,
  date,
});
const updateEntryInput = z.strictObject({ id, ...z.object(entryShape).partial().shape });

// ---- helpers
type Fields = Record<string, unknown>;
const round = (n: number | null, digits = 2) => (n == null ? null : Math.round(n * 10 ** digits) / 10 ** digits);
/** The server's local date (set TZ to the user's zone). */
const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};

const json = (value: unknown): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

/** Expected failures reach the model with their message; anything else is logged and stays generic. */
const guard =
  <A>(run: (args: A) => unknown) =>
  async (args: A): Promise<CallToolResult> => {
    try {
      const result = await run(args);
      return result && typeof result === "object" && "content" in result ? (result as CallToolResult) : json(result);
    } catch (err) {
      if (!(err instanceof BadRequest)) console.error(err);
      const message = err instanceof BadRequest ? err.message : "internal error";
      return { content: [{ type: "text", text: message }], isError: true };
    }
  };

function requireChange(changes: Fields) {
  if (!Object.values(changes).some((v) => v !== undefined)) throw new BadRequest("nothing to update");
}

/** Which fields make sense for which kind; the web form only shows (and sends) these. */
const KIND_FIELDS: Record<string, readonly string[]> = {
  labor: ["service", "upgrade"],
  items: ["service", "upgrade"],
  odometer_after: ["service"],
  fuel_liters: ["fuel"],
  fuel_price: ["fuel"],
  fuel_type: ["fuel"],
  full_tank: ["fuel"],
  category: ["service", "upgrade", "expense"],
};

function checkEntry(kind: Entry["kind"], input: Fields) {
  for (const [field, kinds] of Object.entries(KIND_FIELDS)) {
    if (input[field] != null && !kinds.includes(kind)) {
      throw new BadRequest(`${field} only applies to ${kinds.join("/")} records, not ${kind}`);
    }
  }
  if (kind !== "fuel" && input.category !== undefined && !categoryLabel(kind, input.category as string)) {
    throw new BadRequest(`unknown ${kind} category. Use one of: ${Object.keys(CATEGORY_LABELS[kind]).join(", ")}`);
  }
}

const FUEL_NUMBERS = ["total", "fuel_price", "fuel_liters"] as const;

/**
 * Keeps total = price x liters after a partial edit. Two given: the third is derived. One given: total is what the
 * receipt says, so it stays put and price/liters adjust around it. The store does the arithmetic for null fields.
 */
function fuelPatch(existing: Entry, patch: Fields): Fields {
  const given = FUEL_NUMBERS.filter((f) => patch[f] !== undefined);
  if (!given.length || given.length === 3 || given.some((f) => !patch[f])) return patch;
  const others = FUEL_NUMBERS.filter((f) => !given.includes(f));
  if (given.length === 1) {
    const keep = others.find((f) => existing[f]);
    if (!keep) return patch;
    return { ...patch, kind: "fuel", [keep]: existing[keep], [others.find((f) => f !== keep)!]: null };
  }
  return { ...patch, kind: "fuel", [others[0]!]: null };
}

/** With parts, the store recomputes total from exactly what it's given, so parts and labor must travel together. */
function partsPatch(existing: Entry, patch: Fields): Fields {
  const items = (patch.items as unknown[] | undefined) ?? existing.items;
  if (!items.length || (patch.items === undefined && patch.labor === undefined && patch.total === undefined)) return patch;
  if (patch.total !== undefined) {
    throw new BadRequest("this record has parts, so its total is parts + labor. Change items or labor instead of total");
  }
  return { ...patch, items, labor: patch.labor === undefined ? existing.labor : patch.labor };
}

export function createMcp(store: Store, files: Files) {
  const vehicles = () => store.listVehicles() as Vehicle[];
  const vehicle = (vehicleId: string) => {
    const v = vehicles().find((x) => x.id === vehicleId);
    if (!v) throw new BadRequest(`no vehicle with id "${vehicleId}". Call list_vehicles for the ids`);
    return v;
  };
  const entriesOf = (vehicleId?: string) => store.listEntries({ vehicle_id: vehicleId }) as unknown as Entry[];
  const entry = (entryId: string) => {
    const e = store.getEntry(entryId) as unknown as Entry | null;
    if (!e) throw new BadRequest(`no record with id "${entryId}". Call list_entries to find it`);
    return e;
  };

  const vehicleView = (v: Vehicle) => {
    const { last_odometer: _, ...rest } = v;
    return { ...rest, current_odometer: currentOdometer(entriesOf(v.id), v.purchase_odometer) };
  };

  const reminderViews = (vehicleId?: string) => {
    const scope = vehicleId ? [vehicle(vehicleId)] : vehicles();
    return scope
      .flatMap((v) => {
        const reminders = store.listReminders(v.id) as unknown as Reminder[];
        if (!reminders.length) return [];
        const entries = entriesOf(v.id);
        const odometer = currentOdometer(entries, v.purchase_odometer);
        const swaps = odometerSwaps(entries);
        return reminders.map((r) => {
          const s = reminderStatus(r, odometer, today(), swaps);
          return {
            ...r,
            vehicle: v.name,
            current_odometer: odometer,
            state: s.state,
            progress: round(s.progress)!,
            due_km: s.dueKm,
            due_date: s.dueDate,
            km_left: s.kmLeft,
            days_left: s.daysLeft,
          };
        });
      })
      .sort((a, b) => b.progress - a.progress);
  };
  const reminder = (reminderId: string) => {
    const r = reminderViews().find((x) => x.id === reminderId);
    if (!r) throw new BadRequest(`no reminder with id "${reminderId}". Call list_reminders to find it`);
    return r;
  };

  const statsFor = (vehicleId: string | undefined, period: Period, includeFuel: boolean) => {
    const entries = inPeriod(entriesOf(vehicleId), period, today());
    const s = summarize(includeFuel ? entries : entries.filter((e) => e.kind !== "fuel"));
    const totals = (t: Record<string, number>) => Object.fromEntries(Object.entries(t).map(([k, n]) => [k, round(n)]));
    return {
      records: s.count,
      total: round(s.total),
      by_kind: totals(s.byKind),
      by_category: s.byCategory.map((c) => ({ ...c, label: categoryLabel(c.kind, c.category) ?? null, total: round(c.total) })),
      by_month: fillMonths(s.byMonth).map(([month, t]) => ({ month, ...totals(t) })),
      itemized_parts: round(s.partsTotal),
      itemized_labor: round(s.laborTotal),
      // Odometers of different vehicles don't mix.
      ...(vehicleId && {
        distance_km: s.distance,
        cost_per_km: round(s.costPerKm, 3),
        km_per_liter: round(fuelEconomy(entries).average),
      }),
    };
  };

  const READ = { readOnlyHint: true, openWorldHint: false };
  const CREATE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  const UPDATE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
  const DELETE = UPDATE;

  const build = () => {
    const server = new McpServer({ name: "car-info", title: "Car Info", version: "1.0.0" }, { instructions: INSTRUCTIONS });

    // ---- vehicles
    server.registerTool(
      "list_vehicles",
      { title: "List vehicles", description: "All vehicles with their details and current odometer. Start here to get vehicle ids.", annotations: READ },
      () => guard(() => vehicles().map(vehicleView))(undefined),
    );
    server.registerTool(
      "create_vehicle",
      {
        title: "Add vehicle",
        description: "Adds a vehicle.",
        inputSchema: z.strictObject({ ...z.object(vehicleShape).partial().shape, name: vehicleShape.name }),
        annotations: CREATE,
      },
      guard((input) => vehicleView(vehicle((store.createVehicle(input) as Vehicle).id))),
    );
    server.registerTool(
      "update_vehicle",
      {
        title: "Edit vehicle",
        description: "Changes only the given fields; null clears one. Set archived to retire a vehicle without losing its history.",
        inputSchema: z.strictObject({ id, ...z.object(vehicleShape).partial().shape }),
        annotations: UPDATE,
      },
      guard(({ id, ...changes }) => {
        requireChange(changes);
        vehicle(id);
        store.updateVehicle(id, changes);
        return vehicleView(vehicle(id));
      }),
    );
    server.registerTool(
      "delete_vehicle",
      {
        title: "Delete vehicle",
        description:
          "Permanently deletes a vehicle with ALL its records, reminders and attachments. Prefer update_vehicle with archived: true. Confirm with the user first.",
        inputSchema: z.strictObject({ id, confirm_name: z.string().describe("The vehicle's exact name, as a safety check") }),
        annotations: DELETE,
      },
      guard(({ id, confirm_name }) => {
        const v = vehicle(id);
        if (v.name !== confirm_name) throw new BadRequest(`confirm_name doesn't match: this vehicle is "${v.name}"`);
        const records = entriesOf(id).length;
        store.deleteVehicle(id);
        files.prune();
        return { deleted: v.name, records_deleted: records };
      }),
    );

    // ---- entries
    server.registerTool(
      "list_entries",
      {
        title: "Search records",
        description:
          "Fuel, service, upgrade and expense records, newest first. `matches` and `matches_total` cover every match, not just the returned page. Full tanks include km_per_liter. For spending summaries use get_stats.",
        inputSchema: z.strictObject({
          vehicle_id: id.optional().describe("Omit for all vehicles"),
          kind: z.enum(ENTRY_KINDS).optional(),
          category: category.optional(),
          query: text.optional().describe("Case-insensitive text in the label, notes, shop, part names, brands or part numbers"),
          from: date.optional(),
          to: date.optional().describe("Inclusive, YYYY-MM-DD"),
          limit: z.int().min(1).max(200).default(50),
          offset: whole.default(0),
        }),
        annotations: READ,
      },
      guard((f) => {
        if (f.vehicle_id) vehicle(f.vehicle_id);
        const all = entriesOf(f.vehicle_id);
        const matches = all.filter(
          (e) =>
            (!f.kind || e.kind === f.kind) &&
            (!f.category || e.category === f.category) &&
            (!f.from || e.date >= f.from) &&
            (!f.to || e.date <= f.to) &&
            entryMatches(e, f.query ?? ""),
        );
        // Economy needs the neighboring fill-ups, so it comes from the unfiltered log, one vehicle at a time.
        const economy = new Map(
          [...new Set(all.map((e) => e.vehicle_id))].flatMap((v) => [
            ...fuelEconomy(all.filter((e) => e.vehicle_id === v)).perEntry,
          ]),
        );
        return {
          matches: matches.length,
          matches_total: round(matches.reduce((sum, e) => sum + e.total, 0)),
          entries: matches.slice(f.offset, f.offset + f.limit).map((e) => ({
            ...e,
            label: entryLabel(e),
            ...(economy.has(e.id) && { km_per_liter: round(economy.get(e.id)!) }),
          })),
        };
      }),
    );
    server.registerTool(
      "get_entry",
      {
        title: "Get record",
        description: "One record with its parts and the list of attached receipts.",
        inputSchema: z.strictObject({ id }),
        annotations: READ,
      },
      guard(({ id }) => ({ ...entry(id), attachments: files.list({ entry_id: id }) })),
    );
    server.registerTool(
      "create_entry",
      {
        title: "Log record",
        description:
          "Logs a fill-up (fuel), maintenance (service), upgrade or expense. Every kind but fuel needs a category. " +
          "Fuel: give two of total, fuel_price and fuel_liters and the third is calculated; full_tank defaults to true and fuel_type to the last one used. " +
          "Service/upgrade: with items, total is calculated as parts + labor. To log just an odometer reading, use kind service, category odometer.",
        inputSchema: createEntryInput,
        annotations: CREATE,
      },
      guard((input) => {
        const v = vehicle(input.vehicle_id);
        checkEntry(input.kind, input);
        if (input.odometer_after != null && input.odometer == null) {
          throw new BadRequest("odometer_after needs odometer, the old unit's last reading");
        }
        if (input.kind !== "fuel") {
          if (!input.category) throw new BadRequest("category is required");
          return store.createEntry(input);
        }
        if (!input.total && !(input.fuel_liters && input.fuel_price)) {
          throw new BadRequest("a fill-up needs total, or fuel_liters and fuel_price");
        }
        const last = entriesOf(v.id).find((e) => e.kind === "fuel" && e.fuel_type);
        return store.createEntry({
          ...input,
          fuel_type: input.fuel_type ?? last?.fuel_type ?? v.fuel_type ?? "Regular",
          full_tank: input.full_tank ?? true,
        });
      }),
    );
    server.registerTool(
      "update_entry",
      {
        title: "Edit record",
        description:
          "Changes only the given fields; null clears one. items replaces the whole parts list, so send every part that should remain. " +
          "Totals stay consistent: parts + labor is recalculated, and for fuel two of total/fuel_price/fuel_liters set the third (changing just one keeps the total when possible). " +
          "A record's kind and vehicle can't change: delete it and log it again.",
        inputSchema: updateEntryInput,
        annotations: UPDATE,
      },
      guard(({ id, ...changes }) => {
        requireChange(changes);
        const existing = entry(id);
        checkEntry(existing.kind, changes);
        const merged = { ...existing, ...changes };
        if (merged.odometer_after != null && merged.odometer == null) {
          throw new BadRequest("odometer_after needs odometer, the old unit's last reading");
        }
        const patch = existing.kind === "fuel" ? fuelPatch(existing, changes) : partsPatch(existing, changes);
        return store.updateEntry(id, patch);
      }),
    );
    server.registerTool(
      "delete_entry",
      {
        title: "Delete record",
        description: "Permanently deletes a record and its attachments. Confirm with the user first.",
        inputSchema: z.strictObject({ id }),
        annotations: DELETE,
      },
      guard(({ id }) => {
        const e = entry(id);
        store.deleteEntry(id);
        files.prune();
        return { deleted: { id, label: entryLabel(e), date: e.date, total: e.total } };
      }),
    );

    // ---- reminders
    server.registerTool(
      "list_reminders",
      {
        title: "List reminders",
        description:
          "Maintenance reminders with their status (overdue, soon, ok, or unknown when nothing says when it was last done), most urgent first.",
        inputSchema: z.strictObject({ vehicle_id: id.optional().describe("Omit for all vehicles") }),
        annotations: READ,
      },
      guard(({ vehicle_id }) => reminderViews(vehicle_id)),
    );
    server.registerTool(
      "create_reminder",
      {
        title: "Add reminder",
        description: "Adds a reminder due every interval_km and/or interval_months. The title defaults to the category's name.",
        inputSchema: z.strictObject({ vehicle_id: id, ...z.object(reminderShape).partial().shape }),
        annotations: CREATE,
      },
      guard((input) => {
        vehicle(input.vehicle_id);
        const title = input.title ?? categoryLabel("service", input.category ?? null);
        return reminder((store.createReminder({ ...input, title }) as Reminder).id);
      }),
    );
    server.registerTool(
      "update_reminder",
      {
        title: "Edit reminder",
        description:
          "Changes only the given fields; null clears one. To mark it done, log the service with create_entry when there is one to log; otherwise set last_date and last_odometer.",
        inputSchema: z.strictObject({ id, ...z.object(reminderShape).partial().shape }),
        annotations: UPDATE,
      },
      guard(({ id, ...changes }) => {
        requireChange(changes);
        const merged = { ...reminder(id), ...changes };
        if (!merged.interval_km && !merged.interval_months) throw new BadRequest("set an interval in km or months");
        store.updateReminder(id, changes);
        return reminder(id);
      }),
    );
    server.registerTool(
      "delete_reminder",
      {
        title: "Delete reminder",
        description: "Permanently deletes a reminder. Confirm with the user first.",
        inputSchema: z.strictObject({ id }),
        annotations: DELETE,
      },
      guard(({ id }) => {
        const r = reminder(id);
        store.deleteReminder(id);
        return { deleted: { id, title: r.title, vehicle: r.vehicle } };
      }),
    );

    // ---- stats
    server.registerTool(
      "get_stats",
      {
        title: "Spending stats",
        description:
          "Total spent, split by kind, category and month. For one vehicle also distance, cost per km, average fuel economy (km/L) and, for all time, total cost of ownership; for all vehicles a total for each.",
        inputSchema: z.strictObject({
          vehicle_id: id.optional().describe("Omit for all vehicles"),
          period: z
            .string()
            .regex(/^(all|12m|year|\d{4}(-(0[1-9]|1[0-2]))?)$/, "use all, 12m, year, YYYY or YYYY-MM")
            .default("12m")
            .describe("12m (last 12 months), year (this year), all, a year (2025) or a month (2025-03)"),
          include_fuel: z.boolean().default(true),
        }),
        annotations: READ,
      },
      guard(({ vehicle_id, period, include_fuel }) => {
        const p = period as Period;
        const stats = { period, include_fuel, ...statsFor(vehicle_id, p, include_fuel) };
        if (!vehicle_id) {
          const by_vehicle = vehicles().map((v) => {
            const s = statsFor(v.id, p, include_fuel);
            return { vehicle_id: v.id, name: v.name, records: s.records, total: s.total, by_kind: s.by_kind };
          });
          return { ...stats, by_vehicle: by_vehicle.filter((v) => v.records > 0) };
        }
        const v = vehicle(vehicle_id);
        return {
          vehicle: v.name,
          ...stats,
          ...(period === "all" &&
            v.purchase_price != null && {
              purchase_price: v.purchase_price,
              total_cost_of_ownership: round(v.purchase_price + stats.total!),
            }),
        };
      }),
    );

    // ---- attachments
    server.registerTool(
      "list_attachments",
      {
        title: "List attachments",
        description:
          "Receipts and documents (registration, insurance policy, manual). entry_id is null for documents that belong to the vehicle itself.",
        inputSchema: z.strictObject({ vehicle_id: id.optional(), entry_id: id.optional() }),
        annotations: READ,
      },
      guard((filter) => {
        if (filter.vehicle_id) vehicle(filter.vehicle_id);
        if (filter.entry_id) entry(filter.entry_id);
        return files.list(filter);
      }),
    );
    server.registerTool(
      "get_attachment",
      {
        title: "Open attachment",
        description: "Returns the photo or PDF itself, up to 5 MB.",
        inputSchema: z.strictObject({ id }),
        annotations: READ,
      },
      guard(async ({ id }) => {
        const a = files.get(id);
        if (!a) throw new BadRequest(`no attachment with id "${id}". Call list_attachments to find it`);
        if (a.size > MAX_INLINE_FILE) throw new BadRequest(`"${a.name}" is over 5 MB. Open it in the app instead`);
        const file = files.file(id);
        if (!(await file.exists())) throw new BadRequest(`the file for "${a.name}" is missing on the server`);
        const data = Buffer.from(await file.arrayBuffer()).toString("base64");
        const block = /^image\/(jpeg|png|webp|gif)$/.test(a.mime)
          ? ({ type: "image", data, mimeType: a.mime } as const)
          : ({ type: "resource", resource: { uri: `car-info://attachments/${id}`, mimeType: a.mime, blob: data } } as const);
        return { content: [{ type: "text", text: a.name }, block] };
      }),
    );

    return server;
  };

  return createMcpHandler(build, { onerror: (err) => console.error("mcp:", err.message) });
}
