import { z } from 'zod';
import type { ImportedCharacter, ImportedMarket, ImportedMarketItem, Quest, SnapshotPayload } from '../types';
import { realmName } from '../data/seed';
import { isXpSkillRecord, levelsFromXp } from './skills';

const questSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  title: z.string().optional(),
  name: z.string().optional(),
  kind: z.enum(['daily', 'weekly']).optional(),
  progress: z.number().optional(),
  target: z.number().optional(),
  reward: z.string().optional(),
});

const WORK_LABELS: Record<string, string> = {
  gather_spirit_grass: '采集灵草',
  cook_grilled_crucian: '烤鲫鱼',
  mine_tin: '开采锡矿',
  simmer_bronze_salve: '熬制青铜膏',
  sew_qiankun_pouch_1: '缝制乾坤袋',
};

function prettifyQuestTitle(title: string): string {
  const match = title.match(/^(.*?)\s*[·\-]\s*([a-z0-9_]+)$/i);
  if (!match) return title;
  const work = match[2].toLowerCase();
  const label = WORK_LABELS[work];
  if (!label) return title;
  const prefix = work.startsWith('gather')
    ? '采集'
    : work.startsWith('mine')
      ? '采矿'
      : work.startsWith('cook')
        ? '烹饪'
        : work.startsWith('simmer')
          ? '炼丹'
          : work.startsWith('sew')
            ? '制作'
            : '任务';
  return `${prefix}任务 · ${label}`;
}

const characterSchema = z.object({
  gameId: z.string().optional(),
  name: z.string().optional(),
  realmId: z.string().optional(),
  realmName: z.string().optional(),
  stage: z.number().optional(),
  cultivation: z.number().optional(),
  skills: z.record(z.number()).optional(),
  skillXp: z.record(z.number()).optional(),
  skillMode: z.enum(['levels', 'xp']).optional(),
  stones: z.number().optional(),
  inventory: z.record(z.number()).optional(),
  carried: z.record(z.number()).optional(),
  storage: z.record(z.number()).optional(),
  gear: z.unknown().optional(),
  gearWear: z.unknown().optional(),
  equipment: z.record(z.unknown()).nullish(),
  meals: z.array(z.unknown()).nullish(),
  feast: z.unknown().optional(),
  tea: z.unknown().optional(),
  celebrationBuff: z.unknown().optional(),
  collection: z.unknown().optional(),
  membership: z.unknown().optional(),
  skillXpRemainders: z.record(z.number()).nullish(),
  activeTask: z.unknown().optional(),
  world: z.unknown().optional(),
  sect: z.unknown().optional(),
  sectBlessing: z.object({
    type: z.enum(['none', 'fengnian', 'qiaogong', 'zhanhuo', 'juling']),
    value: z.number(),
    at: z.number().optional(),
  }).optional(),
  insightLevel: z.number().nullish(),
  fortuneIncense: z.unknown().optional(),
  worldAltar: z.unknown().optional(),
  bestiary: z.unknown().optional(),
  vitals: z.object({ health: z.number().optional(), mana: z.number().optional() }).optional(),
  quests: z.array(questSchema).optional(),
  source: z.string().optional(),
});

const marketItemSchema = z.object({
  id: z.string().optional(),
  itemId: z.string().optional(),
  name: z.string().optional(),
  itemName: z.string().optional(),
  buy: z.number().optional(),
  sell: z.number().optional(),
  trade: z.number().optional(),
  tradeTrades: z.number().optional(),
  tradeReliable: z.boolean().optional(),
  price: z.number().optional(),
  buyQty: z.number().optional(),
  sellQty: z.number().optional(),
  qty: z.number().optional(),
});

const marketSchema = z.object({
  at: z.union([z.number(), z.string()]).optional(),
  capturedAt: z.number().optional(),
  items: z.array(marketItemSchema).optional(),
  full: z.boolean().optional(),
});

const payloadSchema = z.object({
  kind: z.string().optional(),
  version: z.number().optional(),
  exportedAt: z.union([z.number(), z.string()]).optional(),
  character: characterSchema.optional(),
  market: marketSchema.optional(),
  meta: z.record(z.unknown()).optional(),
});

export function parseSnapshot(input: string | unknown): SnapshotPayload {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      throw new Error('JSON 解析失败，请检查是否完整复制了导入数据。');
    }
  }
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`导入数据格式不正确：${parsed.error.issues[0]?.message ?? '缺少字段'}`);
  }
  const data = parsed.data;
  const character = data.character ? normalizeCharacter(data.character) : undefined;
  const market = data.market ? normalizeMarket(data.market) : undefined;
  if (!character && !market) throw new Error('没有找到角色或行情数据。');
  const exportedAt =
    typeof data.exportedAt === 'number'
      ? data.exportedAt
      : typeof data.exportedAt === 'string'
        ? Date.parse(data.exportedAt) || Date.now()
        : Date.now();
  return {
    kind: 'xxidle-tianji',
    version: data.version ?? 1,
    exportedAt,
    character,
    market,
    meta: data.meta,
  };
}

