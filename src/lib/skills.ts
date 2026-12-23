/**
 * xxidle 百艺/五行经验表。
 *
 * 游戏内 `save.skills[skill]` 存的是累计经验，不是等级。
 * 1→2 级需要 100 经验；99 级前每级需求约 ×1.12。
 * 99 级后每级需求从「99 级累计经验的 1/10」开始，每级 ×1.145，直到 241 级。
 *
 * 这里的表与客户端 stage-life 中的经验表一致。
 */
const XP_TABLE: number[] = (() => {
  const table = Array.from({ length: 99 }, (_, index) =>
    Math.round((100 * (1.12 ** index - 1)) / 0.12),
  );
  let current = table[98];
  let step = current * 0.1;
  for (let level = 100; level <= 241; level += 1) {
    current += step;
    table.push(Math.round(current));
    step *= 1.145;
  }
  return table;
})();

export const SKILL_MAX_LEVEL = XP_TABLE.length;

/** 累计经验 → 等级（1..241）。 */
export function skillLevelFromXp(xp: number): number {
  const value = Math.max(0, Number(xp) || 0);
  let low = 0;
  let high = XP_TABLE.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (value >= XP_TABLE[mid]) low = mid;
    else high = mid;
  }
  return low + 1;
}

/** 等级 → 该等级的累计经验门槛。 */
export function xpForLevel(level: number): number {
  const index = Math.max(0, Math.min(XP_TABLE.length - 1, Math.round(level) - 1));
  return XP_TABLE[index];
}

/**
 * 兼容手动导入：没有 skillXp 时，如果任一技能值超过 241，
 * 就认为整组值是累计经验（游戏存档格式）；否则按等级处理。
 */
export function isXpSkillRecord(skills: Record<string, number> | undefined): boolean {
  if (!skills) return false;
  return Object.values(skills).some((value) => Number(value) > SKILL_MAX_LEVEL);
}

export function levelsFromXp(skills: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  Object.entries(skills).forEach(([key, value]) => {
    out[key] = skillLevelFromXp(value);
  });
  return out;
}
