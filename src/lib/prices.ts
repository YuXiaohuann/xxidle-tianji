import type { PriceBasis, PriceMode, PricePoint } from '../types';

/** 坊市快照超过这个时间就不再当成当前行情使用。 */
export const MARKET_SNAPSHOT_TTL_MS = 60 * 60 * 1000;

export function marketSnapshotAgeMs(capturedAt: number | null | undefined, now = Date.now()): number | null {
  const at = Number(capturedAt) || 0;
  if (!(at > 0)) return null;
  return Math.max(0, now - at);
}

export function isMarketSnapshotStale(capturedAt: number | null | undefined, now = Date.now()): boolean {
  const age = marketSnapshotAgeMs(capturedAt, now);
  return age != null && age > MARKET_SNAPSHOT_TTL_MS;
}

/**
 * 过期快照里的导入行情不再参与计算；手动维护的价格和自定义价保留。
 * 页面计算统一通过 useMarketPrices() 取这里的结果。
 */
export function effectiveMarketPrices(
  prices: Record<string, PricePoint>,
  capturedAt: number | null | undefined,
  now = Date.now(),
): Record<string, PricePoint> {
  if (!isMarketSnapshotStale(capturedAt, now)) return prices;
  const next: Record<string, PricePoint> = {};
  Object.entries(prices).forEach(([id, price]) => {
    if (price.source === 'import') {
      if (price.custom != null) {
        next[id] = { itemId: id, custom: price.custom, updatedAt: price.updatedAt, source: 'manual' };
      }
      return;
    }
    next[id] = price;
  });
  return next;
}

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
