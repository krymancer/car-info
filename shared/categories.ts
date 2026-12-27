import type { Entry, Kind } from "./types";

export const KIND_LABELS: Record<Kind, string> = {
  service: "Maintenance",
  upgrade: "Upgrade",
  expense: "Expense",
  fuel: "Fuel",
};

/** Category id -> label, in the order the picker shows them. The ids are what entries and reminders store. */
export const CATEGORY_LABELS = {
  service: {
    preventive: "Preventive maintenance",
    oil: "Oil & filter",
    air_filter: "Engine air filter",
    cabin_filter: "Cabin filter",
    brake_pads: "Brake pads",
    brake_discs: "Brake discs & pads",
    brake_fluid: "Brake fluid",
    spark_plugs: "Spark plugs",
    wipers: "Wipers",
    tires: "Tires",
    alignment: "Alignment & balancing",
    tire_repair: "Tire repair",
    engine: "Engine",
    suspension: "Suspension",
    transmission: "Transmission / clutch",
    fluids: "Fluids",
    fuel_filter: "Fuel filter",
    timing_belt: "Timing belt",
    accessory_belt: "Accessory belt",
    coolant: "Coolant / radiator",
    ac: "Air conditioning",
    electrical: "Electrical / battery",
    body_paint: "Body & paint",
    tow: "Tow",
    inspection: "Inspection",
    odometer: "Odometer reading",
    other: "Other",
  },
  upgrade: {
    performance: "Performance",
    lighting: "Lighting",
    audio: "Audio / multimedia",
    interior: "Interior",
    exterior: "Exterior / aero",
    wheels: "Wheels & tires",
    suspension_up: "Suspension",
    protection: "Protection / security",
    accessory: "Accessory",
    other: "Other",
  },
  expense: {
    tax: "Taxes (IPVA)",
    insurance: "Insurance",
    registration: "Registration / licensing",
    fine: "Fine",
    parking: "Parking",
    toll: "Toll",
    wash: "Wash / detailing",
    financing: "Financing",
    other: "Other",
  },
} as const satisfies Record<Exclude<Kind, "fuel">, Record<string, string>>;

export const FUEL_TYPES = ["Regular", "Premium", "Ethanol", "Diesel", "CNG", "Electric"] as const;

export function categoryLabel(kind: Kind, id: string | null): string | undefined {
  if (kind === "fuel" || !id) return undefined;
  const labels: Record<string, string> = CATEGORY_LABELS[kind];
  return Object.hasOwn(labels, id) ? labels[id] : undefined;
}

/** Title shown for an entry: explicit title, else category label, else kind label. */
export function entryLabel(e: { kind: Kind; category: string | null; title: string | null; fuel_type?: string | null }) {
  if (e.title) return e.title;
  if (e.kind === "fuel") return e.fuel_type ?? "Fuel";
  return categoryLabel(e.kind, e.category) ?? KIND_LABELS[e.kind];
}

/** Log search: case-insensitive match on the label, notes, shop and parts. */
export function entryMatches(e: Entry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [entryLabel(e), e.notes, e.shop, ...e.items.flatMap((i) => [i.name, i.brand, i.part_number])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(q);
}
