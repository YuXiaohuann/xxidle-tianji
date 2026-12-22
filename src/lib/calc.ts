import type {
  Category,
  CombatParams,
  GatherTask,
  Item,
  Monster,
  PriceBasis,
  PriceMode,
  PricePoint,
  PriceRules,
  Recipe,
} from '../types';
import { avg, clamp, round } from './format';

const MATERIAL_CATEGORIES = new Set<Category>(['ore', 'wood', 'herb', 'fish', 'material']);

/** 材料类消耗品使用独立的材料取价口径；其他消耗品用消耗品口径。 */
export function inputPriceBasis(
  item: Item | undefined,
  rules: PriceRules | undefined,
  fallback: PriceBasis,
): PriceBasis {
  if (item && MATERIAL_CATEGORIES.has(item.category)) return rules?.material ?? 'buy';
  return rules?.input ?? fallback;
}

export type PriceBook = Record<string, PricePoint>;

export function marketUnitPrice(
  prices: PriceBook,
  itemId: string,
  basis: PriceBasis,
  merchantPrice = 0,
  missing: 'merchant' | 'none' = 'merchant',
): number {
  const price = prices[itemId];
  let value: number | undefined;
  if (basis === 'merchant') return merchantPrice;
  if (basis === 'none') return 0;
  if (basis === 'trade') value = price?.trade;
  else if (basis === 'sell') value = price?.sell;
  else if (basis === 'buy') value = price?.buy;
  else value = price?.custom ?? price?.sell;
  if (value == null || !Number.isFinite(value)) {
    return missing === 'merchant' ? merchantPrice : 0;
  }
  return value;
}

export interface RecipeEconomics {
  recipe: Recipe;
  cost: number;
  revenue: number;
  tax: number;
  fee: number;
  profit: number;
  margin: number;
  profitPerHour: number;
  xpPerHour: number;
  timePerCraft: number;
  outputValue: number;
  /** 装备类成品没有可信的成品价，只计算材料成本，不参与利润计算。 */
  costOnly: boolean;
  inputs: Array<{ item?: Item; itemId: string; qty: number; unit: number; subtotal: number }>;
  outputs: Array<{ item?: Item; itemId: string; qty: number; unit: number; subtotal: number }>;
}

export function recipeEconomics(
  recipe: Recipe,
  prices: PriceBook,
  mode: PriceMode,
  taxRate: number,
  fee: number,
  items: Record<string, Item>,
  quantity = 1,
  priceRules?: PriceRules,
): RecipeEconomics {
  const inputBasis: PriceBasis = priceRules?.input ?? mode;
  const outputBasis: PriceBasis = priceRules?.output ?? mode;
  const missing = priceRules?.missing ?? 'merchant';
  const inputs = recipe.inputs.map((input) => {
    const item = items[input.itemId];
    const unit = marketUnitPrice(prices, input.itemId, inputPriceBasis(item, priceRules, inputBasis), item?.basePrice ?? 0, missing);
    return { item, itemId: input.itemId, qty: input.qty * quantity, unit, subtotal: unit * input.qty * quantity };
  });
  // 装备（不含工具）的坊市行情按词条实例拆分成不同 ID，不能可靠对应到某个成品价。
  // 这类配方只计算材料成本，产出不估价、不扣税，也不参与利润排名。
  const costOnly = recipe.outputs.length > 0
    && recipe.outputs.every((output) => {
      const item = items[output.itemId];
      return item?.category === 'equip' && !item.tool;
    });
  const outputs = recipe.outputs.map((output) => {
    const item = items[output.itemId];
    if (costOnly) {
      return { item, itemId: output.itemId, qty: output.qty * quantity, unit: 0, subtotal: 0 };
    }
    const unit = marketUnitPrice(prices, output.itemId, outputBasis, item?.basePrice ?? 0, missing);
    return { item, itemId: output.itemId, qty: output.qty * quantity, unit, subtotal: unit * output.qty * quantity };
  });
  const cost = inputs.reduce((s, x) => s + x.subtotal, 0);
  const outputValue = outputs.reduce((s, x) => s + x.subtotal, 0);
  const tax = outputValue * clamp(taxRate, 0, 0.5);
  const revenue = outputValue - tax;
  const totalFee = fee * quantity + (recipe.stones ?? 0) * quantity;
  const profit = revenue - cost - totalFee;
  const totalTime = recipe.time * quantity;
  const profitPerHour = totalTime > 0 ? (profit / totalTime) * 3600 : 0;
  return {
    recipe,
    cost,
    revenue,
    tax,
    fee: totalFee,
    profit,
    margin: revenue > 0 ? profit / revenue : 0,
    profitPerHour,
    xpPerHour: totalTime > 0 ? (recipe.xp * quantity * 3600) / totalTime : 0,
    timePerCraft: totalTime,
    outputValue,
    costOnly,
    inputs,
    outputs,
  };
}

