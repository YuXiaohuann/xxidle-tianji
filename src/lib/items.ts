export const QUALITY_ORDER = ['ordinary', 'uncommon', 'rare', 'epic', 'legendary'] as const;
export type Quality = (typeof QUALITY_ORDER)[number];

export const QUALITY_LABEL: Record<Quality, string> = {
  ordinary: '普通',
  uncommon: '罕见',
  rare: '稀有',
  epic: '史诗',
  legendary: '传说',
};

export const QUALITY_COLOR: Record<Quality, string> = {
  ordinary: '#9ca3af',
  uncommon: '#4ade80',
  rare: '#60a5fa',
  epic: '#c084fc',
  legendary: '#fbbf24',
};

const QUALITY_RE = /_q_(ordinary|uncommon|rare|epic|legendary)$/;

export interface ParsedItemId {
  baseId: string;
  quality: Quality;
}

export function parseQualityId(id: string): ParsedItemId {
  const match = id.match(QUALITY_RE);
  if (!match) return { baseId: id, quality: 'ordinary' };
  return { baseId: id.slice(0, -match[0].length), quality: match[1] as Quality };
}

export function qualityRank(quality: Quality): number {
  return QUALITY_ORDER.indexOf(quality);
}

/** 从游戏物品 ID 生成可读名；已知装备/材料优先用中文名。 */
const NAME_HINTS: Record<string, string> = {
  geng_gold_spell_sword: '庚金法剑',
  geng_gold_seal: '庚金印',
  geng_gold_guard: '庚金护具',
  snow_lotus_fan: '雪莲扇',
  sandalwood_spirit_staff: '古檀灵杖',
  cloud_scale_whisk: '云鳞拂尘',
  hard_beast_bone: '坚兽骨',
  hard_beast_meat: '坚兽肉',
  ancient_beast_bone: '古兽骨',
  purple_gold_ingot: '紫金锭',
  darkiron_pickaxe: '玄铁矿镐',
  unid_gear_3: '未鉴定器胚 III',
  unid_gear_4: '未鉴定器胚 IV',
  card_voucher_basic: '月卡凭证',
  jade_bag: '灵玉袋',
  golden_core_mana_pill: '金核回灵丹',
  spirit_grass: '灵草',
  cloud_flower: '云花',
  red_reishi: '赤芝',
  nineleaf_ginseng: '九叶参',
  snow_lotus: '雪莲',
  purple_gold_ore: '紫金矿石',
  geng_gold_ore: '庚金矿石',
  darkiron_ore: '玄铁矿石',
  ancient_sandalwood: '古檀木',
  thunder_wood: '雷击木',
  cloud_scale_fish: '云鳞鱼',
  moon_catfish: '月鳢',
  silver_trout: '银鳟',
};

export function humanizeItemId(id: string): string {
  return NAME_HINTS[id] ?? id;
}

export function guessCategory(id: string): 'equip' | 'pill' | 'material' | 'other' {
  if (/(sword|staff|fan|whisk|guard|seal|pickaxe|armour|robe|boots|ring|pendant)/.test(id)) return 'equip';
  if (/pill|elixir|dan$/.test(id)) return 'pill';
  if (/(ore|ingot|bone|meat|hide|silk|log|wood|grass|flower|ginseng|lotus|fish|cinnabar)/.test(id)) return 'material';
  return 'other';
}

/** 品质变体显示名，按游戏内格式：罕见溪石斑、传说灵草。 */
export function qualityItemName(baseName: string, quality: Quality): string {
  return quality === 'ordinary' ? baseName : `${QUALITY_LABEL[quality]}${baseName}`;
}
