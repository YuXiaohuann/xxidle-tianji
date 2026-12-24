import type { CharacterProfile, GatherTask, Item, PricePoint, Recipe, Settings } from '../types';
import { recipeEconomics } from './calc';
import { avg } from './format';
import { parseQualityId, QUALITY_ORDER, qualityItemName, type Quality } from './items';

/** 游戏客户端 2026-12-24 的收藏积分档位（`collection.counts` 累计数量 → 收藏积分）。 */
export const COLLECTION_THRESHOLDS = [1, 10, 100, 1_000, 10_000, 100_000, 1_000_000, 10_000_000] as const;
export const COLLECTION_THRESHOLD_POINTS = [1, 1, 2, 3, 5, 8, 12, 18] as const;
export const COLLECTION_QUALITY_MULTIPLIER: Record<Quality, number> = {
  ordinary: 1,
  uncommon: 2,
  rare: 3,
  epic: 4,
  legendary: 5,
};
/** 妖兽志每次新击杀档位给 1/1/2/3/5 点，初见后每只妖兽另给 1 点。 */
export const BESTIARY_KILL_THRESHOLDS = [5, 20, 50, 100, 300] as const;
export const BESTIARY_POINTS = [1, 1, 2, 3, 5, 8] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readNumber(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : fallback;
}

export function readCollectionCounts(collection: unknown): Record<string, number> {
  if (!isRecord(collection) || !isRecord(collection.counts)) return {};
  const counts: Record<string, number> = {};
  for (const [itemId, value] of Object.entries(collection.counts)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
    counts[itemId] = Math.floor(value);
  }
  return counts;
}

export function collectionPointsForCount(count: number, quality: Quality): number {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  const multiplier = COLLECTION_QUALITY_MULTIPLIER[quality] ?? 1;
  let points = 0;
  COLLECTION_THRESHOLDS.forEach((threshold, index) => {
    if (safeCount >= threshold) points += COLLECTION_THRESHOLD_POINTS[index] * multiplier;
  });
  return points;
}

export interface CollectionNextTarget {
  threshold: number;
  missing: number;
  pointsGain: number;
  tierIndex: number;
}

export function nextCollectionTarget(count: number, quality: Quality): CollectionNextTarget | null {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  const tierIndex = COLLECTION_THRESHOLDS.findIndex((threshold) => safeCount < threshold);
  if (tierIndex < 0) return null;
  const threshold = COLLECTION_THRESHOLDS[tierIndex];
  return {
    threshold,
    missing: threshold - safeCount,
    pointsGain: collectionPointsForCount(threshold, quality) - collectionPointsForCount(safeCount, quality),
    tierIndex,
  };
}

export function bestiaryMasteryPoints(bestiary: unknown): number {
  if (!isRecord(bestiary)) return 0;
  let points = 0;
  for (const entry of Object.values(bestiary)) {
    if (!isRecord(entry)) continue;
    const kills = readNumber(entry.kills);
    // 与客户端 bn() 一致：初见后先记 1 点，再按 5/20/50/100/300 击杀递增。
    const tier = 1 + BESTIARY_KILL_THRESHOLDS.filter((threshold) => kills >= threshold).length;
    for (let index = 0; index < tier; index += 1) points += BESTIARY_POINTS[index] ?? 0;
  }
  return points;
}

export interface MasterySummary {
  hasCollection: boolean;
  collectionPoints: number;
  bestiaryPoints: number;
  earnedPoints: number;
  spentPoints: number;
  availablePoints: number;
  collectedEntries: number;
  totalEntries: number;
}

export function summarizeMastery(collection: unknown, bestiary: unknown): MasterySummary {
  const counts = readCollectionCounts(collection);
  const rawCounts = isRecord(collection) && isRecord(collection.counts) ? collection.counts : {};
  let collectionPoints = 0;
  let collectedEntries = 0;
  for (const [itemId, count] of Object.entries(counts)) {
    collectionPoints += collectionPointsForCount(count, parseQualityId(itemId).quality);
    if (count > 0) collectedEntries += 1;
  }
  const bestiaryPoints = bestiaryMasteryPoints(bestiary);
  const earnedPoints = collectionPoints + bestiaryPoints;
  const spentPoints = isRecord(collection) ? readNumber(collection.spent) : 0;
  return {
    hasCollection: isRecord(collection) && isRecord(collection.counts),
    collectionPoints,
    bestiaryPoints,
    earnedPoints,
    spentPoints,
    availablePoints: earnedPoints - spentPoints,
    collectedEntries,
    totalEntries: Object.keys(rawCounts).length,
  };
}

export type MasterySourceKind = 'craft' | 'gather';
export type MasterySortKey = 'cash' | 'cost' | 'time';

