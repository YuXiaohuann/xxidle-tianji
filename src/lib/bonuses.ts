import type { CharacterProfile, GameBonuses, GatherTask, Item } from '../types';
import { parseQualityId, qualityItemName, qualityRank, type Quality } from './items';
import { sectArtsHallXpPercent } from './sect';

/** 客户端当前基础品质权重；品质加成尚未计入。 */
export const DEFAULT_QUALITY_WEIGHTS = [
  { quality: 'ordinary', weight: 0.97358 },
  { quality: 'uncommon', weight: 0.023 },
  { quality: 'rare', weight: 0.00317 },
  { quality: 'epic', weight: 0.000233 },
  { quality: 'legendary', weight: 0.0000167 },
];

export interface GatheringBonuses {
  levelSpeed: number;
  toolSpeed: number;
  xpPercent: number;
  qualityPercent: number;
  levelSource: 'computed' | 'panel' | 'none';
  toolSource: 'equipment' | 'panel' | 'none';
  xpSource: 'buffs' | 'panel' | 'none';
  toolName?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function activeAt(value: unknown, now: number): boolean {
  const row = asRecord(value);
  if (!row) return false;
  if (typeof row.startsAt === 'number' && row.startsAt > now) return false;
  if (typeof row.expiresAt === 'number' && row.expiresAt <= now) return false;
  return true;
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function directXpBonus(profile: CharacterProfile, task: GatherTask, now: number): number | null {
  let hasBuffData = false;
  let capped = 0;
  let beyond = 0;

  if (Array.isArray(profile.meals)) {
    const meal = profile.meals
      .filter((value) => activeAt(value, now))
      .map((value) => asRecord(value))
      .filter((value): value is Record<string, unknown> => !!value)
      .filter((value) => {
        const skillIds = Array.isArray(value.skillIds) ? value.skillIds : [];
        const type = typeof value.type === 'string' ? value.type : 'gathering';
        return (type === 'gathering' || type === 'all') && (skillIds.length === 0 || skillIds.includes(task.skill));
      })
      .sort((a, b) => number(b.xpPercent) - number(a.xpPercent))[0];
    if (meal) {
      hasBuffData = true;
      capped += number(meal.xpPercent);
      beyond += number(meal.beyondCapPercent);
    }
  }

  const feast = asRecord(profile.feast);
  if (feast && activeAt(feast, now)) {
    hasBuffData = true;
    capped += number(feast.percent);
  }

  const celebration = asRecord(profile.celebrationBuff);
  if (celebration && activeAt(celebration, now)) {
    hasBuffData = true;
    beyond += number(celebration.xpPercent);
  }

  // 月卡：百艺经验 +10%
  if (Array.isArray(profile.membership) && profile.membership.some((value) => activeAt(value, now))) {
    hasBuffData = true;
    capped += 10;
  }

  const collection = asRecord(profile.collection);
  const ranks = asRecord(collection?.ranks);
  if (ranks && typeof ranks.xp === 'number') {
    hasBuffData = true;
    capped += Math.max(0, ranks.xp) * 0.5;
  }

  const worldRecord = asRecord(profile.world);
  const worldEffects = Array.isArray(profile.world)
    ? profile.world
    : Array.isArray(worldRecord?.effects)
      ? worldRecord.effects
      : Array.isArray(worldRecord?.buffs)
        ? worldRecord.buffs
        : [];
  for (const effect of worldEffects) {
    const row = asRecord(effect);
    if (!row || !activeAt(row, now)) continue;
    const skillIds = Array.isArray(row.skillIds) ? row.skillIds : [];
    if (skillIds.length > 0 && !skillIds.includes(task.skill)) continue;
    if (typeof row.xpPercent !== 'number' && typeof row.beyondCapPercent !== 'number') continue;
    hasBuffData = true;
    capped += number(row.xpPercent);
    beyond += number(row.beyondCapPercent);
  }

  const artsHallXp = sectArtsHallXpPercent(profile);
  if (artsHallXp > 0) {
    hasBuffData = true;
    capped += artsHallXp;
  }

  if (!hasBuffData) return null;
  // 游戏采集经验常规上限 30%，破限部分另加。
  return Math.min(30, capped) + beyond;
}

function equippedTool(profile: CharacterProfile, task: GatherTask, items: Record<string, Item>) {
  const raw = profile.equipment?.[task.skill];
  if (raw == null) return null;
  const rawRecord = asRecord(raw);
  const instanceId = typeof raw === 'string'
    ? raw
    : typeof rawRecord?.instanceId === 'string'
      ? rawRecord.instanceId
      : typeof rawRecord?.id === 'string'
        ? rawRecord.id
        : null;
  if (!instanceId) return null;
  const baseId = instanceId.split('~')[0];
  const parsed = parseQualityId(baseId);
  const variant = items[baseId];
  const base = items[parsed.baseId];
  const item = variant ?? base;
  const tool = variant?.tool ?? base?.tool;
  if (!item || !tool || tool.skill !== task.skill) return null;
  const skillLevel = profile.skills[task.skill] ?? 0;
  if (skillLevel < tool.level) return null;
  const gearRecord = asRecord(profile.gear);
  const instance = asRecord(gearRecord?.[instanceId]);
  // 游戏实例 ID 可能是 ~e6，也可能是 ~d97e6（耐久 97 + 强化 6）。
  const enhanceMatch = /~e(\d+)/.exec(instanceId) || /d\d+e(\d+)/.exec(instanceId);
  const enhance = number(rawRecord?.enhance) || number(instance?.enhance) || (enhanceMatch ? Number(enhanceMatch[1]) : 0);
  const rawQuality = typeof rawRecord?.quality === 'string' ? rawRecord.quality : undefined;
  const itemQuality = typeof item.quality === 'string' ? item.quality : undefined;
  // 品质变体的 tool 数值在游戏里随品质提高；目录里缺变体时按普通基底兜底。
  const quality = (rawQuality || (parsed.quality !== 'ordinary' ? parsed.quality : itemQuality) || 'ordinary') as Quality;
  const qualityMultiplier = 1 + qualityRank(quality) * 0.1;
  const baseItem = base ?? item;
  return {
    name: qualityItemName(baseItem.name, quality),
    // 游戏代码：tool.speedBonus（已含品质）+ 强化等级 × 0.01
    speed: tool.speedBonus * qualityMultiplier + enhance * 0.01,
  };
}

export function weightedCatch(task: GatherTask, skillLevel: number): {
  xp: number;
  durationMs: number;
  qualityWeights: Array<{ quality: string; weight: number; itemId: string }>;
} | null {
  if (!task.catches?.length) return null;
  const rows = task.catches
    .filter((row) => skillLevel >= row.level)
    .map((row) => ({
      ...row,
      // 游戏 Yo：低等级鱼在当前技能等级下的权重衰减
      share: row.weight * Math.min(1, 0.35 + 0.07 * (skillLevel - row.level)),
    }))
    .filter((row) => row.share > 0);
  if (!rows.length) return null;
  const total = rows.reduce((sum, row) => sum + row.share, 0);
  if (total <= 0) return null;
  const qualities = new Map<string, { weight: number; itemId: string }>();
  rows.forEach((row) => {
    const catchShare = row.share / total;
    const rolls = (row.randomOutputs ?? []).filter((roll) => roll.weight > 0 && roll.outputs);
    if (!rolls.length) {
      const parsed = parseQualityId(row.itemId);
      const current = qualities.get(parsed.quality) ?? { weight: 0, itemId: row.itemId };
      current.weight += catchShare;
      qualities.set(parsed.quality, current);
      return;
    }
    const rollTotal = rolls.reduce((sum, roll) => sum + roll.weight, 0);
    rolls.forEach((roll) => {
      const itemId = Object.keys(roll.outputs)[0];
      if (!itemId) return;
      const parsed = parseQualityId(itemId);
      const current = qualities.get(parsed.quality) ?? { weight: 0, itemId };
      current.weight += catchShare * (roll.weight / rollTotal);
      qualities.set(parsed.quality, current);
    });
  });
  return {
    xp: rows.reduce((sum, row) => sum + row.share * row.xp, 0) / total,
    durationMs: rows.reduce((sum, row) => sum + row.share * row.durationMs, 0) / total,
    qualityWeights: [...qualities.entries()]
      .map(([quality, value]) => ({ quality, ...value }))
      .sort((a, b) => b.weight - a.weight),
  };
}

export function qualityBonusPercent(profile: CharacterProfile): number {
  const now = Date.now();
  let bonus = Math.max(0, profile.insightLevel ?? 0) * 8;

  const incense = asRecord(profile.fortuneIncense);
  if (incense && activeAt(incense, now)) bonus += number(incense.qualityPercent) || 70;

  const celebration = asRecord(profile.celebrationBuff);
  if (celebration && activeAt(celebration, now)) bonus += number(celebration.qualityPercent);

  const worldRecord = asRecord(profile.world);
  const worldEffects = Array.isArray(profile.world)
    ? profile.world
    : Array.isArray(worldRecord?.effects)
      ? worldRecord.effects
      : Array.isArray(worldRecord?.buffs)
        ? worldRecord.buffs
        : [];
  for (const effect of worldEffects) {
    const row = asRecord(effect);
    if (row && activeAt(row, now)) bonus += number(row.qualityPercent);
  }

  const altar = asRecord(profile.worldAltar);
  if (altar) bonus += number(altar.qualityPercent) || number(altar.quality);

  return Math.max(0, bonus);
}

export function adjustQualityWeights(
  weights: Array<{ quality: string; weight: number; itemId?: string }>,
  bonusPercent: number,
): Array<{ quality: string; weight: number; itemId?: string }> {
  if (!weights.length) return weights;
  const factor = 1 + Math.max(0, bonusPercent) / 100;
  const adjusted = weights.map((row) => ({
    ...row,
    weight: row.quality === 'ordinary' ? row.weight : row.weight * factor,
  }));
  const total = adjusted.reduce((sum, row) => sum + row.weight, 0);
  if (total <= 0) return adjusted;
  return adjusted.map((row) => ({ ...row, weight: row.weight / total }));
}

export function getGatheringBonuses(
  profile: CharacterProfile,
  task: GatherTask,
  items: Record<string, Item>,
  panel?: GameBonuses,
): GatheringBonuses {
  const now = Date.now();
  const level = profile.skills[task.skill] ?? 0;
  const computedLevel = Math.max(0, level - task.level) * 0.005;
  const directTool = equippedTool(profile, task, items);
  const directXp = directXpBonus(profile, task, now);

  return {
    levelSpeed: computedLevel,
    toolSpeed: directTool?.speed ?? (panel ? panel.toolSpeed / 100 : 0),
    xpPercent: directXp ?? panel?.xpPercent ?? 0,
    qualityPercent: qualityBonusPercent(profile),
    levelSource: 'computed',
    toolSource: directTool ? 'equipment' : panel ? 'panel' : 'none',
    xpSource: directXp != null ? 'buffs' : panel ? 'panel' : 'none',
    toolName: directTool?.name,
  };
}
