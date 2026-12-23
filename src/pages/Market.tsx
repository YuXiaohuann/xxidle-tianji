import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  Search,
  Star,
  StarOff,
  TrendingUp,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useStore, useCatalog, useMarketPrices } from '../store/useStore';
import { recipeEconomics, taskEconomics } from '../lib/calc';
import { dateTime, fmt, pct, timeAgo } from '../lib/format';
import { Card, ItemGlyph, MerchantPriceLegend, PageHeader, PRICE_BASIS_OPTIONS, SortHeader, Stat, Tag } from '../components/ui';
import { CATEGORY_META, CATEGORY_ORDER, GATHER_TASKS, RECIPES, SKILL_BY_ID } from '../data/seed';
import { QUALITY_COLOR, QUALITY_LABEL, type Quality } from '../lib/items';
import { isTradeUnreliable, usesMerchantFallback } from '../lib/prices';
import { buildItemMap } from '../lib/catalog';
import { useSort } from '../lib/useSort';
import type { Category, Item } from '../types';

type MarketSort = 'name' | 'category' | 'level' | 'buy' | 'sell' | 'route' | 'profit';

type Row = {
  item: Item;
  buy?: number;
  sell?: number;
  spread: number;
  action?: {
    kind: '制作' | '采集';
    name: string;
    skill: string;
    level: number;
    profitPerHour: number;
    margin: number;
    xpPerHour: number;
    locked: boolean;
    quality?: Quality;
  };
  profitPerHour: number;
  margin: number;
  updatedAt: number;
  source: string;
  quality?: string;
};

