export type Category =
  | 'ore'
  | 'wood'
  | 'herb'
  | 'fish'
  | 'food'
  | 'pill'
  | 'material'
  | 'equip'
  | 'other';

export type SkillGroup = 'gather' | 'craft' | 'combat';

export interface Item {
  id: string;
  name: string;
  category: Category;
  level: number;
  tier: number;
  basePrice: number;
  unit: string;
  note?: string;
  /** 品质变体（rarity），如 rare / epic。 */
  quality?: string;
  /** 品质变体对应的基础物品 ID。 */
  baseItemId?: string;
  /** 百艺工具：对应技能、使用等级与基础提速。 */
  tool?: { skill: string; level: number; speedBonus: number };
}

export interface SkillMeta {
  id: string;
  name: string;
  short: string;
  group: SkillGroup;
  color: string;
}

export interface Realm {
  id: string;
  name: string;
  stages: string[];
}

export interface Quest {
  id: string;
  title: string;
  kind: 'daily' | 'weekly';
  progress: number;
  target: number;
  reward: string;
}

export interface GameBonuses {
  levelSpeed: number;
  toolSpeed: number;
  xpPercent: number;
  capturedAt?: number;
}

export interface CharacterProfile {
  id: string;
  /** 游戏侧稳定角色标识；旧数据可能没有。 */
  gameId?: string;
  name: string;
  realmId: string;
  realmName: string;
  stage: number;
  cultivation: number;
  skills: Record<string, number>;
  /** 游戏存档里的原始累计经验；手动配置时可为空。 */
  skillXp?: Record<string, number>;
  stones: number;
  inventory: Record<string, number>;
  carried?: Record<string, number>;
  storage?: Record<string, number>;
  gear?: unknown;
  gearWear?: unknown;
  equipment?: Record<string, unknown>;
  meals?: unknown[];
  feast?: unknown;
  tea?: unknown;
  celebrationBuff?: unknown;
  collection?: unknown;
  membership?: unknown;
  skillXpRemainders?: Record<string, number>;
  activeTask?: unknown;
  world?: unknown;
  /** 游戏宗门状态（sect_state），含 blessings 时间跨度。 */
  sect?: unknown;
  /** 用户脚本从祈福面板自动读取的当前生效祝福。 */
  sectBlessing?: SectBlessingSetting & { at?: number };
  insightLevel?: number;
  fortuneIncense?: unknown;
  worldAltar?: unknown;
  bestiary?: unknown;
  /** 从游戏百艺道图面板抓到的当前加成。 */
  bonuses?: GameBonuses;
  vitals: { health: number; mana: number };
  quests: Quest[];
  source: 'demo' | 'import' | 'manual';
  updatedAt: number;
}

export type PriceMode = 'buy' | 'sell' | 'custom';
export type PriceBasis = 'trade' | 'sell' | 'buy' | 'merchant' | 'none' | 'custom';
export type MaterialPriceBasis = 'trade' | 'sell' | 'buy' | 'merchant' | 'none';
export type MissingPriceBasis = 'merchant' | 'none';

export interface PriceRules {
  /** 产物估值使用的价格口径。 */
  output: PriceBasis;
  /** 消耗品/材料成本使用的价格口径。 */
  input: PriceBasis;
  /** 制作配方中矿石/木材/草药/鱼获等材料的取价口径。 */
  material: MaterialPriceBasis;
  /** 所选口径缺价时的回退。 */
  missing: MissingPriceBasis;
}

export interface PricePoint {
  itemId: string;
  buy?: number;
  sell?: number;
  /** 最近 7 日成交中位数。 */
  trade?: number;
  tradeTrades?: number;
  tradeReliable?: boolean;
  custom?: number;
  buyQty?: number;
  sellQty?: number;
  /** 若价格来自带品质的变体，记录品质。 */
  quality?: string;
  updatedAt: number;
  source: 'merchant' | 'demo' | 'import' | 'manual';
}

export interface PriceSnapshot {
  id: string;
  at: number;
  source: 'merchant' | 'demo' | 'import' | 'manual';
  label: string;
  prices: Record<string, { buy?: number; sell?: number; trade?: number; custom?: number }>;
}