export interface TaskEconomics {
  task: GatherTask;
  outputs: Array<{
    item?: Item;
    itemId: string;
    min: number;
    max: number;
    expected: number;
    unit: number;
    subtotal: number;
    qualityWeights?: Array<{ quality: string; weight: number; itemId: string }>;
  }>;
  outputValue: number;
  tax: number;
  cost: number;
  profit: number;
  profitPerHour: number;
  /** 计入经验加成后的单次经验。 */
  xpPerRun: number;
  xpPerHour: number;
  /** 含仓库往返摊销后的单次耗时。 */
  cycleTime: number;
  /** 纯采集单次耗时。 */
  workCycle: number;
  /** 每趟仓库往返耗时（秒）。 */
  tripSeconds: number;
  /** 每趟可采集份数。 */
  itemsPerTrip: number;
  /** 采集时间占比。 */
  workShare: number;
  /** 仓库往返时间占比。 */
  tripShare: number;
  expectedItemsPerHour: number;
}

export function taskEconomics(
  task: GatherTask,
  prices: PriceBook,
  mode: PriceMode,
  taxRate: number,
  items: Record<string, Item>,
  speedBonus = 0,
  yieldBonus = 0,
  costPerHour = 0,
  xpBonus = 0,
  priceRules?: PriceRules,
  tripSeconds = 0,
  itemsPerTrip = 0,
): TaskEconomics {
  const outputBasis: PriceBasis = priceRules?.output ?? mode;
  const missing = priceRules?.missing ?? 'merchant';
  const workCycle = Math.max(1, task.time / (1 + clamp(speedBonus, 0, 2)));
  const perTrip = Math.max(0, itemsPerTrip);
  const tripTime = Math.max(0, tripSeconds);
  const tripPerItem = perTrip > 0 && tripTime > 0 ? tripTime / perTrip : 0;
  const cycle = workCycle + tripPerItem;
  const outputs = task.outputs.map((output) => {
    const item = items[output.itemId];
    const raw = avg(output.min, output.max);
    const expected = raw * (1 + clamp(yieldBonus, 0, 2));
    const baseUnit = marketUnitPrice(prices, output.itemId, outputBasis, item?.basePrice ?? 0, missing);
    const unit = output.qualityWeights?.length
      ? output.qualityWeights.reduce((sum, quality) => {
          const qualityItem = items[quality.itemId];
          const qualityUnit = marketUnitPrice(prices, quality.itemId, outputBasis, item?.basePrice ?? qualityItem?.basePrice ?? 0, missing);
          return sum + qualityUnit * quality.weight;
        }, 0)
      : baseUnit;
    return {
      item,
      itemId: output.itemId,
      min: output.min,
      max: output.max,
      expected,
      unit,
      subtotal: expected * unit,
      qualityWeights: output.qualityWeights,
    };
  });
  const outputValue = outputs.reduce((s, x) => s + x.subtotal, 0);
  const tax = outputValue * clamp(taxRate, 0, 0.5);
  const cost = (costPerHour * cycle) / 3600;
  const profit = outputValue - tax - cost;
  const xpPerRun = task.xp * (1 + clamp(xpBonus, 0, 2));
  return {
    task,
    outputs,
    outputValue,
    tax,
    cost,
    profit,
    profitPerHour: (profit / cycle) * 3600,
    xpPerRun,
    xpPerHour: (xpPerRun / cycle) * 3600,
    cycleTime: cycle,
    workCycle,
    tripSeconds: tripTime,
    itemsPerTrip: perTrip,
    workShare: cycle > 0 ? workCycle / cycle : 1,
    tripShare: cycle > 0 ? tripPerItem / cycle : 0,
    expectedItemsPerHour: (1 / cycle) * 3600,
  };
}

