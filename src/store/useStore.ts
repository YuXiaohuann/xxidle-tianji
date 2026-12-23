import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type {
  CharacterProfile,
  GameBonuses,
  Item,
  PriceMode,
  PricePoint,
  PriceRules,
  PriceSnapshot,
  SectBlessingSetting,
  Settings,
  SnapshotPayload,
} from '../types';
import {
  ITEMS,
  ITEM_BY_ID,
  realmName,
} from '../data/seed';
import { buildItemMap } from '../lib/catalog';
import { effectiveMarketPrices } from '../lib/prices';
import {
  QUALITY_LABEL,
  guessCategory,
  humanizeItemId,
  parseQualityId,
  qualityItemName,
  type Quality,
} from '../lib/items';

interface ImportResult {
  profileName: string;
  marketCount: number;
  snapshotAdded: boolean;
}

function parseGameBonuses(input: unknown): GameBonuses | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Record<string, unknown>;
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1000, value)) : 0);
  if (!['levelSpeed', 'toolSpeed', 'xpPercent'].some((key) => typeof raw[key] === 'number')) return undefined;
  return {
    levelSpeed: number(raw.levelSpeed),
    toolSpeed: number(raw.toolSpeed),
    xpPercent: number(raw.xpPercent),
    capturedAt: typeof raw.capturedAt === 'number' ? raw.capturedAt : undefined,
  };
}

interface StoreState {
  profiles: CharacterProfile[];
  activeProfileId: string;
  prices: Record<string, PricePoint>;
  snapshots: PriceSnapshot[];
  favorites: string[];
  settings: Settings;
  customItems: Item[];
  lastImport: { at: number; name?: string; marketCount: number; character: boolean } | null;
  /** 最近一次导入的行情报价实际捕获时间；0 表示没有带时间的坊市快照。 */
  marketCapturedAt: number;

  setTheme: (theme: 'dark' | 'light') => void;
  setPriceMode: (mode: PriceMode) => void;
  setPriceRules: (rules: PriceRules) => void;
  setTaxRate: (rate: number) => void;
  setFee: (fee: number) => void;
  setSectBlessing: (blessing: SectBlessingSetting) => void;
  setPrice: (itemId: string, patch: Partial<Pick<PricePoint, 'buy' | 'sell' | 'custom' | 'buyQty' | 'sellQty'>>) => void;
  toggleFavorite: (itemId: string) => void;
  clearSnapshots: () => void;
  setActiveProfile: (id: string) => void;
  updateProfile: (id: string, patch: Partial<CharacterProfile>) => void;
  addProfile: (name?: string) => string;
  renameProfile: (id: string, name: string) => void;
  deleteProfile: (id: string) => void;
  importSnapshot: (payload: SnapshotPayload) => ImportResult;
  resetAll: () => void;
}

const safeStorage = {
  getItem: (name: string) => {
    try { return window.localStorage.getItem(name); } catch { return null; }
  },
  setItem: (name: string, value: string) => {
    try {
      window.localStorage.setItem(name, value);
    } catch (error) {
      window.dispatchEvent(new CustomEvent('tianji-storage-error', {
        detail: JSON.stringify({ message: error instanceof Error ? error.message : String(error) }),
      }));
    }
  },
  removeItem: (name: string) => {
    try { window.localStorage.removeItem(name); } catch { /* ignore */ }
  },
};

const initialSettings: Settings = {
  theme: 'dark',
  priceMode: 'sell',
  priceRules: { output: 'sell', input: 'buy', material: 'buy', missing: 'merchant' },
  taxRate: 0.03,
  fee: 0,
  sectBlessing: { type: 'none', value: 0 },
};

function nowId() {
  return `p_${Date.now().toString(36)}`;
}

function blankProfile(name: string): CharacterProfile {
  return {
    id: nowId(),
    name: name || '新修士',
    realmId: 'ningqi',
    realmName: realmName('ningqi', 1),
    stage: 1,
    cultivation: 0,
    skills: {},
    skillXp: {},
    stones: 0,
    inventory: {},
    carried: {},
    storage: {},
    gear: undefined,
    gearWear: undefined,
    vitals: { health: 100, mana: 50 },
    quests: [],
    source: 'manual',
    updatedAt: Date.now(),
  };
}