export interface MasteryInputNeed {
  itemId: string;
  qty: number;
  unit: number;
}

export interface MasterySourceOption {
  kind: MasterySourceKind;
  sourceId: string;
  sourceName: string;
  skill: string;
  level: number;
  /** 达到下一档需要执行该来源的次数。 */
  actions: number;
  outputPerAction: number;
  timeSec: number;
  /** 按当前价格规则，输入材料的全部市场成本 + 制作固定费用。 */
  fullCost: number;
  fixedFee: number;
  inputs: MasteryInputNeed[];
  available: boolean;
}

export interface MasteryTarget {
  targetId: string;
  baseId: string;
  name: string;
  baseName: string;
  quality: Quality;
  count: number;
  nextThreshold: number;
  missing: number;
  pointsGain: number;
  options: MasterySourceOption[];
}

export interface BuildMasteryTargetsParams {
  profile: Pick<CharacterProfile, 'skills' | 'collection'>;
  items: Item[];
  itemMap: Record<string, Item>;
  recipes: Recipe[];
  tasks: GatherTask[];
  prices: Record<string, PricePoint>;
  settings: Settings;
}

export function buildMasteryTargets(params: BuildMasteryTargetsParams): MasteryTarget[] {
  const { profile, items, itemMap, recipes, tasks, prices, settings } = params;
  const counts = readCollectionCounts(profile.collection);
  const skills = profile.skills ?? {};

  const craftByOutput = new Map<string, Array<{ recipe: Recipe; outputQty: number }>>();
  for (const recipe of recipes) {
    const outputs = new Map<string, number>();
    for (const output of recipe.outputs) {
      outputs.set(output.itemId, (outputs.get(output.itemId) ?? 0) + output.qty);
    }
    for (const [itemId, outputQty] of outputs) {
      if (outputQty <= 0) continue;
      const list = craftByOutput.get(itemId) ?? [];
      list.push({ recipe, outputQty });
      craftByOutput.set(itemId, list);
    }
  }

  const gatherByOutput = new Map<string, Array<{ task: GatherTask; expectedPerAction: number }>>();
  const addGather = (itemId: string, task: GatherTask, expectedPerAction: number) => {
    if (!itemId || expectedPerAction <= 0) return;
    const list = gatherByOutput.get(itemId) ?? [];
    const existing = list.find((entry) => entry.task.id === task.id);
    if (existing) existing.expectedPerAction += expectedPerAction;
    else list.push({ task, expectedPerAction });
    gatherByOutput.set(itemId, list);
  };
  for (const task of tasks) {
    for (const output of task.outputs) {
      const expected = avg(output.min, output.max);
      if (expected <= 0) continue;
      if (output.qualityWeights?.length) {
        for (const weighted of output.qualityWeights) {
          if (weighted.weight <= 0) continue;
          addGather(weighted.itemId, task, expected * weighted.weight);
        }
      } else if (output.itemId) {
        addGather(output.itemId, task, expected);
      }
    }
  }

  const targets: MasteryTarget[] = [];
  for (const base of items) {
    if (parseQualityId(base.id).quality !== 'ordinary') continue;
    for (const quality of QUALITY_ORDER) {
      const targetId = quality === 'ordinary' ? base.id : `${base.id}_q_${quality}`;
      const count = counts[targetId] ?? 0;
      const nextTarget = nextCollectionTarget(count, quality);
      if (!nextTarget) continue;

      const options: MasterySourceOption[] = [];
      for (const { recipe, outputQty } of craftByOutput.get(targetId) ?? []) {
        const actions = Math.max(1, Math.ceil(nextTarget.missing / outputQty));
        const economics = recipeEconomics(recipe, prices, settings.priceMode, settings.taxRate, settings.fee, itemMap, 1, settings.priceRules);
        options.push({
          kind: 'craft',
          sourceId: recipe.id,
          sourceName: recipe.name,
          skill: recipe.skill,
          level: recipe.level,
          actions,
          outputPerAction: outputQty,
          timeSec: recipe.time * actions,
          fullCost: (economics.cost + economics.fee) * actions,
          fixedFee: economics.fee * actions,
          inputs: economics.inputs
            .filter((input) => input.qty > 0)
            .map((input) => ({ itemId: input.itemId, qty: input.qty * actions, unit: input.unit })),
          available: (skills[recipe.skill] ?? 0) >= recipe.level,
        });
      }
      for (const { task, expectedPerAction } of gatherByOutput.get(targetId) ?? []) {
        const actions = Math.max(1, Math.ceil(nextTarget.missing / expectedPerAction));
        options.push({
          kind: 'gather',
          sourceId: task.id,
          sourceName: task.name,
          skill: task.skill,
          level: task.level,
          actions,
          outputPerAction: expectedPerAction,
          timeSec: task.time * actions,
          fullCost: 0,
          fixedFee: 0,
          inputs: [],
          available: (skills[task.skill] ?? 0) >= task.level,
        });
      }
      if (!options.length) continue;

      const targetItem = itemMap[targetId];
      targets.push({
        targetId,
        baseId: base.id,
        name: targetItem?.name ?? qualityItemName(base.name, quality),
        baseName: base.name,
        quality,
        count,
        nextThreshold: nextTarget.threshold,
        missing: nextTarget.missing,
        pointsGain: nextTarget.pointsGain,
        options,
      });
    }
  }
  return targets;
}