export interface CombatEstimate {
  monster: Monster;
  hitChance: number;
  mitigation: number;
  critMultiplier: number;
  damagePerHit: number;
  dps: number;
  killTime: number;
  cycleTime: number;
  killsPerHour: number;
  dropValue: number;
  stonesPerKill: number;
  potionCost: number;
  profitPerHour: number;
  xpPerHour: number;
  drops: Array<{ item?: Item; itemId: string; expected: number; unit: number; subtotal: number }>;
  incomingPerHour: number;
  note?: string;
}

export function combatEstimate(
  params: CombatParams,
  monster: Monster,
  prices: PriceBook,
  mode: PriceMode,
  items: Record<string, Item>,
  priceRules?: PriceRules,
): CombatEstimate {
  const outputBasis: PriceBasis = priceRules?.output ?? mode;
  const missing = priceRules?.missing ?? 'merchant';
  const hitChance = clamp(0.55 + (params.accuracy - monster.evasion) / 100, 0.35, 0.98);
  const mitigation = clamp(monster.defense / (monster.defense + 120 + monster.level * 8), 0, 0.85);
  const critMultiplier = 1 + clamp(params.critRate, 0, 1) * (Math.max(1, params.critDamage) - 1);
  const damagePerHit = Math.max(1, params.attack * params.skillMultiplier * (1 - mitigation) * critMultiplier);
  const interval = Math.max(0.3, params.attackInterval);
  const dps = (damagePerHit * hitChance) / interval;
  const killTime = monster.hp / Math.max(1, dps);
  const cycleTime = killTime + 3;
  const killsPerHour = 3600 / cycleTime;
  const drops = monster.drops.map((drop) => {
    const item = items[drop.itemId];
    const expected = avg(drop.min, drop.max) * drop.chance;
    const unit = marketUnitPrice(prices, drop.itemId, outputBasis, item?.basePrice ?? 0, missing);
    return { item, itemId: drop.itemId, expected, unit, subtotal: expected * unit };
  });
  const dropValue = drops.reduce((s, x) => s + x.subtotal, 0);
  const stonesPerKill = monster.stones;
  const potionCost = (params.potionCostPerHour * cycleTime) / 3600;
  const profitPerHour = (stonesPerKill + dropValue - potionCost) * killsPerHour;
  const incomingPerHour =
    monster.attack *
    (1 - clamp(params.defense / (params.defense + 150 + monster.level * 10), 0, 0.9)) *
    hitChance *
    3600 /
    Math.max(1, interval);
  return {
    monster,
    hitChance,
    mitigation,
    critMultiplier,
    damagePerHit,
    dps,
    killTime,
    cycleTime,
    killsPerHour,
    dropValue,
    stonesPerKill,
    potionCost,
    profitPerHour,
    xpPerHour: monster.xp * killsPerHour,
    drops,
    incomingPerHour,
    note: monster.note,
  };
}

export function recipeTier(
  recipe: Recipe,
  profileSkills: Record<string, number>,
): 'ok' | 'below' {
  return (profileSkills[recipe.skill] ?? 0) >= recipe.level ? 'ok' : 'below';
}

export function roundMoney(n: number): number {
  return round(n, 0);
}