export const useStore = create<StoreState>()(
  persist(
    (set, get) => ({
      profiles: [],
      activeProfileId: '',
      prices: {},
      snapshots: [],
      favorites: [],
      settings: initialSettings,
      customItems: [],
      lastImport: null,
      marketCapturedAt: 0,

      setTheme: (theme) => set((s) => ({ settings: { ...s.settings, theme } })),
      setPriceMode: (priceMode) => set({ settings: { ...get().settings, priceMode } }),
      setPriceRules: (priceRules) => set((s) => ({ settings: { ...s.settings, priceRules } })),
      setTaxRate: (taxRate) => set((s) => ({ settings: { ...s.settings, taxRate: Math.max(0, Math.min(0.5, taxRate)) } })),
      setFee: (fee) => set((s) => ({ settings: { ...s.settings, fee: Math.max(0, fee) } })),
      setSectBlessing: (sectBlessing) => set((s) => ({ settings: { ...s.settings, sectBlessing } })),

      setPrice: (itemId, patch) =>
        set((s) => {
          const old = s.prices[itemId];
          const next: PricePoint = {
            itemId,
            buy: 'buy' in patch ? patch.buy : old?.buy,
            sell: 'sell' in patch ? patch.sell : old?.sell,
            trade: old?.trade,
            tradeTrades: old?.tradeTrades,
            tradeReliable: old?.tradeReliable,
            custom: 'custom' in patch ? patch.custom : old?.custom,
            buyQty: 'buyQty' in patch ? patch.buyQty : old?.buyQty,
            sellQty: 'sellQty' in patch ? patch.sellQty : old?.sellQty,
            quality: old?.quality,
            updatedAt: Date.now(),
            source: 'manual',
          };
          return { prices: { ...s.prices, [itemId]: next } };
        }),

      toggleFavorite: (itemId) =>
        set((s) => ({
          favorites: s.favorites.includes(itemId)
            ? s.favorites.filter((id) => id !== itemId)
            : [...s.favorites, itemId],
        })),

      clearSnapshots: () => set({ snapshots: [] }),

      setActiveProfile: (activeProfileId) => set({ activeProfileId }),
      updateProfile: (id, patch) =>
        set((s) => ({
          profiles: s.profiles.map((p) =>
            p.id === id
              ? {
                  ...p,
                  ...patch,
                  skills: patch.skills ? { ...p.skills, ...patch.skills } : p.skills,
                  skillXp: patch.skillXp ? { ...(p.skillXp ?? {}), ...patch.skillXp } : p.skillXp,
                  inventory: patch.inventory ? { ...p.inventory, ...patch.inventory } : p.inventory,
                  source: 'manual',
                  updatedAt: Date.now(),
                }
              : p,
          ),
        })),
      addProfile: (name) => {
        const p = blankProfile(name || `修士 ${get().profiles.length + 1}`);
        set((s) => ({ profiles: [...s.profiles, p], activeProfileId: p.id }));
        return p.id;
      },
      renameProfile: (id, name) =>
        set((s) => ({
          profiles: s.profiles.map((p) => (p.id === id ? { ...p, name: name.slice(0, 24) || p.name } : p)),
        })),
      deleteProfile: (id) =>
        set((s) => {
          if (s.profiles.length <= 1) return s;
          const profiles = s.profiles.filter((p) => p.id !== id);
          return {
            profiles,
            activeProfileId: s.activeProfileId === id ? profiles[0].id : s.activeProfileId,
          };
        }),

      importSnapshot: (payload) => {
        const s = get();
        let profiles = s.profiles.slice();
        let activeProfileId = s.activeProfileId;
        let profileName = '';

        if (payload.character) {
          const c = payload.character;
          const existing = c.gameId
            ? profiles.find((p) => p.gameId === c.gameId) ?? profiles.find((p) => !p.gameId && p.name === c.name)
            : profiles.find((p) => !p.gameId && p.name === c.name) ?? profiles.find((p) => p.name === c.name);
          const profile: CharacterProfile = {
            id: existing?.id ?? nowId(),
            gameId: c.gameId ?? existing?.gameId,
            name: c.name,
            realmId: c.realmId,
            realmName: c.realmName || realmName(c.realmId, c.stage),
            stage: c.stage,
            cultivation: c.cultivation,
            skills: { ...c.skills },
            skillXp: c.skillXp ? { ...c.skillXp } : existing?.skillXp,
            stones: c.stones,
            inventory: { ...c.inventory },
            carried: c.carried ? { ...c.carried } : existing?.carried,
            storage: c.storage ? { ...c.storage } : existing?.storage,
            gear: c.gear ?? existing?.gear,
            gearWear: c.gearWear ?? existing?.gearWear,
            equipment: c.equipment ?? existing?.equipment,
            meals: c.meals ?? existing?.meals,
            feast: c.feast ?? existing?.feast,
            tea: c.tea ?? existing?.tea,
            celebrationBuff: c.celebrationBuff ?? existing?.celebrationBuff,
            collection: c.collection ?? existing?.collection,
            membership: c.membership ?? existing?.membership,
            skillXpRemainders: c.skillXpRemainders ?? existing?.skillXpRemainders,
            activeTask: c.activeTask ?? existing?.activeTask,
            world: c.world ?? existing?.world,
            sect: c.sect ?? existing?.sect,
            sectBlessing: c.sectBlessing ?? existing?.sectBlessing,
            insightLevel: c.insightLevel ?? existing?.insightLevel,
            fortuneIncense: c.fortuneIncense ?? existing?.fortuneIncense,
            worldAltar: c.worldAltar ?? existing?.worldAltar,
            bestiary: c.bestiary ?? existing?.bestiary,
            bonuses: parseGameBonuses(payload.meta?.bonuses) ?? existing?.bonuses,
            vitals: c.vitals,
            quests: c.quests ?? existing?.quests ?? [],
            source: 'import',
            updatedAt: Date.now(),
          };
          if (existing) profiles = profiles.map((p) => (p.id === existing.id ? profile : p));
          else profiles = [...profiles, profile];
          activeProfileId = profile.id;
          profileName = profile.name;
        }

        let prices = { ...s.prices };
        let customItems = s.customItems.slice();
        let snapshots = s.snapshots.slice();
        let marketCount = 0;
        let snapshotAdded = false;
        let marketCapturedAt = s.marketCapturedAt || 0;
        const updatedPriceIds = new Set<string>();

        const importedMarket = payload.market;
        if (importedMarket && (importedMarket.items.length > 0 || importedMarket.full === true)) {
          // 旧版本把普通品质的 `_q_ordinary` 当成未知物品存过；导入时清理掉。
          customItems = customItems.filter((item) => !/_q_ordinary$/i.test(item.id));
          const catalog = [...ITEMS, ...customItems];
          const catalogMap = new Map(catalog.map((item) => [item.id, item]));
          const snapshotPrices: PriceSnapshot['prices'] = {};
          const at = importedMarket.capturedAt || importedMarket.at || Date.now();
          marketCapturedAt = at;

          const entries = importedMarket.items
            .map((market) => {
              const rawId = (market.id || market.name || '').trim();
              const rawName = (market.name || market.id || '').trim();
              if (!rawId && !rawName) return null;
              const parsed = parseQualityId(rawId || rawName);
              return { market, rawId: rawId || rawName, rawName: rawName || rawId, ...parsed };
            })
            .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

          const ensureCustom = (
            id: string,
            name: string,
            quality?: Quality,
            baseItemId?: string,
          ): Item => {
            const existing = catalogMap.get(id);
            if (existing) {
              if (quality && name) existing.name = name;
              return existing;
            }
            const item: Item = {
              id,
              name,
              category: guessCategory(baseItemId ?? id),
              level: 1,
              tier: 1,
              basePrice: 1,
              unit: '个',
              quality,
              baseItemId,
              note: quality ? `游戏行情导入 · ${QUALITY_LABEL[quality]}品质` : '游戏行情导入的未知物品',
            };
            customItems = [...customItems, item];
            catalog.push(item);
            catalogMap.set(id, item);
            return item;
          };

          const applyPrice = (item: Item, market: (typeof entries)[number]['market'], quality?: Quality) => {
            const old = prices[item.id];
            const buy = market.buy;
            const sell = market.sell;
            if (buy == null && sell == null && market.trade == null) return;
            updatedPriceIds.add(item.id);
            prices[item.id] = {
              itemId: item.id,
              ...(buy == null ? {} : { buy: Math.max(0, buy) }),
              ...(sell == null ? {} : { sell: Math.max(0, sell) }),
              trade: market.trade,
              tradeTrades: market.tradeTrades,
              tradeReliable: market.tradeReliable,
              custom: old?.custom,
              buyQty: market.buyQty ?? old?.buyQty,
              sellQty: market.sellQty ?? old?.sellQty,
              quality,
              updatedAt: at,
              source: 'import',
            };
            snapshotPrices[item.id] = {
              ...(buy == null ? {} : { buy: Math.max(0, buy) }),
              ...(sell == null ? {} : { sell: Math.max(0, sell) }),
              trade: market.trade,
              custom: old?.custom,
            };
            marketCount += 1;
          };

          // 只有「普通」品质会更新基础物品价格；稀有/史诗/传说保留为独立品质变体。
          // 这样常见材料不会被传说品质的价格污染，制作/采集估算仍然使用基础价。
          entries.forEach((entry) => {
            const baseItem = catalogMap.get(entry.baseId);
            const baseName = baseItem?.name ?? humanizeItemId(entry.baseId);
            if (entry.quality === 'ordinary') {
              const item = baseItem ?? ensureCustom(entry.baseId, baseName);
              applyPrice(item, entry.market);
            } else {
              const item = ensureCustom(
                entry.rawId,
                qualityItemName(baseName, entry.quality),
                entry.quality,
                entry.baseId,
              );
              if (baseItem) {
                item.category = baseItem.category;
                item.level = baseItem.level;
                item.tier = baseItem.tier;
                item.basePrice = baseItem.basePrice;
                item.unit = baseItem.unit;
              }
              applyPrice(item, entry.market, entry.quality);
            }
          });

          if (importedMarket.full === true) {
            // 完整行情没有出现的旧导入价已经过期；保留用户手动编辑过的价格。
            Object.keys(prices).forEach((id) => {
              if (updatedPriceIds.has(id)) return;
              const old = prices[id];
              if (!old || old.source !== 'import') return;
              if (old.custom != null) {
                prices[id] = { itemId: id, custom: old.custom, updatedAt: old.updatedAt, source: 'manual' };
              } else {
                delete prices[id];
              }
            });
          }

          if (marketCount > 0) {
            const previous = snapshots[snapshots.length - 1];
            const unchanged = previous && JSON.stringify(previous.prices) === JSON.stringify(snapshotPrices);
            if (!unchanged) {
              const snapshot: PriceSnapshot = {
                id: `snap_${at}_${snapshots.length}`,
                at,
                source: 'import',
                label: payload.character ? `导入 · ${payload.character.name}` : '坊市快照',
                prices: snapshotPrices,
              };
              snapshots = [...snapshots, snapshot].slice(-24);
              snapshotAdded = true;
            }
          }
        }

        const metaTax = payload.meta?.marketTaxPercent;
        const taxRate =
          typeof metaTax === 'number' && Number.isFinite(metaTax) && metaTax >= 0 && metaTax <= 50
            ? metaTax / 100
            : undefined;

        set({
          profiles,
          activeProfileId,
          prices,
          customItems,
          snapshots,
          marketCapturedAt,
          settings: taxRate == null ? s.settings : { ...s.settings, taxRate },
          lastImport: {
            at: Date.now(),
            name: profileName || payload.character?.name,
            marketCount,
            character: !!payload.character,
          },
        });

        return { profileName: profileName || '未更新角色', marketCount, snapshotAdded };
      },

      resetAll: () =>
        set({
          profiles: [],
          activeProfileId: '',
          prices: {},
          snapshots: [],
          favorites: [],
          settings: initialSettings,
          customItems: [],
          lastImport: null,
          marketCapturedAt: 0,
        }),
    }),
    {
      name: 'tianji-store-v1',
      version: 10,
      storage: createJSONStorage(() => safeStorage),
      migrate: (persisted, version) => {
        const state = persisted as {
          settings?: Partial<Settings>;
          prices?: Record<string, PricePoint>;
          snapshots?: PriceSnapshot[];
          customItems?: Item[];
          profiles?: CharacterProfile[];
          activeProfileId?: string;
          favorites?: string[];
          lastImport?: unknown;
          marketCapturedAt?: number;
        } | undefined;
        if (!state) return state as never;
        const next = { ...state } as Record<string, unknown>;
        if (state.settings) {
          const settings: Settings = { ...initialSettings, ...state.settings };
          if (version < 4 && settings.taxRate === 0.05) settings.taxRate = 0.03;
          if (!settings.priceRules) settings.priceRules = initialSettings.priceRules;
          else if (!settings.priceRules.material) settings.priceRules = { ...settings.priceRules, material: 'buy' };
          next.settings = settings;
        }
        if (version < 4) {
          const prices: Record<string, PricePoint> = {};
          Object.entries(state.prices ?? {}).forEach(([id, price]) => {
            if (price.source === 'import' || price.source === 'manual') {
              prices[id] = price;
            } else {
              const base = Math.max(1, ITEM_BY_ID[id]?.basePrice ?? price.sell ?? price.buy ?? 1);
              prices[id] = {
                itemId: id,
                buy: base,
                sell: base,
                updatedAt: Date.now(),
                source: 'merchant',
              };
            }
          });
          next.prices = prices;
          next.snapshots = (state.snapshots ?? []).filter((snapshot) => snapshot.source !== 'demo');
        }
        if (version < 5 && state.customItems) {
          next.customItems = state.customItems.map((item) => {
            const base = item.baseItemId ? ITEM_BY_ID[item.baseItemId] : undefined;
            return base ? { ...item, basePrice: base.basePrice, unit: base.unit } : item;
          });
        }
        if (version < 6 && next.prices) {
          const prices: Record<string, PricePoint> = {};
          Object.entries(next.prices as Record<string, PricePoint>).forEach(([id, price]) => {
            const { trade: _trade, ...rest } = price;
            prices[id] = rest;
          });
          next.prices = prices;
        }
        if (version < 7 && state.customItems) {
          next.customItems = state.customItems.map((item) => {
            if (!item.quality || item.quality === 'ordinary' || !item.baseItemId) return item;
            const baseName = ITEM_BY_ID[item.baseItemId]?.name
              ?? item.name.replace(/\s*·\s*(普通|罕见|稀有|史诗|传说)$/, '');
            return { ...item, name: qualityItemName(baseName, item.quality as Quality) };
          });
        }
        if (version < 8) {
          const profiles = (state.profiles ?? []).filter((profile) => profile.source !== 'demo');
          const activeProfileId = profiles.some((profile) => profile.id === state.activeProfileId)
            ? state.activeProfileId ?? ''
            : profiles[0]?.id ?? '';
          next.profiles = profiles;
          next.activeProfileId = activeProfileId;
          next.prices = Object.fromEntries(
            Object.entries(state.prices ?? {}).filter(([, price]) => price.source === 'import' || price.source === 'manual'),
          );
          next.snapshots = (state.snapshots ?? []).filter((snapshot) => snapshot.source !== 'demo');
          next.favorites = state.favorites ?? [];
          next.lastImport = profiles.length ? state.lastImport : null;
        }
        if (version < 10) {
          const existing = typeof state.marketCapturedAt === 'number' && Number.isFinite(state.marketCapturedAt)
            ? state.marketCapturedAt
            : 0;
          const migratedPrices = (next.prices as Record<string, PricePoint> | undefined) ?? state.prices ?? {};
          const fallback = Object.values(migratedPrices).reduce((latest, price) => (
            price.source === 'import' ? Math.max(latest, Number(price.updatedAt) || 0) : latest
          ), 0);
          next.marketCapturedAt = existing || fallback;
        }
        return next as never;
      },
      partialize: (s) => ({
        profiles: s.profiles,
        activeProfileId: s.activeProfileId,
        prices: s.prices,
        snapshots: s.snapshots,
        favorites: s.favorites,
        settings: s.settings,
        customItems: s.customItems,
        lastImport: s.lastImport,
        marketCapturedAt: s.marketCapturedAt,
      }),
    },
  ),
);

export function useCatalog(): Item[] {
  const custom = useStore((s) => s.customItems);
  return useMemo(() => (custom.length ? [...ITEMS, ...custom] : ITEMS), [custom]);
}

export function useCatalogMap(): Record<string, Item> {
  const catalog = useCatalog();
  return useMemo(() => buildItemMap(catalog), [catalog]);
}

/** 定期更新当前时间，让超过 1 小时的行情能在已经打开的页面上自动降级并提示。 */
export function useMarketNow(): number {
  const marketCapturedAt = useStore((s) => s.marketCapturedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!marketCapturedAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, [marketCapturedAt]);
  return now;
}

/** 所有页面计算统一使用的行情：过期快照的导入价被剔除，手动价格仍保留。 */
export function useMarketPrices(): Record<string, PricePoint> {
  const prices = useStore((s) => s.prices);
  const marketCapturedAt = useStore((s) => s.marketCapturedAt);
  const now = useMarketNow();
  return useMemo(
    () => effectiveMarketPrices(prices, marketCapturedAt, now),
    [prices, marketCapturedAt, now],
  );
}
