import type { Category } from '../types';
import { SKILL_MAX_LEVEL, xpForLevel } from './skills';

export interface UpgradeEstimate {
  currentLevel: number;
  targetLevel: number;
  currentXp: number;
  targetXp: number;
  remainingXp: number;
  xpPerRun: number;
  runs: number | null;
  secondsPerRun: number;
  totalSeconds: number | null;
}

export function normalizeSkillLevel(level: number | undefined): number {
  const value = Math.floor(Number(level) || 1);
  return Math.max(1, Math.min(SKILL_MAX_LEVEL, value));
}

export function currentSkillXp(level: number, xp: number | undefined): number {
  const floor = xpForLevel(level);
  return typeof xp === 'number' && Number.isFinite(xp) ? Math.max(xp, floor) : floor;
}

/**
 * 估算从当前百艺等级升到目标等级还需要执行当前作品多少次。
 * 经验优先使用存档里的累计经验；没有累计经验时按当前等级门槛兜底。
 */
export function estimateUpgrade(params: {
  level: number;
  skillXp?: number;
  targetLevel: number;
  xpPerRun: number;
  secondsPerRun: number;
}): UpgradeEstimate | null {
  const currentLevel = normalizeSkillLevel(params.level);
  const targetLevel = Math.floor(params.targetLevel);
  if (!Number.isFinite(targetLevel) || targetLevel <= currentLevel || targetLevel > SKILL_MAX_LEVEL) return null;
  const currentXp = currentSkillXp(currentLevel, params.skillXp);
  const targetXp = xpForLevel(targetLevel);
  const remainingXp = Math.max(0, targetXp - currentXp);
  const xpPerRun = Math.max(0, Number(params.xpPerRun) || 0);
  const runs = remainingXp <= 0 ? 0 : xpPerRun > 0 ? Math.ceil(remainingXp / xpPerRun) : null;
  const secondsPerRun = Math.max(0, Number(params.secondsPerRun) || 0);
  return {
    currentLevel,
    targetLevel,
    currentXp,
    targetXp,
    remainingXp,
    xpPerRun,
    runs,
    secondsPerRun,
    totalSeconds: runs == null ? null : runs * secondsPerRun,
  };
}

export interface UpgradeMaterial {
  itemId: string;
  name: string;
  category?: Category;
  /** 每次执行所需数量。 */
  qty: number;
  /** 当前材料取价口径下的单价。 */
  unit: number;
}

export interface MaterialPrepRow extends UpgradeMaterial {
  required: number;
  stock: number;
  buy: number;
  purchaseCost: number;
}

export interface MaterialPreparation {
  rows: MaterialPrepRow[];
  purchaseCost: number;
  requiredCost: number;
  shortageCount: number;
}

/**
 * 备料：消耗按配方实际输入 ID 精确匹配仓库库存（包括 _q_ 品质变体）。
 * 库存只减少需要购买的份数，不改变全部材料按当前价计入的成本口径。
 */
export function prepareMaterials(
  materials: UpgradeMaterial[],
  runs: number,
  storage: Record<string, number> | undefined,
): MaterialPreparation {
  const rows = materials.map((material) => {
    const unit = Math.max(0, Number(material.unit) || 0);
    const required = Math.max(0, (Number(material.qty) || 0) * runs);
    const stock = Math.max(0, Number(storage?.[material.itemId]) || 0);
    const buy = Math.max(0, required - stock);
    return {
      ...material,
      unit,
      required,
      stock,
      buy,
      purchaseCost: buy * unit,
    };
  });
  return {
    rows,
    purchaseCost: rows.reduce((sum, row) => sum + row.purchaseCost, 0),
    requiredCost: rows.reduce((sum, row) => sum + row.required * row.unit, 0),
    shortageCount: rows.filter((row) => row.buy > 0).length,
  };
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 秒';
  if (seconds < 60) {
    const text = seconds < 10 ? seconds.toFixed(1).replace(/\.0$/, '') : String(Math.ceil(seconds));
    return `${text} 秒`;
  }
  const totalMinutes = Math.round(seconds / 60);
  if (totalMinutes < 60) return `${Math.max(1, totalMinutes)} 分钟`;
  if (totalMinutes < 1440) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return minutes ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  }
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  return hours ? `${days} 天 ${hours} 小时` : `${days} 天`;
}
