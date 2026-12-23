import type {
  Category,
  GatherTask,
  Item,
  Realm,
  Recipe,
  SkillMeta,
} from '../types';
import { buildFarmTasks, buildRealItems, buildRealRecipes, buildRealTasks } from './real';
import { getActiveGameData } from './runtimeGameData';

export const CATEGORY_META: Record<Category, { name: string; color: string }> = {
  ore: { name: '矿石', color: '#7dd3fc' },
  wood: { name: '木材', color: '#a3e635' },
  herb: { name: '草药', color: '#34d399' },
  fish: { name: '鱼获', color: '#60a5fa' },
  food: { name: '食材', color: '#fbbf24' },
  pill: { name: '丹药', color: '#f472b6' },
  material: { name: '材料', color: '#c4b5fd' },
  equip: { name: '装备', color: '#d6b06b' },
  other: { name: '其他', color: '#94a3b8' },
};

export const SKILLS: SkillMeta[] = [
  { id: 'herbalism', name: '采药', short: '药', group: 'gather', color: '#34d399' },
  { id: 'fishing', name: '钓鱼', short: '钓', group: 'gather', color: '#60a5fa' },
  { id: 'farming', name: '种药', short: '种', group: 'gather', color: '#a3e635' },
  { id: 'mining', name: '采矿', short: '矿', group: 'gather', color: '#7dd3fc' },
  { id: 'woodcutting', name: '伐木', short: '木', group: 'gather', color: '#fbbf24' },
  { id: 'husbandry', name: '饲养', short: '养', group: 'gather', color: '#fb923c' },
  { id: 'alchemy', name: '炼丹', short: '丹', group: 'craft', color: '#f472b6' },
  { id: 'cooking', name: '烹饪', short: '膳', group: 'craft', color: '#f59e0b' },
  { id: 'smithing', name: '锻造', short: '锻', group: 'craft', color: '#94a3b8' },
  { id: 'crafting', name: '制作', short: '制', group: 'craft', color: '#c4b5fd' },
  { id: 'enhancing', name: '强化', short: '强', group: 'craft', color: '#d6b06b' },
  { id: 'talismans', name: '制符', short: '符', group: 'craft', color: '#f87171' },
  { id: 'metal', name: '金系术法', short: '金', group: 'combat', color: '#e5e7eb' },
  { id: 'wood', name: '木系术法', short: '木', group: 'combat', color: '#34d399' },
  { id: 'water', name: '水系术法', short: '水', group: 'combat', color: '#60a5fa' },
  { id: 'fire', name: '火系术法', short: '火', group: 'combat', color: '#f87171' },
  { id: 'earth', name: '土系术法', short: '土', group: 'combat', color: '#d6b06b' },
];

/** 游戏「百艺道图」的三道归类 + 制符。 */
export const DAO_GROUPS: Array<{ id: string; name: string; color: string; skills: string[] }> = [
  { id: 'dan', name: '丹道', color: '#f472b6', skills: ['herbalism', 'farming', 'alchemy'] },
  { id: 'qi', name: '器道', color: '#d6b06b', skills: ['mining', 'woodcutting', 'smithing', 'crafting', 'enhancing'] },
  { id: 'shan', name: '膳道', color: '#fbbf24', skills: ['fishing', 'husbandry', 'cooking'] },
  { id: 'fu', name: '符道', color: '#f87171', skills: ['talismans'] },
];

export const SKILL_BY_ID = Object.fromEntries(SKILLS.map((s) => [s.id, s]));

export const REALMS: Realm[] = [
  { id: 'ningqi', name: '炼气', stages: ['一层', '二层', '三层', '四层', '五层', '六层', '七层', '八层', '九层', '十层', '十一层', '十二层', '十三层'] },
  { id: 'zhuji', name: '筑基', stages: ['初期', '中期', '后期', '圆满'] },
  { id: 'jindan', name: '金丹', stages: ['初期', '中期', '后期', '圆满'] },
  { id: 'yuanying', name: '元婴', stages: ['初期', '中期', '后期', '圆满'] },
  { id: 'huashen', name: '化神', stages: ['初期', '中期', '后期', '圆满'] },
  { id: 'lianxu', name: '炼虚', stages: ['初期', '中期', '后期', '圆满'] },
  { id: 'heti', name: '合体', stages: ['初期', '中期', '后期', '圆满'] },
  { id: 'dacheng', name: '大乘', stages: ['初期', '中期', '后期', '圆满'] },
  { id: 'dujie', name: '渡劫', stages: ['初期', '中期', '后期', '圆满'] },
  { id: 'feisheng', name: '飞升', stages: ['初期', '中期', '后期', '圆满'] },
];

export function realmName(id?: string, stage = 1): string {
  const realm = REALMS.find((r) => r.id === id) || REALMS[0];
  const idx = Math.max(0, Math.min(realm.stages.length - 1, stage - 1));
  return `${realm.name} · ${realm.stages[idx]}`;
}


const rawGameData = getActiveGameData();
export const ITEMS: Item[] = buildRealItems(rawGameData);
export const RECIPES: Recipe[] = buildRealRecipes(rawGameData);
export const GATHER_TASKS: GatherTask[] = [...buildRealTasks(rawGameData), ...buildFarmTasks(rawGameData, ITEMS)];

export const ITEM_BY_ID: Record<string, Item> = Object.fromEntries(ITEMS.map((i) => [i.id, i]));

export const CATEGORY_ORDER: Category[] = ['ore', 'wood', 'herb', 'fish', 'food', 'pill', 'material', 'equip', 'other'];