function normalizeCounts(input: Record<string, number> | undefined): Record<string, number> | undefined {
  if (!input) return undefined;
  const out: Record<string, number> = {};
  Object.entries(input).forEach(([key, value]) => {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = Math.max(0, value);
  });
  return out;
}

function normalizeCharacter(raw: z.infer<typeof characterSchema>): ImportedCharacter {
  const rawSkills: Record<string, number> = {};
  Object.entries(raw.skills ?? {}).forEach(([key, value]) => {
    if (typeof value === 'number' && Number.isFinite(value)) rawSkills[key] = Math.max(0, value);
  });
  const xpMode =
    raw.skillMode === 'xp' ||
    raw.skillXp !== undefined ||
    isXpSkillRecord(rawSkills);
  let skills: Record<string, number>;
  let skillXp: Record<string, number> | undefined;
  if (raw.skillXp !== undefined) {
    // 用户脚本同时给出等级与原始经验：等级优先；只给经验时再换算。
    skills = Object.keys(rawSkills).length ? rawSkills : levelsFromXp(raw.skillXp);
    skillXp = raw.skillXp;
  } else if (xpMode) {
    skills = levelsFromXp(rawSkills);
    skillXp = rawSkills;
  } else {
    skills = rawSkills;
  }

  const inventory: Record<string, number> = {};
  Object.entries(raw.inventory ?? {}).forEach(([key, value]) => {
    if (typeof value === 'number' && Number.isFinite(value)) inventory[key] = Math.max(0, value);
  });
  const stage = Math.max(0, Math.round(raw.stage ?? 1));
  const realmId = raw.realmId ?? 'ningqi';
  return {
    gameId: raw.gameId,
    name: (raw.name || '无名修士').slice(0, 24),
    realmId,
    realmName: raw.realmName || realmName(realmId, stage),
    stage,
    cultivation: Math.max(0, raw.cultivation ?? 0),
    skills,
    skillXp,
    skillMode: xpMode ? 'xp' : 'levels',
    stones: Math.max(0, raw.stones ?? 0),
    inventory,
    carried: normalizeCounts(raw.carried),
    storage: normalizeCounts(raw.storage),
    gear: raw.gear,
    gearWear: raw.gearWear,
    equipment: raw.equipment ?? undefined,
    meals: raw.meals ?? undefined,
    feast: raw.feast ?? undefined,
    tea: raw.tea ?? undefined,
    celebrationBuff: raw.celebrationBuff ?? undefined,
    collection: raw.collection ?? undefined,
    membership: raw.membership ?? undefined,
    skillXpRemainders: raw.skillXpRemainders ?? undefined,
    activeTask: raw.activeTask ?? undefined,
    world: raw.world ?? undefined,
    sect: raw.sect ?? undefined,
    sectBlessing: raw.sectBlessing ?? undefined,
    insightLevel: raw.insightLevel ?? undefined,
    fortuneIncense: raw.fortuneIncense ?? undefined,
    worldAltar: raw.worldAltar ?? undefined,
    bestiary: raw.bestiary ?? undefined,
    vitals: {
      health: Math.max(0, raw.vitals?.health ?? 0),
      mana: Math.max(0, raw.vitals?.mana ?? 0),
    },
    quests: (raw.quests ?? []).map((q, index): Quest => {
      const target = Math.max(1, Math.round(q.target ?? 1));
      return {
        id: String(q.id ?? `import-${index}`),
        title: prettifyQuestTitle(q.title || q.name || '未命名任务'),
        kind: q.kind ?? 'daily',
        progress: Math.max(0, Math.min(target, q.progress ?? 0)),
        target,
        reward: q.reward ?? '',
      };
    }),
    source: raw.source,
  };
}

function normalizeMarket(raw: z.infer<typeof marketSchema>): ImportedMarket {
  const at = typeof raw.at === 'number' ? raw.at : typeof raw.at === 'string' ? Date.parse(raw.at) || Date.now() : Date.now();
  const seen = new Set<string>();
  const items: ImportedMarketItem[] = [];
  (raw.items ?? []).forEach((item) => {
    const name = (item.name || item.itemName || '').trim();
    const id = item.id || item.itemId;
    if (!name && !id) return;
    const buy = typeof item.buy === 'number' ? item.buy : undefined;
    const sell = typeof item.sell === 'number' ? item.sell : undefined;
    const trade = typeof item.trade === 'number' ? item.trade : undefined;
    const tradeTrades = typeof item.tradeTrades === 'number' ? item.tradeTrades : undefined;
    const tradeReliable = typeof item.tradeReliable === 'boolean' ? item.tradeReliable : undefined;
    const single = typeof item.price === 'number' ? item.price : undefined;
    if (buy == null && sell == null && trade == null && single == null) return;
    const key = id || name;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({
      id,
      name: name || id!,
      buy: buy ?? single,
      sell: sell ?? single,
      trade,
      tradeTrades,
      tradeReliable,
      buyQty: item.buyQty ?? item.qty,
      sellQty: item.sellQty ?? item.qty,
    });
  });
  const capturedAt = typeof raw.capturedAt === 'number' && Number.isFinite(raw.capturedAt) && raw.capturedAt > 0
    ? raw.capturedAt
    : at;
  return { at, items, full: raw.full === true, capturedAt };
}