export type SectBlessingType = 'none' | 'fengnian' | 'qiaogong' | 'zhanhuo' | 'juling';

export interface SectBlessingSetting {
  type: SectBlessingType;
  value: number;
}

export interface Settings {
  theme: 'dark' | 'light';
  priceMode: PriceMode;
  priceRules: PriceRules;
  taxRate: number;
  fee: number;
  sectBlessing: SectBlessingSetting;
}

export interface Ingredient {
  itemId: string;
  qty: number;
}

export interface Recipe {
  id: string;
  name: string;
  skill: string;
  level: number;
  time: number;
  xp: number;
  /** 配方对应的产出品质；普通配方为 ordinary。 */
  quality?: string;
  /** 制作时额外消耗的灵石（如缝制乾坤袋的工钱）。 */
  stones?: number;
  inputs: Ingredient[];
  outputs: Ingredient[];
  note?: string;
}

export type TaskKind = 'gather' | 'fish' | 'farm' | 'husbandry';

export interface GatherTask {
  id: string;
  name: string;
  skill: string;
  kind: TaskKind;
  level: number;
  time: number;
  xp: number;
  location: string;
  outputs: Array<{
    itemId: string;
    min: number;
    max: number;
    qualityWeights?: Array<{ quality: string; weight: number; itemId: string }>;
  }>;
  /** 钓鱼等工作按鱼种/等级加权的单次经验与耗时。 */
  catches?: Array<{
    itemId: string;
    level: number;
    weight: number;
    durationMs: number;
    xp: number;
    randomOutputs?: Array<{ weight: number; outputs: Record<string, number> }>;
  }>;
  note?: string;
}

export interface MonsterDrop {
  itemId: string;
  chance: number;
  min: number;
  max: number;
}

export interface Monster {
  id: string;
  name: string;
  level: number;
  hp: number;
  attack: number;
  defense: number;
  evasion: number;
  element: 'metal' | 'wood' | 'water' | 'fire' | 'earth' | 'none';
  xp: number;
  stones: number;
  drops: MonsterDrop[];
  note?: string;
}

export interface CombatParams {
  attack: number;
  defense: number;
  accuracy: number;
  evasion: number;
  critRate: number;
  critDamage: number;
  skillMultiplier: number;
  attackInterval: number;
  potionCostPerHour: number;
}

export interface ImportedCharacter {
  gameId?: string;
  name: string;
  realmId: string;
  realmName: string;
  stage: number;
  cultivation: number;
  skills: Record<string, number>;
  skillXp?: Record<string, number>;
  /** 用户脚本显式标记：原始 skills 字段是累计经验。 */
  skillMode?: 'levels' | 'xp';
  stones: number;
  inventory: Record<string, number>;
  carried?: Record<string, number>;
  storage?: Record<string, number>;
  gear?: unknown;
  gearWear?: unknown;
  equipment?: Record<string, unknown>;
  meals?: unknown[];
  feast?: unknown;
  tea?: unknown;
  celebrationBuff?: unknown;
  collection?: unknown;
  membership?: unknown;
  skillXpRemainders?: Record<string, number>;
  activeTask?: unknown;
  world?: unknown;
  sect?: unknown;
  sectBlessing?: SectBlessingSetting & { at?: number };
  insightLevel?: number;
  fortuneIncense?: unknown;
  worldAltar?: unknown;
  bestiary?: unknown;
  vitals: { health: number; mana: number };
  quests?: Quest[];
  source?: string;
}

export interface ImportedMarketItem {
  id?: string;
  name: string;
  buy?: number;
  sell?: number;
  trade?: number;
  tradeTrades?: number;
  tradeReliable?: boolean;
  buyQty?: number;
  sellQty?: number;
}

export interface ImportedMarket {
  at: number;
  items: ImportedMarketItem[];
  /** 游戏下发了完整 market_summary；只有完整行情才允许清理本次未出现的旧导入价。 */
  full?: boolean;
}

export interface SnapshotPayload {
  kind: 'xxidle-tianji';
  version: number;
  exportedAt: number;
  character?: ImportedCharacter;
  market?: ImportedMarket;
  meta?: Record<string, unknown>;
}
