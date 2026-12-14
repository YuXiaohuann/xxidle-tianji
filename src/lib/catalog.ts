import type { Item } from '../types';
import { RECIPES } from '../data/seed';
import { qualityItemName, qualityRank, type Quality } from './items';

/** 游戏商人收购价按品质每档 +10%（与用户脚本、配装页的口径一致）。 */
function merchantBasePrice(base: Item, quality: Quality): number {
  return Math.max(1, Math.round(base.basePrice * (1 + qualityRank(quality) * 0.1)));
}

/**
 * 基础目录 + 配方里出现的品质变体别名。
 * 品质变体可能没有进入 customItems（例如尚未导入该品质行情），
 * 但仍需要基础物品的商人价和分类兜底。
 */
export function buildItemMap(items: Item[]): Record<string, Item> {
  const map = Object.fromEntries(items.map((item) => [item.id, item])) as Record<string, Item>;
  RECIPES.forEach((recipe) => {
    [...recipe.inputs, ...recipe.outputs].forEach(({ itemId }) => {
      const match = /_q_(uncommon|rare|epic|legendary)$/.exec(itemId);
      if (!match) return;
      const quality = match[1] as Quality;
      const base = map[itemId.slice(0, -match[0].length)];
      if (!base) return;
      const existing = map[itemId];
      if (existing) {
        // 行情导入的 customItems 只有价格/品质，没有 tool/gear 等游戏数据；用基底补齐。
        map[itemId] = {
          ...base,
          ...existing,
          id: itemId,
          name: existing.name || qualityItemName(base.name, quality),
          quality: existing.quality || quality,
          basePrice: merchantBasePrice(base, quality),
          tool: existing.tool ?? base.tool,
        };
        return;
      }
      map[itemId] = {
        ...base,
        id: itemId,
        name: qualityItemName(base.name, quality),
        quality,
        basePrice: merchantBasePrice(base, quality),
      };
    });
  });
  return map;
}
