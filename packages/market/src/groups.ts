/**
 * Item groups for browsing the auction house by kind: all ores, all bars,
 * all herbs and so on. An item's group comes from Blizzard's item class and
 * subclass (stored with the catalog) and, where those are missing or too
 * broad (ores and bars share "Metal & Stone"), from its name.
 *
 * Classic item classes: 0 consumable, 1 container, 2 weapon, 3 gem, 4 armor,
 * 7 trade goods, 9 recipe. Trade goods subclasses: 1 parts, 2 explosives,
 * 3 devices, 4 jewelcrafting, 5 cloth, 6 leather, 7 metal & stone, 8 cooking,
 * 9 herb, 10 elemental, 11 other, 12 enchanting. Consumable subclasses:
 * 1 potion, 2 elixir, 3 flask, 4 scroll, 5 food & drink, 6 item enhancement,
 * 7 bandage.
 */
export type ItemGroupKey =
  | "ore"
  | "bar"
  | "stone"
  | "gem"
  | "herb"
  | "cloth"
  | "leather"
  | "cooking"
  | "elemental"
  | "enchanting"
  | "parts"
  | "potion"
  | "elixir"
  | "food"
  | "bandage"
  | "scroll"
  | "enhance"
  | "recipe"
  | "bag"
  | "weapon"
  | "armor";

export interface ItemGroup {
  key: ItemGroupKey;
  label: string;
  /** One word or two, for buttons and picture tiles. */
  short: string;
  emoji: string;
}

/** In menu order. At most 25 (a Discord choice list and select menu hold 25). */
export const ITEM_GROUPS: readonly ItemGroup[] = [
  { key: "ore", label: "Ores", short: "Ores", emoji: "⛏️" },
  { key: "bar", label: "Bars", short: "Bars", emoji: "🧱" },
  { key: "stone", label: "Stone, flux and grinding stones", short: "Stone", emoji: "🪨" },
  { key: "gem", label: "Gems and pearls", short: "Gems", emoji: "💎" },
  { key: "herb", label: "Herbs", short: "Herbs", emoji: "🌿" },
  { key: "cloth", label: "Cloth", short: "Cloth", emoji: "🧵" },
  { key: "leather", label: "Leather and hides", short: "Leather", emoji: "🐾" },
  { key: "cooking", label: "Meat, fish and cooking", short: "Cooking", emoji: "🍖" },
  { key: "elemental", label: "Elemental", short: "Elemental", emoji: "🔥" },
  { key: "enchanting", label: "Enchanting dust, essences, shards", short: "Enchanting", emoji: "✨" },
  { key: "parts", label: "Engineering parts", short: "Parts", emoji: "⚙️" },
  { key: "potion", label: "Potions", short: "Potions", emoji: "🧪" },
  { key: "elixir", label: "Elixirs and flasks", short: "Elixirs", emoji: "⚗️" },
  { key: "food", label: "Food and drink", short: "Food", emoji: "🍞" },
  { key: "bandage", label: "Bandages", short: "Bandages", emoji: "🩹" },
  { key: "scroll", label: "Scrolls", short: "Scrolls", emoji: "📜" },
  { key: "enhance", label: "Sharpening stones, oils, armor kits", short: "Stones & oils", emoji: "🗡️" },
  { key: "recipe", label: "Recipes and patterns", short: "Recipes", emoji: "📖" },
  { key: "bag", label: "Bags", short: "Bags", emoji: "🎒" },
  { key: "weapon", label: "Weapons", short: "Weapons", emoji: "⚔️" },
  { key: "armor", label: "Armor", short: "Armor", emoji: "🛡️" },
];

const BY_KEY = new Map(ITEM_GROUPS.map((g) => [g.key, g]));
export function itemGroup(key: string): ItemGroup | undefined {
  return BY_KEY.get(key as ItemGroupKey);
}

