import type { CharacterProfile, SectBlessingSetting, SectBlessingType } from '../types';

/** 游戏 sect.blessings[].blessing 的 ID；不同版本可能是语义名或效果名。 */
const TYPE_BY_ID: Record<string, SectBlessingType> = {
  craft: 'qiaogong',
  craft_xp: 'qiaogong',
  qiaogong: 'qiaogong',
  quality: 'fengnian',
  harvest: 'fengnian',
  fengnian: 'fengnian',
  drops: 'zhanhuo',
  hunt: 'zhanhuo',
  zhanhuo: 'zhanhuo',
  gate_qi: 'juling',
  spirit: 'juling',
  qi: 'juling',
  juling: 'juling',
};

/** 祈福坛 1/2/3 级的面板值；1 级来自游戏面板，高等级按每级递增兜底。 */
const VALUES: Record<SectBlessingType, number[]> = {
  none: [0],
  fengnian: [10, 20, 30],
  qiaogong: [3, 6, 9],
  zhanhuo: [10, 20, 30],
  juling: [0.05, 0.1, 0.15],
};

/** 百艺堂等级对应的采集/制作/术法经验加成；1 级 +1%、2 级 +3%。 */
const ARTS_HALL_XP = [1, 3, 6, 10, 15];

function sectRecord(profile: CharacterProfile): Record<string, unknown> | null {
  const raw = profile.sect;
  if (!raw || typeof raw !== 'object') return null;
  const wrapper = raw as Record<string, unknown>;
  return wrapper.sect && typeof wrapper.sect === 'object'
    ? wrapper.sect as Record<string, unknown>
    : wrapper;
}

/** 宗门百艺堂的常驻经验加成。 */
export function sectArtsHallXpPercent(profile: CharacterProfile): number {
  const sect = sectRecord(profile);
  const levels = sect?.levels && typeof sect.levels === 'object' ? sect.levels as Record<string, unknown> : null;
  const level = Math.max(0, Math.floor(Number(levels?.arts_hall) || 0));
  if (!level) return 0;
  return ARTS_HALL_XP[Math.min(level - 1, ARTS_HALL_XP.length - 1)] ?? 0;
}

/**
 * 从游戏 sect_state 的 blessings 时间跨度里找当前生效祝福。
 * 兼容用户脚本的 `{ sect, rank, ... }` 包装和直接 sect 对象。
 */
export function detectSectBlessing(profile: CharacterProfile): (SectBlessingSetting & { at?: number }) | undefined {
  const raw = profile.sect;
  if (!raw || typeof raw !== 'object') return undefined;
  const wrapper = raw as Record<string, unknown>;
  const sect = wrapper.sect && typeof wrapper.sect === 'object'
    ? wrapper.sect as Record<string, unknown>
    : wrapper;
  const spans = Array.isArray(sect.blessings) ? sect.blessings as Array<Record<string, unknown>> : [];
  const now = Date.now();
  const active = spans
    .filter((row) => Number(row.startsAt) <= now && Number(row.expiresAt) > now)
    .sort((a, b) => Number(b.startsAt) - Number(a.startsAt))[0];
  if (!active) return undefined;
  const type = TYPE_BY_ID[String(active.blessing ?? '')];
  if (!type) return undefined;
  const tier = Math.max(1, Math.min(3, Number(active.tier) || 1));
  return {
    type,
    value: VALUES[type][tier - 1] ?? VALUES[type][0],
    at: now,
  };
}

/**
 * 优先用 sect_state 里的当前生效祝福；有状态但没有生效项时不回退到旧的
 * 面板快照，避免祝福过期后站点还继续加。没有 sect 状态时才用面板旧值。
 */
export function resolveSectBlessing(profile: CharacterProfile): (SectBlessingSetting & { at?: number }) | undefined {
  const raw = profile.sect;
  if (!raw || typeof raw !== 'object') return profile.sectBlessing;
  const detected = detectSectBlessing(profile);
  if (detected) return detected;
  const wrapper = raw as Record<string, unknown>;
  const sect = wrapper.sect && typeof wrapper.sect === 'object'
    ? wrapper.sect as Record<string, unknown>
    : wrapper;
  const spans = Array.isArray(sect.blessings) ? sect.blessings as Array<Record<string, unknown>> : [];
  const now = Date.now();
  const hasActive = spans.some((row) => Number(row.startsAt) <= now && Number(row.expiresAt) > now);
  // 有生效中的祝福但 ID 未识别时，用面板扫描到的精确值；没有生效项则视为已过期。
  return hasActive ? profile.sectBlessing : undefined;
}