export function Market() {
  const profile = useStore((s) => s.profiles.find((p) => p.id === s.activeProfileId) ?? s.profiles[0]);
  const prices = useMarketPrices();
  const snapshots = useStore((s) => s.snapshots);
  const settings = useStore((s) => s.settings);
  const favorites = useStore((s) => s.favorites);
  const toggleFavorite = useStore((s) => s.toggleFavorite);
  const setTaxRate = useStore((s) => s.setTaxRate);
  const setPrice = useStore((s) => s.setPrice);
  const items = useCatalog();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [executableOnly, setExecutableOnly] = useState(true);
  const [positiveOnly, setPositiveOnly] = useState(false);
  const { sortKey, sortDir, direction, toggleSort } = useSort<MarketSort>('profit', 'desc', ['name', 'category', 'route']);
  const [selectedId, setSelectedId] = useState<string>('');

  const itemMap = useMemo(() => buildItemMap(items), [items]);
  const recipesByOutput = useMemo(() => {
    const map: Record<string, typeof RECIPES> = {};
    RECIPES.forEach((recipe) => {
      recipe.outputs.forEach((output) => {
        (map[output.itemId] ??= []).push(recipe);
      });
    });
    return map;
  }, []);
  const tasksByOutput = useMemo(() => {
    const map: Record<string, typeof GATHER_TASKS> = {};
    GATHER_TASKS.forEach((task) => {
      task.outputs.forEach((output) => {
        (map[output.itemId] ??= []).push(task);
      });
    });
    return map;
  }, []);

  const rows = useMemo<Row[]>(() => {
    return items.map((item) => {
      const price = prices[item.id];
      const buy = price?.buy;
      const sell = price?.sell;
      const recipeCandidates = (recipesByOutput[item.id] ?? [])
        .map((recipe) => ({
          recipe,
          econ: recipeEconomics(recipe, prices, settings.priceMode, settings.taxRate, settings.fee, itemMap, 1, settings.priceRules),
        }))
        .filter((candidate) => !candidate.econ.costOnly)
        .sort((a, b) => b.econ.profitPerHour - a.econ.profitPerHour);
      const bestRecipe = recipeCandidates.find((candidate) => (profile.skills[candidate.recipe.skill] ?? 0) >= candidate.recipe.level)
        ?? recipeCandidates[0]
        ?? null;

      const taskCandidates = (tasksByOutput[item.id] ?? [])
        .map((task) => ({
          task,
          econ: taskEconomics(task, prices, settings.priceMode, settings.taxRate, itemMap, 0, 0, 0, 0, settings.priceRules),
        }))
        .sort((a, b) => b.econ.profitPerHour - a.econ.profitPerHour);
      const bestTask = taskCandidates.find((candidate) => (profile.skills[candidate.task.skill] ?? 0) >= candidate.task.level)
        ?? taskCandidates[0]
        ?? null;
      const recipeAction = bestRecipe
        ? {
            kind: '制作' as const,
            name: bestRecipe.recipe.name,
            quality: (bestRecipe.recipe.quality ?? 'ordinary') as Quality,
            skill: bestRecipe.recipe.skill,
            level: bestRecipe.recipe.level,
            profitPerHour: bestRecipe.econ.profitPerHour,
            margin: bestRecipe.econ.margin,
            xpPerHour: bestRecipe.econ.xpPerHour,
            locked: (profile.skills[bestRecipe.recipe.skill] ?? 0) < bestRecipe.recipe.level,
          }
        : null;
      const taskAction = bestTask
        ? {
            kind: '采集' as const,
            name: bestTask.task.name,
            skill: bestTask.task.skill,
            level: bestTask.task.level,
            profitPerHour: bestTask.econ.profitPerHour,
            margin: bestTask.econ.outputValue > 0 ? bestTask.econ.profit / bestTask.econ.outputValue : 0,
            xpPerHour: bestTask.econ.xpPerHour,
            locked: (profile.skills[bestTask.task.skill] ?? 0) < bestTask.task.level,
          }
        : null;
      const action =
        recipeAction && taskAction
          ? recipeAction.profitPerHour >= taskAction.profitPerHour
            ? recipeAction
            : taskAction
          : recipeAction ?? taskAction ?? undefined;
      return {
        item,
        buy,
        sell,
        spread: sell != null && buy != null ? sell - buy : 0,
        action,
        profitPerHour: action?.profitPerHour ?? 0,
        margin: action?.margin ?? (buy != null && sell != null && buy > 0 ? (sell - buy) / buy : 0),
        updatedAt: price?.updatedAt ?? 0,
        source: price?.source ?? 'merchant',
        quality: price?.quality ?? item.quality ?? 'ordinary',
      };
    });
  }, [items, prices, settings, itemMap, recipesByOutput, tasksByOutput, profile.skills]);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const list = rows.filter((row) => {
      if (executableOnly && !(row.action && !row.action.locked)) return false;
      if (positiveOnly && row.profitPerHour <= 0) return false;
      if (category !== 'all' && row.item.category !== category) return false;
      if (favoriteOnly && !favorites.includes(row.item.id)) return false;
      if (keyword && !`${row.item.name} ${row.item.id}`.toLowerCase().includes(keyword)) return false;
      return true;
    });
    return list.sort((a, b) => {
      if (sortKey === 'name') return a.item.name.localeCompare(b.item.name, 'zh-CN') * direction;
      if (sortKey === 'category') return (CATEGORY_META[a.item.category]?.name ?? '').localeCompare(CATEGORY_META[b.item.category]?.name ?? '', 'zh-CN') * direction;
      if (sortKey === 'level') return (a.item.level - b.item.level) * direction;
      if (sortKey === 'buy') return ((a.buy ?? 0) - (b.buy ?? 0)) * direction;
      if (sortKey === 'sell') return ((a.sell ?? 0) - (b.sell ?? 0)) * direction;
      if (sortKey === 'route') return (a.action?.name ?? '').localeCompare(b.action?.name ?? '', 'zh-CN') * direction;
      return (a.profitPerHour - b.profitPerHour) * direction;
    });
  }, [rows, search, category, favoriteOnly, favorites, executableOnly, positiveOnly, sortKey, direction]);

  const selected = filtered.find((r) => r.item.id === selectedId)
    ?? filtered.find((r) => r.action && !r.action.locked)
    ?? filtered[0]
    ?? rows.find((r) => r.item.id === selectedId);

  const snapData = useMemo(() => {
    if (!selected) return [];
    return snapshots
      .slice()
      .sort((a, b) => a.at - b.at)
      .map((snap) => {
        const p = snap.prices[selected.item.id];
        if (!p) return null;
        return {
          label: new Date(snap.at).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }),
          buy: p.buy,
          sell: p.sell,
        };
      })
      .filter(Boolean) as Array<{ label: string; buy: number; sell: number }>;
  }, [snapshots, selected]);

  const executable = rows.filter((row) => row.action && !row.action.locked);
  const positive = executable.filter((r) => r.profitPerHour > 0).length;
  const best = executable.slice().sort((a, b) => b.profitPerHour - a.profitPerHour)[0];
  const focusBest = () => {
    if (!best) return;
    setExecutableOnly(true);
    setPositiveOnly(false);
    setCategory('all');
    setFavoriteOnly(false);
    setSearch('');
    setSelectedId(best.item.id);
  };
  const favoriteItem = selected ? itemMap[selected.item.id] : null;
  const price = selected ? prices[selected.item.id] : null;

  return (
    <div>
      <PageHeader
        eyebrow="MARKET"
        title="行情 · 利润榜"
        desc="按本地价格簿计算每个物品的最佳可执行产出路线；可切换筛选查看全部行情。"
        actions={
          <Tag tone="gold">{snapshots.length} 份快照</Tag>
        }
      />

      <div className="grid-4">
        <Stat label="可获利物品" value={fmt(positive, 0)} sub={`共 ${rows.length} 项物品`} icon={<TrendingUp size={15} />} tone="jade" onClick={() => { setExecutableOnly(true); setPositiveOnly(true); }} title="只看可执行且利润为正的物品" />
        <Stat label="最佳利润 / 小时" value={fmt(best?.profitPerHour ?? 0, 0)} sub={best?.action?.name ?? '暂无正收益'} icon={<ArrowUpRight size={15} />} tone="gold" onClick={focusBest} title="选中可执行路线中利润最高的物品" />
        <Stat label="当前估价" value={PRICE_BASIS_OPTIONS.find((option) => option.value === settings.priceRules.output)?.label ?? settings.priceRules.output} sub={`税率 ${pct(settings.taxRate, 0)}`} />
        <Stat label="最近快照" value={snapshots.length ? timeAgo(snapshots[snapshots.length - 1].at) : '—'} sub={snapshots.length ? dateTime(snapshots[snapshots.length - 1].at) : '导入坊市后生成'} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card
          title="物品行情"
          subtitle="默认只看可执行路线；点击物品查看价格历史与明细"
          bodyClassName="p-0"
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              <label className="flex items-center gap-1 text-[10px] text-muted">
                税
                <input
                  className="input h-7 w-[52px] px-1.5 text-right text-[11px]"
                  type="number"
                  min={0}
                  max={50}
                  step={1}
                  value={Math.round(settings.taxRate * 100)}
                  onChange={(event) => setTaxRate(Number(event.target.value) / 100)}
                />
                %
              </label>
            </div>
          }
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5">
            <div className="relative min-w-[160px] flex-1">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
              <input className="input h-8 pl-7 text-[11px]" placeholder="搜索物品 / ID" value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
            <select className="select h-8 w-[108px] text-[11px]" value={category} onChange={(event) => setCategory(event.target.value as Category | 'all')}>
              <option value="all">全部类别</option>
              {CATEGORY_ORDER.map((cat) => <option key={cat} value={cat}>{CATEGORY_META[cat].name}</option>)}
            </select>
            <button
              className={`btn btn-sm ${executableOnly ? 'border-jade/40 text-jade' : 'btn-ghost'}`}
              onClick={() => setExecutableOnly((value) => !value)}
              title="只显示角色等级可达的制作或采集路线"
            >
              可执行
            </button>
            <button
              className={`btn btn-sm ${positiveOnly ? 'border-jade/40 text-jade' : 'btn-ghost'}`}
              onClick={() => setPositiveOnly((value) => !value)}
              title="只显示利润为正的物品"
            >
              正收益
            </button>
            <button
              className={`btn btn-sm ${favoriteOnly ? 'border-gold/40 text-gold' : 'btn-ghost'}`}
              onClick={() => setFavoriteOnly((v) => !v)}
            >
              <Star size={12} /> 收藏
            </button>
          </div>
          <div className="px-3 pb-2">
            <MerchantPriceLegend />
          </div>

          <div className="table-wrap hidden max-h-[calc(100vh-300px)] overflow-y-auto sm:block">
            <table className="data-table min-w-[760px]">
              <thead>
                <tr>
                  <th className="w-8" />
                  <SortHeader label="物品" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortHeader label="类别" sortKey="category" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortHeader label="等级" sortKey="level" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortHeader label="卖方最低价" sortKey="buy" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" title="卖方最低价：你从市场买入需支付" />
                  <SortHeader label="买方最高价" sortKey="sell" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" title="买方最高价：你卖给市场可得" />
                  <th className="w-7 text-[9px] text-muted" style={{ textAlign: 'center' }} aria-label="价格提示">⚠</th>
                  <th className="w-7 text-[9px] text-danger" style={{ textAlign: 'center' }} aria-label="成交参考提示">⚠</th>
                  <SortHeader label="最佳路线" sortKey="route" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortHeader label="利润 / 小时" sortKey="profit" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const isFav = favorites.includes(row.item.id);
                  const qualityLabel = row.quality ? QUALITY_LABEL[row.quality as keyof typeof QUALITY_LABEL] ?? row.quality : '';
                  return (
                    <tr key={row.item.id} tabIndex={0} role="button" className={selected?.item.id === row.item.id ? 'selected cursor-pointer' : 'cursor-pointer'} onClick={() => setSelectedId(row.item.id)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(row.item.id); } }}>
                      <td>
                        <button
                          className={isFav ? 'text-gold' : 'text-muted/50 hover:text-gold'}
                          onClick={(event) => { event.stopPropagation(); toggleFavorite(row.item.id); }}
                          aria-label="收藏"
                        >
                          {isFav ? <Star size={13} fill="currentColor" /> : <Star size={13} />}
                        </button>
                      </td>
                      <td>
                        <div className="flex items-center gap-2">
                          <ItemGlyph category={row.item.category} name={row.item.name} size="sm" />
                          <div>
                            <div className="text-ink">{row.item.name}</div>
                            <div className="text-[9px] text-muted/70">{row.item.unit} · {row.item.id}</div>
                            {row.quality && !row.item.name.startsWith(qualityLabel) && <div className="text-[9px] text-gold">{qualityLabel}品质</div>}
                            {row.source === 'demo' && <div className="text-[9px] text-muted/60">示例价</div>}
                            {row.source === 'merchant' && <div className="text-[9px] text-muted/60">商人价</div>}
                          </div>
                        </div>
                      </td>
                      <td><span style={{ color: CATEGORY_META[row.item.category].color }}>{CATEGORY_META[row.item.category].name}</span></td>
                      <td className="num text-muted">{row.item.level}</td>
                      <td className="num text-right text-jade">{row.buy == null ? '—' : fmt(row.buy, 0)}</td>
                      <td className="num text-right text-gold">{row.sell == null ? '—' : fmt(row.sell, 0)}</td>
                      <td className="w-7 text-center">
                        {usesMerchantFallback(prices[row.item.id], settings.priceRules.output, settings.priceRules.missing) ? (
                          <AlertTriangle size={12} className="inline shrink-0 text-gold" aria-label="缺少坊市卖价，使用商人回收价" />
                        ) : null}
                      </td>
                      <td className="w-7 text-center">
                        {isTradeUnreliable(prices[row.item.id]) ? (
                          <AlertTriangle size={12} className="inline shrink-0 text-danger" aria-label="7日成交缺失或太少，仅供参考" />
                        ) : null}
                      </td>
                      <td className="text-right">
                        {row.action ? (
                          <div className="inline-flex flex-col items-end">
                            <span className="text-ink" style={row.action.quality ? { color: QUALITY_COLOR[row.action.quality] } : undefined}>{row.action.name}</span>
                            <span className="text-[9px] text-muted">
                              {row.action.kind} · {SKILL_BY_ID[row.action.skill]?.name} Lv.{row.action.level}
                              {row.action.locked ? ' · 未达等级' : ''}
                            </span>
                          </div>
                        ) : <span className="text-muted">—</span>}
                      </td>
                      <td className="num text-right text-jade">{row.action ? fmt(row.profitPerHour, 0) : '—'}</td>
                    </tr>
                  );
                })}
                {!filtered.length && <tr><td colSpan={10} className="table-empty">没有符合条件的物品</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="max-h-[420px] divide-y divide-line overflow-y-auto sm:hidden">
            {filtered.map((row) => (
              <div key={`m-${row.item.id}`} className={`flex items-center gap-2 px-3 py-2.5 ${selected?.item.id === row.item.id ? 'bg-jade/[0.06]' : ''}`} onClick={() => setSelectedId(row.item.id)}>
                <button
                  className={favorites.includes(row.item.id) ? 'text-gold' : 'text-muted/40'}
                  onClick={(event) => { event.stopPropagation(); toggleFavorite(row.item.id); }}
                  aria-label="收藏"
                >
                  <Star size={13} fill={favorites.includes(row.item.id) ? 'currentColor' : 'none'} />
                </button>
                <ItemGlyph category={row.item.category} name={row.item.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] text-ink">{row.item.name}</div>
                  <div className="text-[9px] text-muted">
                    {CATEGORY_META[row.item.category].name} · Lv.{row.item.level}
                    {row.action ? (
                      <>
                        {' · '}
                        <span style={row.action.quality ? { color: QUALITY_COLOR[row.action.quality] } : undefined}>{row.action.name}</span>
                      </>
                    ) : ''}
                  </div>
                  <div className="mt-0.5 flex gap-2 text-[9.5px]">
                    <span className="text-jade">买 {row.buy == null ? '—' : fmt(row.buy, 0)}</span>
                    <span className="text-gold">卖 {row.sell == null ? '—' : fmt(row.sell, 0)}</span>
                    <span className="text-muted">{pct(row.margin, 1)}</span>
                  </div>
                </div>
                <div className="text-right">
                  <div className="num text-[13px] text-jade">{row.action ? fmt(row.profitPerHour, 0) : '—'}</div>
                  <div className="text-[8.5px] text-muted">利润 / 小时</div>
                </div>
              </div>
            ))}
            {!filtered.length && <div className="table-empty">没有符合条件的物品</div>}
          </div>
        </Card>

        <div className="space-y-4 xl:sticky xl:top-[80px] xl:self-start">
          {selected && favoriteItem && (
            <Card
              title="物品详情"
              subtitle={`${CATEGORY_META[selected.item.category].name} · ${selected.item.id}`}
              actions={
                <button className="btn btn-sm btn-ghost" onClick={() => toggleFavorite(selected.item.id)}>
                  {favorites.includes(selected.item.id) ? <Star size={12} fill="currentColor" /> : <StarOff size={12} />}
                  {favorites.includes(selected.item.id) ? '已收藏' : '收藏'}
                </button>
              }
            >
              <div className="flex items-center gap-3">
                <ItemGlyph category={selected.item.category} name={selected.item.name} />
                <div className="min-w-0">
                  <div className="text-[15px] font-medium text-ink">{selected.item.name}</div>
                  <div className="text-[10px] text-muted">Lv.{selected.item.level} · 基础价 {fmt(selected.item.basePrice)} · {selected.item.unit}</div>
                  {selected.quality && !selected.item.name.startsWith(QUALITY_LABEL[selected.quality as keyof typeof QUALITY_LABEL] ?? selected.quality) && <div className="mt-1"><Tag tone="gold">{QUALITY_LABEL[selected.quality as keyof typeof QUALITY_LABEL] ?? selected.quality}品质</Tag></div>}
                </div>
                <div className="ml-auto text-right">
                  <div className="text-[9px] text-muted">价差</div>
                  <div className={`num text-[14px] ${selected.spread >= 0 ? 'text-jade' : 'text-danger'}`}>{selected.spread >= 0 ? '+' : ''}{fmt(selected.spread, 0)}</div>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2">
                <label className="panel-inset rounded-lg p-2">
                  <span className="text-[9px] text-muted">卖方最低价（你付）</span>
                  <input
                    className="price-edit mt-0.5 w-full text-left text-[13px] text-jade"
                    type="number"
                    min={0}
                    value={price?.buy ?? selected.buy ?? ''}
                    onChange={(event) => setPrice(selected.item.id, { buy: event.target.value === '' ? undefined : Number(event.target.value) })}
                  />
                </label>
                <label className="panel-inset rounded-lg p-2">
                  <span className="flex items-center gap-1 text-[9px] text-muted">
                    买方最高价（你收）
                    {usesMerchantFallback(price, 'sell') ? <AlertTriangle size={10} className="text-gold" aria-label="缺少坊市卖价，使用商人回收价" /> : null}
                  </span>
                  <input
                    className="price-edit mt-0.5 w-full text-left text-[13px] text-gold"
                    type="number"
                    min={0}
                    value={price?.sell ?? selected.sell ?? ''}
                    onChange={(event) => setPrice(selected.item.id, { sell: event.target.value === '' ? undefined : Number(event.target.value) })}
                  />
                </label>
              </div>
              <div className="mt-1 text-[9px] text-muted">修改后立即写入本地价格簿（来源标记为手动）。</div>

              {selected.action && (
                <div className="mt-4 rounded-lg border border-line bg-panel2/60 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-ink" style={selected.action.quality ? { color: QUALITY_COLOR[selected.action.quality] } : undefined}>{selected.action.name}</span>
                    <Tag tone={selected.action.locked ? 'danger' : 'jade'}>{selected.action.locked ? '等级不足' : '可执行'}</Tag>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                    <span className="text-muted">技能</span><span className="text-right text-ink">{SKILL_BY_ID[selected.action.skill]?.name} Lv.{selected.action.level}</span>
                    <span className="text-muted">利润 / 小时</span><span className="num text-right text-jade">{fmt(selected.action.profitPerHour, 0)}</span>
                    <span className="text-muted">利润率</span><span className="num text-right">{pct(selected.action.margin)}</span>
                    <span className="text-muted">经验 / 小时</span><span className="num text-right">{fmt(selected.action.xpPerHour, 0)}</span>
                  </div>
                  <Link className="btn btn-sm mt-2.5 w-full" to={selected.action.kind === '制作' ? '/crafting' : '/gathering'}>
                    查看计算 <ArrowUpRight size={12} />
                  </Link>
                </div>
              )}
            </Card>
          )}

          <Card title="价格历史" subtitle={selected ? `${selected.item.name} · 本地快照` : '选择物品'}>
            <div className="sparkline-wrap h-[190px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={snapData} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="mBuy" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(var(--c-jade))" stopOpacity={0.22} />
                      <stop offset="100%" stopColor="rgb(var(--c-jade))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={18} />
                  <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={(v) => fmt(Number(v))} />
                  <Tooltip
                    contentStyle={{ background: 'rgb(var(--c-panel))', border: '1px solid rgb(var(--c-line))', borderRadius: 8, fontSize: 11 }}
                    formatter={(value: number, name: string) => [fmt(value), name === 'buy' ? '买价' : '卖价']}
                  />
                  <Area type="monotone" dataKey="buy" stroke="rgb(var(--c-jade))" strokeWidth={1.5} fill="url(#mBuy)" connectNulls />
                  <Area type="monotone" dataKey="sell" stroke="rgb(var(--c-gold))" strokeWidth={1.2} fill="transparent" connectNulls />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            {!snapData.length && <div className="text-center text-[11px] text-muted">还没有该物品的历史快照。</div>}
          </Card>
        </div>
      </div>
    </div>
  );
}
