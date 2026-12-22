import type { Category, GatherTask, Item, Recipe } from '../types';
import { QUALITY_ORDER } from '../lib/items';
import type { Quality } from '../lib/items';

export interface RawItem {
  id: string;
  name: string;
  category: string;
  unit?: string;
  salePrice?: number;
  description?: string;
  quality?: string;
  gear?: { realmId?: string; stage?: number };
  tool?: { skill?: string; level?: number; speedBonus?: number };
}

export interface RawVariant {
  inputs?: Record<string, number>;
  outputs?: Record<string, number>;
  degradedOutputs?: Record<string, number>;
}

export interface RawWork {
  id: string;
  name: string;
  location?: string;
  skill: string;
  kind?: string | null;
  level: number;
  durationMs: number;
  xp?: number;
  stones?: number;
  station?: string;
  inputs?: Record<string, number>;
  outputs?: Record<string, number>;
  ordinaryOnly?: boolean;
  ordinaryInputs?: string[];
  qualityCount?: Record<string, number>;
  degradedOutputs?: Record<string, number>;
  grade?: string;
  fuel?: string;
  qualityVariants?: Partial<Record<Quality, RawVariant>>;
  catches?: Array<{
    itemId: string;
    level: number;
    weight: number;
    durationMs: number;
    xp: number;
    randomOutputs?: Array<{ weight: number; outputs: Record<string, number> }>;
  }>;
}

export interface RawGameData {
  items: RawItem[];
  works: RawWork[];
  farms: RawFarm[];
  monsters?: unknown[];
  skills?: unknown[];
  xpTable?: number[];
  /** 游戏导出的全部品质/五行变体商人价，key 为物品 ID。 */
  variantPrices?: Record<string, number>;
}

const CATEGORY_MAP: Record<string, Category> = {
  矿石: 'ore',
  木材: 'wood',
  草药: 'herb',
  鱼类: 'fish',
  灵膳: 'food',
  食材: 'food',
  丹药: 'pill',
  装备: 'equip',
  工具: 'equip',
  战利品: 'material',
  金属锭: 'material',
  丝线: 'material',
  符箓: 'material',
  种子: 'material',
  灵肥: 'material',
  鱼饵: 'material',
  器物: 'other',
  信物: 'other',
  令牌: 'other',
  珍宝: 'other',
  陈设: 'other',
};

const REALM_LEVEL: Record<string, number> = {
  ningqi: 1,
  zhuji: 15,
  jindan: 30,
  yuanying: 45,
  huashen: 60,
  lianxu: 75,
  heti: 90,
  dacheng: 105,
  dujie: 120,
};

function categoryOf(raw: string): Category {
  return CATEGORY_MAP[raw] ?? 'other';
}

function tierOf(level: number): number {
  if (level >= 60) return 5;
  if (level >= 45) return 4;
  if (level >= 30) return 3;
  if (level >= 15) return 2;
  return 1;
}

export function buildRealItems(data: RawGameData): Item[] {
  return (data.items ?? []).map((raw) => {
  const gearLevel = raw.gear?.realmId ? REALM_LEVEL[raw.gear.realmId] ?? 1 : 0;
  const level = raw.tool?.level ?? (gearLevel ? gearLevel + (raw.gear?.stage ?? 0) : 1);
  return {
    id: raw.id,
    name: raw.name,
    category: categoryOf(raw.category),
    level,
    tier: tierOf(level),
    basePrice: Math.max(1, raw.salePrice ?? 1),
    unit: raw.unit || '个',
    quality: raw.quality,
    note: raw.description ? raw.description.slice(0, 120) : undefined,
    tool: raw.tool && raw.tool.skill
      ? { skill: raw.tool.skill, level: raw.tool.level ?? 1, speedBonus: raw.tool.speedBonus ?? 0 }
      : undefined,
  };
  });
}

function qualityItemId(itemId: string, quality: Quality): string {
  return quality === 'ordinary' ? itemId : `${itemId}_q_${quality}`;
}

