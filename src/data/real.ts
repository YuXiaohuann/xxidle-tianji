import gameData from './game-data.json';
import type { Category, GatherTask, Item, Recipe } from '../types';
import { QUALITY_LABEL, QUALITY_ORDER } from '../lib/items';
import type { Quality } from '../lib/items';

interface RawItem {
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

interface RawWork {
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
  qualityVariants?: Partial<Record<Quality, { inputs?: Record<string, number>; outputs?: Record<string, number> }>>;
  catches?: Array<{
    itemId: string;
    level: number;
    weight: number;
    durationMs: number;
    xp: number;
    randomOutputs?: Array<{ weight: number; outputs: Record<string, number> }>;
  }>;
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

export const REAL_ITEMS: Item[] = (gameData.items as unknown as RawItem[]).map((raw) => {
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

export const REAL_RECIPES: Recipe[] = (gameData.works as unknown as RawWork[])
  .filter((work) => work.kind === 'crafting' && work.outputs && Object.keys(work.outputs).length > 0)
  .flatMap((work) => {
    const variants = work.qualityVariants;
    const qualities = variants
      ? QUALITY_ORDER.filter((quality) => variants[quality])
      : (['ordinary'] as Quality[]);
    return qualities.flatMap((quality) => {
      const variant = variants?.[quality];
      const rawInputs = variant?.inputs ?? work.inputs ?? {};
      const rawOutputs = variant?.outputs ?? work.outputs ?? {};
      const inputs = Object.entries(rawInputs).map(([itemId, qty]) => ({ itemId, qty }));
      const outputs = Object.entries(rawOutputs).map(([itemId, qty]) => ({ itemId, qty }));
      if (!inputs.length || !outputs.length) return [];
      return [{
        id: quality === 'ordinary' ? work.id : `${work.id}_q_${quality}`,
        name: quality === 'ordinary' ? work.name : `${QUALITY_LABEL[quality]}${work.name}`,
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

const TASK_KIND: Record<string, GatherTask['kind']> = {
  mining: 'gather',
  woodcutting: 'gather',
  herbalism: 'gather',
  fishing: 'fish',
  farming: 'farm',
  husbandry: 'husbandry',
};

export const REAL_TASKS: GatherTask[] = (gameData.works as unknown as RawWork[])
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

interface RawFarm {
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

const REAL_FARM_TASKS: GatherTask[] = (gameData.farms as unknown as RawFarm[]).map((farm) => {
  const item = REAL_ITEMS.find((entry) => entry.id === farm.id);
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

/** 洞府种植/饲养：灵田来自客户端 farms 数据，栏舍沿用基础周期。 */
export const FARM_TASKS: GatherTask[] = [
  ...REAL_FARM_TASKS,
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
