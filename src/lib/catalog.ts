import type { Item } from '../types';
import { RECIPES } from '../data/seed';
import { qualityItemName, type Quality } from './items';

/**
 * 基础目录 + 配方里出现的品质变体别名。
 * 品质变体可能没有进入 customItems（例如尚未导入该品质行情），
 * 但仍需要基础物品的商人价和分类兜底。
 */
export function buildItemMap(items: Item[]): Record<string, Item> {
  const map = Object.fromEntries(items.map((item) => [item.id, item])) as Record<string, Item>;
  RECIPES.forEach((recipe) => {
    [...recipe.inputs, ...recipe.outputs].forEach(({ itemId }) => {
      if (map[itemId]) return;
      const match = /_q_(uncommon|rare|epic|legendary)$/.exec(itemId);
      if (!match) return;
      const quality = match[1] as Quality;
      const base = map[itemId.slice(0, -match[0].length)];
      if (!base) return;
      map[itemId] = {
        ...base,
        id: itemId,
        name: qualityItemName(base.name, quality),
        quality,
      };
    });
  });
  return map;
}
