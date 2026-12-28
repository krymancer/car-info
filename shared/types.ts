// Shapes the API returns. Shared by the web app and the MCP server.
export type Kind = "fuel" | "service" | "upgrade" | "expense";

export type Vehicle = {
  id: string;
  name: string;
  type: "car" | "motorcycle" | "truck" | "other";
  make: string | null;
  model: string | null;
  year: number | null;
  plate: string | null;
  vin: string | null;
  fuel_type: string | null;
  tank_capacity: number | null;
  purchase_date: string | null;
  purchase_price: number | null;
  purchase_odometer: number | null;
  notes: string | null;
  archived: 0 | 1;
  last_odometer?: number | null;
};

export type Item = {
  id?: string;
  name: string;
  brand: string | null;
  part_number: string | null;
  qty: number;
  unit_price: number;
};

export type Entry = {
  id: string;
  vehicle_id: string;
  kind: Kind;
  category: string | null;
  title: string | null;
  date: string;
  odometer: number | null;
  /** Set on the entry where the odometer was replaced: `odometer` is the old unit's last reading. */
  odometer_after?: number | null;
  total: number;
  labor: number | null;
  shop: string | null;
  notes: string | null;
  fuel_liters: number | null;
  fuel_price: number | null;
  fuel_type: string | null;
  full_tank: 0 | 1 | null;
  items: Item[];
  attachment_count?: number;
};

export type Attachment = {
  id: string;
  vehicle_id: string;
  entry_id: string | null;
  name: string;
  mime: string;
  size: number;
  created_at: string;
};

export type Reminder = {
  id: string;
  vehicle_id: string;
  title: string;
  category: string | null;
  interval_km: number | null;
  interval_months: number | null;
  last_date: string | null;
  last_odometer: number | null;
  notes: string | null;
  effective_last_date: string | null;
  effective_last_odometer: number | null;
};

/** Access for an AI client (MCP). The token itself is only returned when it is created. */
export type IntegrationToken = {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
};