/**
 * 客户端在加载工作数据时会按品质生成 `qualityVariants`：
 * - 燃料与 `ordinaryInputs` 中的材料保持普通品质；
 * - 其余材料换成 `_q_<品质>`，`qualityCount` 指定的数量保留普通品质；
 * - 产物换成 `_q_<品质>`，带 `grade` 的降级产物除外。
 * 新版抽取的 game-data.json 只保留基础配方，这里按同一规则还原品质变体，
 * 否则制作页只会剩普通品质。
 */
function buildQualityVariants(work: RawWork): Partial<Record<Quality, RawVariant>> {
  if (!work.inputs || !work.outputs) return {};
  const fuel = work.fuel;
  const ordinaryInputs = work.ordinaryInputs ?? [];
  const qualityCount = work.qualityCount ?? {};
  // 客户端：'ordinaryOnly' in work 时只为普通品质生成变体。
  const qualities: Quality[] = 'ordinaryOnly' in work ? ['ordinary'] : [...QUALITY_ORDER];
  const variants: Partial<Record<Quality, RawVariant>> = {};

  qualities.forEach((quality) => {
    const inputs: Record<string, number> = {};
    Object.entries(work.inputs ?? {}).forEach(([itemId, qty]) => {
      if (quality === 'ordinary' || itemId === fuel || ordinaryInputs.includes(itemId)) {
        inputs[itemId] = (inputs[itemId] ?? 0) + qty;
        return;
      }
      const variantId = qualityItemId(itemId, quality);
      const split = qualityCount[itemId];
      if (split !== undefined && split < qty) {
        inputs[variantId] = (inputs[variantId] ?? 0) + split;
        inputs[itemId] = (inputs[itemId] ?? 0) + (qty - split);
      } else {
        inputs[variantId] = (inputs[variantId] ?? 0) + qty;
      }
    });

    const outputs: Record<string, number> = {};
    Object.entries(work.outputs ?? {}).forEach(([itemId, qty]) => {
      const variantId = qualityItemId(itemId, quality);
      outputs[variantId] = (outputs[variantId] ?? 0) + qty;
    });

    const variant: RawVariant = { inputs, outputs };
    if (work.degradedOutputs) {
      variant.degradedOutputs = {};
      Object.entries(work.degradedOutputs).forEach(([itemId, qty]) => {
        const variantId = work.grade ? itemId : qualityItemId(itemId, quality);
        variant.degradedOutputs![variantId] = (variant.degradedOutputs![variantId] ?? 0) + qty;
      });
    }
    variants[quality] = variant;
  });

  return variants;
}

/**
 * 去掉配方名开头表示制作动作/技能的文字（如「锻造玄冥药镰」→「玄冥药镰」），
 * 保留带 `·材料` 的变体后缀。以材料名开头的特殊配方（如「以木灵心炼玄兽灵核」
 * 「丹渣制灵肥」「粪肥制灵肥」）不动。
 */
const RECIPE_ACTION_PREFIX_RE = /^(?:熔炼|锻造|烹饪|炼制|制作|熬制|缝制|炼化|磨制|绘制|制|绘|拓|铸|抽)/;

function recipeName(rawName: string): string {
  return rawName.replace(RECIPE_ACTION_PREFIX_RE, '');
}