export function masteryStock(profile: Pick<CharacterProfile, 'storage' | 'inventory' | 'carried'>): Record<string, number> {
  const stock: Record<string, number> = {};
  for (const source of [profile.storage, profile.inventory, profile.carried]) {
    if (!source) continue;
    for (const [itemId, value] of Object.entries(source)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
      stock[itemId] = (stock[itemId] ?? 0) + Math.floor(value);
    }
  }
  return stock;
}

export function optionCashCost(option: MasterySourceOption, stock: Record<string, number>): number {
  let cash = option.fixedFee;
  for (const input of option.inputs) {
    cash += Math.max(0, input.qty - (stock[input.itemId] ?? 0)) * input.unit;
  }
  return Math.max(0, cash);
}

function optionPerPoint(option: MasterySourceOption, points: number, stock: Record<string, number>, sortKey: MasterySortKey): number {
  if (sortKey === 'time') return option.timeSec / points;
  if (sortKey === 'cost') return option.fullCost / points;
  return optionCashCost(option, stock) / points;
}

function compareOptions(
  left: MasterySourceOption,
  right: MasterySourceOption,
  points: number,
  stock: Record<string, number>,
  sortKey: MasterySortKey,
): number {
  const primary = optionPerPoint(left, points, stock, sortKey) - optionPerPoint(right, points, stock, sortKey);
  if (Math.abs(primary) > 1e-9) return primary;
  const cost = left.fullCost / points - right.fullCost / points;
  if (Math.abs(cost) > 1e-9) return cost;
  const time = left.timeSec / points - right.timeSec / points;
  if (Math.abs(time) > 1e-9) return time;
  return left.sourceId.localeCompare(right.sourceId) || left.kind.localeCompare(right.kind);
}

export interface RankedMasteryTarget {
  target: MasteryTarget;
  option: MasterySourceOption;
  fullCostPerPoint: number;
  cashPerPoint: number;
  timePerPoint: number;
  cashCost: number;
}

export function rankMasteryTargets(
  targets: MasteryTarget[],
  stock: Record<string, number>,
  sortKey: MasterySortKey,
): RankedMasteryTarget[] {
  const ranked: RankedMasteryTarget[] = [];
  for (const target of targets) {
    const options = target.options.filter((option) => option.available);
    if (!options.length) continue;
    options.sort((left, right) => compareOptions(left, right, target.pointsGain, stock, sortKey));
    const option = options[0];
    ranked.push({
      target,
      option,
      fullCostPerPoint: option.fullCost / target.pointsGain,
      cashPerPoint: optionCashCost(option, stock) / target.pointsGain,
      timePerPoint: option.timeSec / target.pointsGain,
      cashCost: optionCashCost(option, stock),
    });
  }
  return ranked.sort((left, right) => {
    const lp = left.option;
    const rp = right.option;
    const primary = optionPerPoint(lp, left.target.pointsGain, stock, sortKey)
      - optionPerPoint(rp, right.target.pointsGain, stock, sortKey);
    if (Math.abs(primary) > 1e-9) return primary;
    const cost = left.fullCostPerPoint - right.fullCostPerPoint;
    if (Math.abs(cost) > 1e-9) return cost;
    const time = left.timePerPoint - right.timePerPoint;
    if (Math.abs(time) > 1e-9) return time;
    return left.target.targetId.localeCompare(right.target.targetId);
  });
}

export interface MasteryPlanConfig {
  targetPoints: number;
  budget: number | null;
  timeLimitSec: number | null;
  perPointCap: number | null;
  sortKey: MasterySortKey;
}

export interface MasteryPlanRow {
  target: MasteryTarget;
  option: MasterySourceOption;
  pointsGain: number;
  fullCost: number;
  cashCost: number;
  timeSec: number;
}

export interface MasteryMaterialNeed {
  itemId: string;
  quantity: number;
  have: number;
  buyQuantity: number;
  unit: number;
  buyCost: number;
}