/** Classic herbs, for items stored before the catalog kept subclasses. */
const HERBS = new Set(
  [
    "Peacebloom", "Silverleaf", "Earthroot", "Mageroyal", "Briarthorn", "Stranglekelp", "Bruiseweed", "Wild Steelbloom",
    "Grave Moss", "Kingsblood", "Liferoot", "Fadeleaf", "Goldthorn", "Khadgar's Whisker", "Wintersbite", "Firebloom",
    "Purple Lotus", "Arthas' Tears", "Sungrass", "Blindweed", "Ghost Mushroom", "Gromsblood", "Golden Sansam", "Dreamfoil",
    "Mountain Silversage", "Plaguebloom", "Icecap", "Black Lotus", "Swiftthistle", "Wildvine",
  ].map((n) => n.toLowerCase()),
);
const GEMS = /\b(pearl|shadowgem|tigerseye|malachite|moss agate|jade|citrine|aquamarine|star ruby|diamond|sapphire|emerald|large opal|moonstone|blue power crystal|green power crystal|red power crystal|yellow power crystal)\b/i;
const ELEMENTAL = /^(essence of (fire|earth|water|air|undeath)|elemental (earth|fire|water|air)|heart of (fire|the wild)|core of earth|breath of wind|globe of water|ichor of undeath|living essence)$/i;
const ENCHANTING = /( dust| essence| shard|^nexus crystal)$/i;
const ENHANCE = /(sharpening stone|weightstone|wizard oil|mana oil|armor kit)$/i;

export interface GroupableItem {
  name: string;
  itemClass: number | null;
  itemSubclass: number | null;
}

/** The browse group an item belongs to, or null when it fits none. */
export function groupOf(item: GroupableItem): ItemGroupKey | null {
  const name = item.name.trim();
  const cls = item.itemClass;
  const sub = item.itemSubclass;
  const known = cls !== null && cls !== undefined;
  // Name rules that split broad classes, and stand in when the class is unknown.
  const metalOrUnknown = !known || (cls === 7 && (sub === 7 || sub === null));
  if (metalOrUnknown && / ore$/i.test(name)) return "ore";
  if (metalOrUnknown && / bar$/i.test(name)) return "bar";
  if (!known || cls === 0 || cls === 7) {
    if (ENHANCE.test(name)) return "enhance";
  }
  if (!known) {
    if (/ stone$|^weak flux$|^strong flux$/i.test(name)) return "stone";
    if (GEMS.test(name)) return "gem";
    if (HERBS.has(name.toLowerCase())) return "herb";
    if (/ cloth$/i.test(name)) return "cloth";
    if (/ (leather|hide)$/i.test(name)) return "leather";
    if (ELEMENTAL.test(name)) return "elemental";
    if (ENCHANTING.test(name)) return "enchanting";
    if (/ potion$/i.test(name)) return "potion";
    if (/^(elixir|flask) /i.test(name)) return "elixir";
    if (/ bandage$/i.test(name)) return "bandage";
    if (/^scroll of /i.test(name)) return "scroll";
    if (/^(recipe|pattern|plans|schematic|formula|manual): /i.test(name)) return "recipe";
    return null;
  }
  switch (cls) {
    case 0:
      if (sub === 1) return "potion";
      if (sub === 2 || sub === 3) return "elixir";
      if (sub === 4) return "scroll";
      if (sub === 5) return "food";
      if (sub === 6) return "enhance";
      if (sub === 7) return "bandage";
      if (/ potion$/i.test(name)) return "potion";
      if (/^(elixir|flask) /i.test(name)) return "elixir";
      if (/ bandage$/i.test(name)) return "bandage";
      return null;
    case 1:
      return "bag";
    case 2:
      return "weapon";
    case 3:
      return "gem";
    case 4:
      return "armor";
    case 5:
    case 7:
      if (sub === 1 || sub === 2 || sub === 3) return "parts";
      if (sub === 4) return "gem";
      if (sub === 5) return "cloth";
      if (sub === 6) return "leather";
      if (sub === 7) return GEMS.test(name) ? "gem" : "stone";
      if (sub === 8) return "cooking";
      if (sub === 9) return "herb";
      if (sub === 10) return "elemental";
      if (sub === 12) return "enchanting";
      if (GEMS.test(name)) return "gem";
      if (HERBS.has(name.toLowerCase())) return "herb";
      if (ELEMENTAL.test(name)) return "elemental";
      if (ENCHANTING.test(name)) return "enchanting";
      if (/flux$/i.test(name)) return "stone";
      return null;
    case 9:
      return "recipe";
    default:
      return null;
  }
}