export function buildRealRecipes(data: RawGameData): Recipe[] {
  return (data.works ?? [])
  .filter((work) => work.kind === 'crafting' && work.outputs && Object.keys(work.outputs).length > 0)
  .flatMap((work) => {
    const storedVariants = work.qualityVariants;
    const variants = storedVariants && Object.keys(storedVariants).length
      ? storedVariants
      : buildQualityVariants(work);
    const qualities = QUALITY_ORDER.filter((quality) => variants[quality]);
    return qualities.flatMap((quality) => {
      const variant = variants?.[quality];
      const rawInputs = variant?.inputs ?? work.inputs ?? {};
      const rawOutputs = variant?.outputs ?? work.outputs ?? {};
      const inputs = Object.entries(rawInputs).map(([itemId, qty]) => ({ itemId, qty }));
      const outputs = Object.entries(rawOutputs).map(([itemId, qty]) => ({ itemId, qty }));
      if (!inputs.length || !outputs.length) return [];
      return [{
        id: quality === 'ordinary' ? work.id : `${work.id}_q_${quality}`,
        name: recipeName(work.name),
        skill: work.skill,
        level: work.level,
        time: Math.max(1, Math.round(work.durationMs / 1000)),
        xp: work.xp ?? 0,
        quality,
        inputs,
        outputs,
        stones: work.stones || undefined,
        note: work.location ? `游戏数据 · ${work.location}` : '游戏数据',
      }];
    });
  })
  .filter((recipe) => recipe.inputs.length > 0 && recipe.outputs.length > 0);
}

const TASK_KIND: Record<string, GatherTask['kind']> = {
  mining: 'gather',
  woodcutting: 'gather',
  herbalism: 'gather',
  fishing: 'fish',
  farming: 'farm',
  husbandry: 'husbandry',
};

export function buildRealTasks(data: RawGameData): GatherTask[] {
  return (data.works ?? [])
  .filter((work) => (!work.kind || work.kind === 'gather') && TASK_KIND[work.skill])
  .map((work) => {
    const outputs = Object.entries(work.outputs ?? {})
      .filter(([, qty]) => qty > 0)
      .map(([itemId, qty]) => ({ itemId, min: qty, max: qty }));
    return {
      id: work.id,
      name: work.name,
      skill: work.skill,
      kind: TASK_KIND[work.skill],
      level: work.level,
      time: Math.max(1, Math.round(work.durationMs / 1000)),
      xp: work.xp ?? 0,
      catches: work.catches,
      location: work.location ?? '修仙世界',
      outputs,
      note: '游戏工作数据；品质随机产出未计入，按基础产物估算。',
    };
  })
  .filter((task) => task.outputs.length > 0);
}

export interface RawFarm {
  id: string;
  kind: string;
  seed: string;
  price: number;
  level: number;
  growMs: number;
  yield: number;
  xpPerHour: number;
  gatherWork?: string | null;
  island?: boolean;
}

function buildRealFarmTasks(data: RawGameData, items: Item[]): GatherTask[] {
  return (data.farms ?? []).map((farm) => {
    const item = items.find((entry) => entry.id === farm.id);
    return {
    id: `farm_${farm.id}`,
    name: `种植${item?.name ?? farm.id}`,
    skill: 'farming',
    kind: 'farm',
    level: farm.level,
    time: Math.max(1, Math.round(farm.growMs / 1000)),
    xp: Math.max(1, Math.round((farm.xpPerHour * farm.growMs) / 3600000)),
    location: farm.island ? '海岛灵田' : '洞府灵田',
    outputs: [{ itemId: farm.id, min: farm.yield, max: farm.yield }],
    note: '来自客户端灵田数据；按一茬成熟时间和基础产出估算。',
    };
  });
}

/** 洞府种植/饲养：灵田来自客户端 farms 数据，栏舍沿用基础周期。 */
export function buildFarmTasks(data: RawGameData, items: Item[]): GatherTask[] {
  return [
  ...buildRealFarmTasks(data, items),
  {
    id: 'husbandry_chicken_egg',
    name: '收取鸡蛋',
    skill: 'husbandry',
    kind: 'husbandry',
    level: 1,
    time: 4 * 3600,
    xp: 120,
    location: '禽舍',
    outputs: [{ itemId: 'chicken_egg', min: 2, max: 3 }],
    note: '按基础收取周期估算。',
  },
  {
    id: 'husbandry_sheep_milk',
    name: '收取羊乳',
    skill: 'husbandry',
    kind: 'husbandry',
    level: 5,
    time: 8 * 3600,
    xp: 240,
    location: '畜栏',
    outputs: [{ itemId: 'sheep_milk', min: 2, max: 3 }],
    note: '按基础收取周期估算。',
  },
  ];
}
