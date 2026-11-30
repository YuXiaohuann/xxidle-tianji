import type { PriceBasis, PriceMode, PricePoint } from '../types';

export function isTradeUnreliable(price: PricePoint | null | undefined): boolean {
  if (!price) return true;
  if (price.source !== 'import') return false;
  return price.trade == null || price.tradeReliable === false;
}

/**
 * 当前价格是否使用了商人回收价（物品基础价）作为兜底。
 * - 没有价格记录
 * - 价格不是坊市导入
 * - 当前价格模式对应字段缺失
 */
export function usesMerchantFallback(
  price: PricePoint | null | undefined,
  basis: PriceMode | PriceBasis,
  missing: 'merchant' | 'none' = 'merchant',
): boolean {
  if (basis === 'merchant') return false;
  if (!price) return missing === 'merchant';
  if (price.source === 'merchant') return false;
  if (price.source !== 'import' && price.source !== 'manual') return missing === 'merchant';
  if (basis === 'trade') return price.trade == null;
  if (basis === 'buy') return price.buy == null;
  if (basis === 'sell') return price.sell == null;
  if (basis === 'none') return false;
  return price.custom == null;
}