export interface MasteryPlan {
  rows: MasteryPlanRow[];
  targetPoints: number;
  gainedPoints: number;
  reachedTarget: boolean;
  totalCash: number;
  totalFullCost: number;
  totalMaybeFee: number;
  totalTimeSec: number;
  materialNeeds: MasteryMaterialNeed[];
  initialStock: Record<string, number>;
  leftoverStock: Record<string, number>;
}

export function planMastery(
  targets: MasteryTarget[],
  config: MasteryPlanConfig,
  initialStock: Record<string, number>,
): MasteryPlan {
  const targetPoints = Math.max(1, Math.floor(Number(config.targetPoints) || 1));
  const budget = config.budget != null && Number.isFinite(config.budget) ? Math.max(0, config.budget) : null;
  const timeLeftInitial = config.timeLimitSec != null && Number.isFinite(config.timeLimitSec)
    ? Math.max(0, config.timeLimitSec)
    : null;
  const cap = config.perPointCap != null && Number.isFinite(config.perPointCap) ? Math.max(0, config.perPointCap) : null;
  const sortKey = config.sortKey;

  const stock = { ...initialStock };
  const remaining = targets.filter((target) => target.options.some((option) => option.available));
  const selected = new Set<string>();
  const rows: MasteryPlanRow[] = [];
  let gainedPoints = 0;
  let totalCash = 0;
  let totalFullCost = 0;
  let totalMaybeFee = 0;
  let totalTimeSec = 0;
  let budgetLeft = budget;
  let timeLeft = timeLeftInitial;

  while (gainedPoints < targetPoints) {
    let best: { target: MasteryTarget; option: MasterySourceOption; metric: number } | null = null;
    for (const target of remaining) {
      if (selected.has(target.targetId)) continue;
      let options = target.options.filter((option) => option.available);
      const capNow = cap;
      const budgetNow = budgetLeft;
      const timeNow = timeLeft;
      if (capNow != null) options = options.filter((option) => option.fullCost / target.pointsGain <= capNow + 1e-9);
      if (budgetNow != null) options = options.filter((option) => optionCashCost(option, stock) <= budgetNow + 1e-9);
      if (timeNow != null) options = options.filter((option) => option.timeSec <= timeNow + 1e-9);
      if (!options.length) continue;
      options.sort((left, right) => compareOptions(left, right, target.pointsGain, stock, sortKey));
      const option = options[0];
      const metric = optionPerPoint(option, target.pointsGain, stock, sortKey);
      if (!best || metric < best.metric - 1e-9
        || (Math.abs(metric - best.metric) <= 1e-9
          && compareOptions(option, best.option, target.pointsGain, stock, sortKey) < 0)) {
        best = { target, option, metric };
      }
    }
    if (!best) break;
    const { target, option } = best;
    const cashCost = optionCashCost(option, stock);
    for (const input of option.inputs) {
      stock[input.itemId] = Math.max(0, (stock[input.itemId] ?? 0) - input.qty);
    }
    selected.add(target.targetId);
    gainedPoints += target.pointsGain;
    totalCash += cashCost;
    totalFullCost += option.fullCost;
    totalMaybeFee += option.fixedFee;
    totalTimeSec += option.timeSec;
    if (budgetLeft != null) budgetLeft = Math.max(0, budgetLeft - cashCost);
    if (timeLeft != null) timeLeft = Math.max(0, timeLeft - option.timeSec);
    rows.push({
      target,
      option,
      pointsGain: target.pointsGain,
      fullCost: option.fullCost,
      cashCost,
      timeSec: option.timeSec,
    });
  }

  const required = new Map<string, { qty: number; cost: number }>();
  for (const row of rows) {
    for (const input of row.option.inputs) {
      const entry = required.get(input.itemId) ?? { qty: 0, cost: 0 };
      entry.qty += input.qty;
      entry.cost += input.qty * input.unit;
      required.set(input.itemId, entry);
    }
  }
  const materialNeeds: MasteryMaterialNeed[] = Array.from(required.entries())
    .map(([itemId, entry]) => {
      const have = initialStock[itemId] ?? 0;
      const buyQuantity = Math.max(0, entry.qty - have);
      const unit = entry.qty > 0 ? entry.cost / entry.qty : 0;
      return { itemId, quantity: entry.qty, have, buyQuantity, unit, buyCost: buyQuantity * unit };
    })
    .sort((left, right) => right.buyCost - left.buyCost
      || right.buyQuantity - left.buyQuantity
      || left.itemId.localeCompare(right.itemId));

  return {
    rows,
    targetPoints,
    gainedPoints,
    reachedTarget: gainedPoints >= targetPoints,
    totalCash,
    totalFullCost,
    totalMaybeFee,
    totalTimeSec,
    materialNeeds,
    initialStock: { ...initialStock },
    leftoverStock: stock,
  };
}
