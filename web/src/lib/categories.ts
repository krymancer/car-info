import {
  BatteryCharging,
  Car,
  CircleDot,
  CircleParking,
  Cog,
  Disc3,
  Droplet,
  Droplets,
  FileText,
  Filter,
  Fuel,
  Gauge,
  HardHat,
  Landmark,
  Lightbulb,
  Link2,
  type LucideIcon,
  Music,
  Paintbrush,
  ReceiptText,
  Settings2,
  ShieldCheck,
  ShowerHead,
  Siren,
  Snowflake,
  Sofa,
  Sparkles,
  Thermometer,
  Truck,
  Wind,
  Wrench,
  Zap,
} from "lucide-react";
import { CATEGORY_LABELS, KIND_LABELS } from "../../../shared/categories";
import type { Kind } from "./api";

export { FUEL_TYPES, entryLabel, entryMatches } from "../../../shared/categories";

export type KindInfo = { label: string; plural: string; icon: LucideIcon; color: string };

// Chart colors: categorical slots 1-4 validated for the dark surface (fixed order, never cycled).
export const KINDS: Record<Kind, KindInfo> = {
  service: { label: KIND_LABELS.service, plural: "Maintenance", icon: Wrench, color: "#3987e5" },
  upgrade: { label: KIND_LABELS.upgrade, plural: "Upgrades", icon: Sparkles, color: "#d95926" },
  expense: { label: KIND_LABELS.expense, plural: "Expenses", icon: ReceiptText, color: "#199e70" },
  fuel: { label: KIND_LABELS.fuel, plural: "Fuel", icon: Fuel, color: "#c98500" },
};
export const KIND_ORDER: Kind[] = ["service", "upgrade", "expense", "fuel"];

export const KIND_HINT: Record<Kind, string> = {
  service: "Repairs, oil changes, parts swapped",
  upgrade: "Mods, accessories, improvements",
  expense: "Taxes, insurance, fines, parking, wash",
  fuel: "Fill-ups and fuel economy",
};

export type Category = { id: string; label: string; icon: LucideIcon };

const ICONS: { [K in Exclude<Kind, "fuel">]: Record<keyof (typeof CATEGORY_LABELS)[K], LucideIcon> } = {
  service: {
    preventive: HardHat,
    oil: Droplet,
    air_filter: Wind,
    cabin_filter: Snowflake,
    brake_pads: Disc3,
    brake_discs: Disc3,
    brake_fluid: Droplets,
    spark_plugs: Zap,
    wipers: Car,
    tires: CircleDot,
    alignment: CircleDot,
    tire_repair: CircleDot,
    engine: Cog,
    suspension: Settings2,
    transmission: Cog,
    fluids: Droplets,
    fuel_filter: Filter,
    timing_belt: Link2,
    accessory_belt: Link2,
    coolant: Thermometer,
    ac: Snowflake,
    electrical: BatteryCharging,
    body_paint: Paintbrush,
    tow: Truck,
    inspection: Gauge,
    odometer: Gauge,
    other: Wrench,
  },
  upgrade: {
    performance: Gauge,
    lighting: Lightbulb,
    audio: Music,
    interior: Sofa,
    exterior: Car,
    wheels: CircleDot,
    suspension_up: Settings2,
    protection: ShieldCheck,
    accessory: Sparkles,
    other: Sparkles,
  },
  expense: {
    tax: Landmark,
    insurance: ShieldCheck,
    registration: FileText,
    fine: Siren,
    parking: CircleParking,
    toll: ReceiptText,
    wash: ShowerHead,
    financing: Landmark,
    other: ReceiptText,
  },
};

const withIcons = (kind: Exclude<Kind, "fuel">): Category[] =>
  Object.entries(CATEGORY_LABELS[kind]).map(([id, label]) => ({
    id,
    label,
    icon: (ICONS[kind] as Record<string, LucideIcon>)[id],
  }));

export const CATEGORIES: Record<Exclude<Kind, "fuel">, Category[]> = {
  service: withIcons("service"),
  upgrade: withIcons("upgrade"),
  expense: withIcons("expense"),
};

export function categoryOf(kind: Kind, id: string | null): Category | undefined {
  if (kind === "fuel" || !id) return undefined;
  return CATEGORIES[kind].find((c) => c.id === id);
}

export function entryIcon(e: { kind: Kind; category: string | null }): LucideIcon {
  return categoryOf(e.kind, e.category)?.icon ?? KINDS[e.kind].icon;
}
