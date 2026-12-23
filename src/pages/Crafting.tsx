import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, FlaskConical, Search } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useStore, useCatalog, useMarketPrices } from '../store/useStore';
import { inputPriceBasis, recipeEconomics } from '../lib/calc';import { fmt, pct } from '../lib/format';
import { Card, CopyText, InfoLine, ItemGlyph, MerchantPriceLegend, PageHeader, PRICE_BASIS_OPTIONS, SortHeader, Stat, Tag } from '../components/ui';
import { UpgradePlanCard } from '../components/UpgradePlanCard';
import { RECIPES, SKILL_BY_ID } from '../data/seed';
import { QUALITY_COLOR, QUALITY_LABEL, QUALITY_ORDER, type Quality } from '../lib/items';
import { buildItemMap } from '../lib/catalog';
import { resolveSectBlessing, sectArtsHallXpPercent } from '../lib/sect';
import { usesMerchantFallback, isTradeUnreliable } from '../lib/prices';
import { useSort } from '../lib/useSort';

type CraftSort = 'name' | 'skill' | 'level' | 'cost' | 'profit' | 'profitHour' | 'xp' | 'margin';

export function Crafting() {
  const profile = useStore((s) => s.profiles.find((p) => p.id === s.activeProfileId) ?? s.profiles[0]);
  const prices = useMarketPrices();
  const settings = useStore((s) => s.settings);
  const sectBlessing = resolveSectBlessing(profile) ?? settings.sectBlessing ?? { type: 'none' as const, value: 0 };
  const artsHallXp = sectArtsHallXpPercent(profile);
  const setTaxRate = useStore((s) => s.setTaxRate);
  const items = useCatalog();
  const itemMap = useMemo(() => buildItemMap(items), [items]);

  const [search, setSearch] = useState('');
  const [searchParams] = useSearchParams();
  const [skill, setSkill] = useState(searchParams.get('skill') ?? 'all');
  const { sortKey, sortDir, direction, toggleSort } = useSort<CraftSort>('profitHour', 'desc', ['name', 'skill']);
  const [selectedId, setSelectedId] = useState('');
  const [quantity, setQuantity] = useState(10);
  const [runnableOnly, setRunnableOnly] = useState(true);
  const [profitableOnly, setProfitableOnly] = useState(false);
  const [warningFreeOnly, setWarningFreeOnly] = useState(false);
  const [qualities, setQualities] = useState<Quality[]>([...QUALITY_ORDER]);

  useEffect(() => {
    const next = searchParams.get('skill');
    if (next) setSkill(next);
  }, [searchParams]);

  const entries = useMemo(() => {
    return RECIPES.map((recipe) => {
      const econ = recipeEconomics(recipe, prices, settings.priceMode, settings.taxRate, settings.fee, itemMap, 1, settings.priceRules);
      if (sectBlessing.type === 'qiaogong') econ.xpPerHour *= 1 + sectBlessing.value / 100;
      if (artsHallXp) econ.xpPerHour *= 1 + artsHallXp / 100;
      const level = profile.skills[recipe.skill] ?? 0;
      const quality = (recipe.quality ?? 'ordinary') as Quality;
      let priceWarning = false;
      let tradeWarning = false;
      econ.inputs.forEach((input) => {
        const basis = inputPriceBasis(input.item, settings.priceRules, settings.priceRules.input);
        if (usesMerchantFallback(prices[input.itemId], basis, settings.priceRules.missing)) priceWarning = true;
        if (isTradeUnreliable(prices[input.itemId])) tradeWarning = true;
      });
      econ.outputs.forEach((output) => {
        if (econ.costOnly) return;
        if (usesMerchantFallback(prices[output.itemId], settings.priceRules.output, settings.priceRules.missing)) priceWarning = true;
        if (isTradeUnreliable(prices[output.itemId])) tradeWarning = true;
      });
      return { recipe, econ, level, locked: level < recipe.level, quality, priceWarning, tradeWarning };
    }).sort((a, b) => b.econ.profitPerHour - a.econ.profitPerHour);
  }, [prices, settings, itemMap, profile.skills]);

  const qualityCounts = useMemo(() => {
    const counts = Object.fromEntries(QUALITY_ORDER.map((quality) => [quality, 0])) as Record<Quality, number>;
    entries.forEach((entry) => { counts[entry.quality] += 1; });
    return counts;
  }, [entries]);

  const filtered = useMemo(() => entries
    .filter((entry) => {
      if (runnableOnly && entry.locked) return false;
      if (profitableOnly && entry.econ.profit <= 0) return false;
      if (warningFreeOnly && (entry.priceWarning || entry.tradeWarning)) return false;
      if (!qualities.includes(entry.quality)) return false;
      if (skill !== 'all' && entry.recipe.skill !== skill) return false;
      const haystack = `${entry.recipe.name} ${QUALITY_LABEL[entry.quality]} ${QUALITY_LABEL[entry.quality]}${entry.recipe.name} ${entry.recipe.id}`;
      if (search && !haystack.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    })
    .sort((a, b) => {
      if (sortKey === 'name') return a.recipe.name.localeCompare(b.recipe.name, 'zh-CN') * direction;
      if (sortKey === 'skill') return (SKILL_BY_ID[a.recipe.skill]?.name ?? '').localeCompare(SKILL_BY_ID[b.recipe.skill]?.name ?? '', 'zh-CN') * direction;
      if (sortKey === 'level') return (a.recipe.level - b.recipe.level) * direction;
      if (sortKey === 'cost') return (a.econ.cost - b.econ.cost) * direction;
      if (sortKey === 'profit' || sortKey === 'profitHour' || sortKey === 'margin') {
        if (a.econ.costOnly !== b.econ.costOnly) return a.econ.costOnly ? 1 : -1;
      }
      if (sortKey === 'profit') return (a.econ.profit - b.econ.profit) * direction;
      if (sortKey === 'xp') return (a.econ.xpPerHour - b.econ.xpPerHour) * direction;
      if (sortKey === 'margin') return (a.econ.margin - b.econ.margin) * direction;
      return (a.econ.profitPerHour - b.econ.profitPerHour) * direction;
    }), [entries, runnableOnly, profitableOnly, warningFreeOnly, qualities, skill, search, sortKey, direction]);

  const selected = filtered.find((e) => e.recipe.id === selectedId)
    ?? filtered.find((e) => !e.locked)
    ?? filtered[0]
    ?? entries.find((e) => e.recipe.id === selectedId);
  const detail = useMemo(() => {
    if (!selected) return null;
    const econ = recipeEconomics(selected.recipe, prices, settings.priceMode, settings.taxRate, settings.fee, itemMap, Math.max(1, quantity), settings.priceRules);
    if (sectBlessing.type === 'qiaogong') econ.xpPerHour *= 1 + sectBlessing.value / 100;
    if (artsHallXp) econ.xpPerHour *= 1 + artsHallXp / 100;
    return { ...selected, econ };
  }, [selected, prices, settings, itemMap, quantity, sectBlessing, artsHallXp]);

  const chartData = filtered.filter((entry) => !entry.econ.costOnly).slice(0, 9).map((entry) => ({
    name: entry.recipe.name.replace('炼制', '').replace('锻造', '').replace('制作', '').replace('烹制', ''),
    profit: Math.round(entry.econ.profitPerHour),
    quality: entry.quality,
  }));

  const runnableEntries = entries.filter((entry) => !entry.locked);
  const best = runnableEntries[0];
  const highestXpEntry = runnableEntries.reduce<(typeof runnableEntries)[number] | undefined>(
    (bestXp, entry) => (!bestXp || entry.econ.xpPerHour > bestXp.econ.xpPerHour ? entry : bestXp),
    undefined,
  );
  const available = runnableEntries.filter((entry) => entry.econ.profitPerHour > 0).length;
  const totalXp = runnableEntries.reduce((sum, entry) => sum + entry.econ.xpPerHour, 0);
  const focusRecipe = (entry: (typeof entries)[number] | undefined) => {
    if (!entry) return;
    setSelectedId(entry.recipe.id);
    setSearch('');
    setSkill('all');
    setRunnableOnly(true);
    setProfitableOnly(false);
    setWarningFreeOnly(false);
    setQualities([...QUALITY_ORDER]);
  };

  return (
    <div>
      <PageHeader
        eyebrow="CRAFTING"
        title="制作利润"
        desc="丹、膳、器、符共用一套成本与工时模型；材料按当前价格簿计价，扣除税费后计算净利润。装备类成品（不含工具）不估价，仅计算材料成本。"
      />

      <div className="grid-4">
        <Stat
          label="正收益配方"
          value={fmt(available, 0)}
          sub={`可制作 ${runnableEntries.length} / 共 ${entries.length} 个配方`}
          tone="jade"
          icon={<FlaskConical size={15} />}
          onClick={() => { setRunnableOnly(true); setProfitableOnly(true); setQualities([...QUALITY_ORDER]); }}
          title="只看可制作且利润为正的配方"
        />
        <Stat
          label="最佳利润 / 小时"
          value={fmt(best?.econ.profitPerHour ?? 0, 0)}
          sub={best ? <span style={{ color: QUALITY_COLOR[best.quality] }}>{best.recipe.name}</span> : '暂无'}
          tone="gold"
          onClick={() => focusRecipe(best)}
          title="选中可制作配方中利润最高的"
        />
        <Stat
          label="最高经验 / 小时"
          value={fmt(highestXpEntry?.econ.xpPerHour ?? 0, 0)}
          sub={highestXpEntry ? <span style={{ color: QUALITY_COLOR[highestXpEntry.quality] }}>{highestXpEntry.recipe.name}</span> : '暂无'}
          onClick={() => focusRecipe(highestXpEntry)}
          title="选中可制作配方中经验最高的"
        />
        <Stat label="全部技能经验 / 小时" value={fmt(totalXp, 0)} sub="仅统计可制作配方" />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(400px,0.9fr)]">
        <div className="space-y-4">
          <Card
            title="配方排行"
            subtitle={`当前显示 ${filtered.length} / ${entries.length} 个配方；默认只看可制作`}
            bodyClassName="p-0"
            actions={
              <div className="flex flex-wrap justify-end gap-1.5">
                <button
                  className={`btn btn-sm ${runnableOnly ? 'border-jade/40 text-jade' : 'btn-ghost'}`}
                  onClick={() => setRunnableOnly((value) => !value)}
                  title="只显示技能等级达到要求的配方"
                >
                  可制作
                </button>
                <button
                  className={`btn btn-sm ${profitableOnly ? 'border-jade/40 text-jade' : 'btn-ghost'}`}
                  onClick={() => setProfitableOnly((value) => !value)}
                  title="只显示利润为正的配方"
                >
                  正收益
                </button>
                <button
                  className={`btn btn-sm ${warningFreeOnly ? 'border-jade/40 text-jade' : 'btn-ghost'}`}
                  onClick={() => setWarningFreeOnly((value) => !value)}
                  title="只显示没有缺价或成交不足警告的配方"
                >
                  无警告
                </button>
                <div className="relative">
                  <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
                  <input className="input h-7 w-[130px] pl-6 text-[11px]" placeholder="搜索配方" value={search} onChange={(event) => setSearch(event.target.value)} />
                </div>
                <select className="select h-7 w-[92px] text-[11px]" value={skill} onChange={(event) => setSkill(event.target.value)}>
                  <option value="all">全部技能</option>
                  {Array.from(new Set(RECIPES.map((r) => r.skill))).map((id) => <option key={id} value={id}>{SKILL_BY_ID[id]?.name ?? id}</option>)}
                </select>
              </div>
            }
          >
            <div className="flex flex-wrap items-center gap-1.5 border-b border-line/60 px-3 py-2">
              <span className="mr-0.5 text-[9px] uppercase tracking-wider text-muted/60">稀有度</span>
              {QUALITY_ORDER.map((quality) => {
                const count = qualityCounts[quality];
                const active = qualities.includes(quality);
                return (
                  <button
                    key={quality}
                    type="button"
                    disabled={!count}
                    onClick={() => {
                      setQualities((previous) => previous.includes(quality)
                        ? (previous.length === 1 ? [...QUALITY_ORDER] : previous.filter((item) => item !== quality))
                        : [...previous, quality]);
                    }}
                    className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[10px] transition-colors ${
                      active && count ? 'bg-white/[0.04]' : 'border-line/70 text-muted'
                    } ${count ? 'hover:border-white/25' : 'cursor-not-allowed opacity-35'}`}
                    style={active && count ? { borderColor: `${QUALITY_COLOR[quality]}66`, color: QUALITY_COLOR[quality] } : undefined}
                    title={`${QUALITY_LABEL[quality]}品质配方 ${count} 个`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: QUALITY_COLOR[quality] }} />
                    {QUALITY_LABEL[quality]}
                    <span className="num text-[9px] opacity-70">{count}</span>
                  </button>
                );
              })}
              <button
                type="button"
                className="ml-0.5 text-[9px] text-muted underline-offset-2 hover:text-ink hover:underline"
                onClick={() => setQualities([...QUALITY_ORDER])}
              >
                全部
              </button>
              {QUALITY_ORDER.filter((quality) => qualityCounts[quality] > 0).length <= 1 ? (
                <span className="ml-auto text-[9px] text-muted/50">当前配方数据仅含普通品质</span>
              ) : null}
            </div>
            <div className="table-wrap hidden max-h-[calc(100vh-300px)] overflow-y-auto sm:block">
              <table className="data-table table-fixed min-w-[740px]">
                <colgroup>
                  <col />
                  <col style={{ width: 60 }} />
                  <col style={{ width: 60 }} />
                  <col style={{ width: 28 }} />
                  <col style={{ width: 96 }} />
                  <col style={{ width: 80 }} />
                  <col style={{ width: 88 }} />
                  <col style={{ width: 84 }} />
                  <col style={{ width: 84 }} />
                </colgroup>
                <thead>
                  <tr>
                    <SortHeader label="配方" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortHeader label="技能" sortKey="skill" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortHeader label="等级" sortKey="level" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <th className="w-7 px-1 text-[9px] text-muted" style={{ textAlign: 'center' }} title="输入/产出价格提示（黄色缺价 / 红色成交不足）">⚠</th>
                    <SortHeader label="材料成本 / 次" sortKey="cost" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="利润 / 次" sortKey="profit" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="利润 / 小时" sortKey="profitHour" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="经验 / 小时" sortKey="xp" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="利润率" sortKey="margin" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((entry) => (
                    <tr key={entry.recipe.id} tabIndex={0} role="button" className={selected?.recipe.id === entry.recipe.id ? 'selected cursor-pointer' : 'cursor-pointer'} onClick={() => setSelectedId(entry.recipe.id)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(entry.recipe.id); } }}>
                      <td>
                        <div className="flex items-center gap-2">
                          <span className={entry.locked ? 'text-muted' : 'text-jade'}><FlaskConical size={12} /></span>
                          <span className="min-w-0" style={{ color: QUALITY_COLOR[entry.quality] }}>{entry.recipe.name}</span>
                          {entry.econ.costOnly && <span className="shrink-0 rounded border border-line/70 px-1 text-[9px] text-muted" title="装备类成品（不含工具）不估价，仅计算材料成本">仅材料</span>}
                          {entry.locked && <Tag tone="danger">未达</Tag>}
                        </div>
                      </td>
                      <td className="whitespace-nowrap text-muted">{SKILL_BY_ID[entry.recipe.skill]?.name}</td>
                      <td className="num whitespace-nowrap text-muted">{entry.level}/{entry.recipe.level}</td>
                      <td className="px-0 text-center align-middle">
                        <div className="mx-auto flex w-full items-center justify-center gap-0.5">
                          {entry.priceWarning ? <span className="inline-flex shrink-0" title="材料或产出缺少坊市价格，按商人收购价计算"><AlertTriangle size={12} className="text-gold" aria-label="材料或产出缺少坊市价格，按商人收购价计算" /></span> : null}
                          {entry.tradeWarning ? <span className="inline-flex shrink-0" title="材料或产出 7 日成交缺失或太少"><AlertTriangle size={12} className="text-danger" aria-label="材料或产出 7 日成交缺失或太少" /></span> : null}
                        </div>
                      </td>
                      <td className="num whitespace-nowrap text-right text-muted">{fmt(entry.econ.cost, 0)}</td>
                      <td className={`num whitespace-nowrap text-right ${entry.econ.costOnly ? 'text-muted' : entry.econ.profit >= 0 ? 'text-jade' : 'text-danger'}`}>{entry.econ.costOnly ? '—' : fmt(entry.econ.profit, 0)}</td>
                      <td className={`num whitespace-nowrap text-right ${entry.econ.costOnly ? 'text-muted' : 'text-jade'}`}>{entry.econ.costOnly ? '—' : fmt(entry.econ.profitPerHour, 0)}</td>
                      <td className="num whitespace-nowrap text-right text-muted">{fmt(entry.econ.xpPerHour, 0)}</td>
                      <td className="num whitespace-nowrap text-right text-muted">{entry.econ.costOnly ? '—' : pct(entry.econ.margin, 1)}</td>
                    </tr>
                  ))}
                  {!filtered.length && <tr><td colSpan={9} className="table-empty">没有匹配的配方</td></tr>}
                </tbody>
              </table>
            </div>

            <div className="max-h-[360px] divide-y divide-line overflow-y-auto sm:hidden">
              {filtered.map((entry) => (
                <div key={`m-${entry.recipe.id}`} className={`flex items-center justify-between gap-3 px-3 py-2.5 ${selected?.recipe.id === entry.recipe.id ? 'bg-jade/[0.06]' : ''}`} onClick={() => setSelectedId(entry.recipe.id)}>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[12px] text-ink">
                      <FlaskConical size={12} className={entry.locked ? 'text-muted' : 'text-jade'} />
                      <span className="truncate" style={{ color: QUALITY_COLOR[entry.quality] }}>{entry.recipe.name}</span>
                      {entry.locked && <Tag tone="danger">未达</Tag>}
                    </div>
                    <div className="mt-0.5 text-[9.5px] text-muted">
                      {SKILL_BY_ID[entry.recipe.skill]?.name} Lv.{entry.level}/{entry.recipe.level} · {entry.recipe.time}s
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={`num flex items-center justify-end gap-1 text-[13px] ${entry.econ.costOnly ? 'text-muted' : entry.econ.profit >= 0 ? 'text-jade' : 'text-danger'}`}>
                      {entry.priceWarning ? <AlertTriangle size={12} className="shrink-0 text-gold" aria-label="材料或产出缺价" /> : null}
                      {entry.tradeWarning ? <AlertTriangle size={12} className="shrink-0 text-danger" aria-label="材料或产出成交不足" /> : null}
                      {entry.econ.costOnly ? `材料成本 / 次 ${fmt(entry.econ.cost, 0)}` : fmt(entry.econ.profitPerHour, 0)}
                    </div>
                    <div className="text-[8.5px] text-muted">
                      {entry.econ.costOnly
                        ? `装备不估价 · ${fmt(entry.econ.xpPerHour, 0)} 经验/h`
                        : `利润 / 小时 · ${fmt(entry.econ.xpPerHour, 0)} 经验/h · ${pct(entry.econ.margin, 0)}`}
                    </div>
                  </div>
                </div>
              ))}
              {!filtered.length && <div className="table-empty">没有匹配的配方</div>}
            </div>
          </Card>

          <Card title="利润对比" subtitle="前 9 个计入利润的配方 / 每小时利润">
            {chartData.length ? (
              <div className="h-[230px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="name" tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 9 }} />
                    <YAxis tickLine={false} axisLine={false} width={46} tickFormatter={(v) => fmt(Number(v))} />
                    <Tooltip
                      contentStyle={{ background: 'rgb(var(--c-panel))', border: '1px solid rgb(var(--c-line))', borderRadius: 8, fontSize: 11 }}
                      formatter={(value: number) => [fmt(value), '利润 / 小时']}
                    />
                    <Bar dataKey="profit" fill="rgb(var(--c-jade))" radius={[4, 4, 0, 0]} maxBarSize={34}>
                      {chartData.map((entry, index) => (
                        <Cell key={`${entry.quality}-${entry.name}-${index}`} fill={QUALITY_COLOR[entry.quality]} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex h-[230px] items-center justify-center text-[11px] text-muted">
                {filtered.length
                  ? '当前筛选结果中只有装备类配方，成品不估价，不参与利润对比。'
                  : '当前筛选结果没有可对比的利润数据。'}
              </div>
            )}
          </Card>
        </div>

        {detail && (
          <div className="space-y-4">
            <Card
              title="配方明细"
              subtitle={`${detail.recipe.name} · ${detail.recipe.id}`}
              actions={<Tag tone={detail.locked ? 'danger' : 'jade'}>{detail.locked ? '技能等级不足' : '可制作'}</Tag>}
            >
              <div className="flex items-center gap-3">
                {detail.recipe.outputs[0] && (
                  <ItemGlyph category={itemMap[detail.recipe.outputs[0].itemId]?.category ?? 'other'} name={itemMap[detail.recipe.outputs[0].itemId]?.name ?? '产出'} />
                )}
                <div>
                  <div className="text-[15px] font-medium" style={{ color: QUALITY_COLOR[detail.quality] }}>{detail.recipe.name}</div>
                  <div className="text-[10px] text-muted">
                    {SKILL_BY_ID[detail.recipe.skill]?.name} Lv.{detail.recipe.level} · 单次 {detail.recipe.time} 秒 · {detail.recipe.xp} 经验
                  </div>
                </div>
              </div>

              <div className="mt-4 flex items-end gap-3">
                <label className="flex-1">
                  <span className="field-label">制作次数</span>
                  <input className="input" type="number" min={1} max={9999} value={quantity} onChange={(event) => setQuantity(Math.max(1, Number(event.target.value) || 1))} />
                </label>
                <div className="text-right">
                  <div className="text-[9px] text-muted">总耗时</div>
                  <div className="num text-[15px] text-ink">{fmt(detail.econ.timePerCraft / 60, 1)} 分</div>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-x-4 border-y border-line py-2">
                <InfoLine k="材料成本" v={fmt(detail.econ.cost, 0)} />
                {detail.econ.costOnly ? (
                  <InfoLine k="每小时经验" v={fmt(detail.econ.xpPerHour, 0)} />
                ) : (
                  <>
                    <InfoLine k="产出价值" v={fmt(detail.econ.outputValue, 0)} />
                    <InfoLine k="税费" v={fmt(detail.econ.tax, 0)} tone="danger" />
                    <InfoLine k="固定费用" v={fmt(detail.econ.fee, 0)} />
                    <InfoLine k="净利润" v={fmt(detail.econ.profit, 0)} tone={detail.econ.profit >= 0 ? 'jade' : 'danger'} />
                    <InfoLine k="利润率" v={pct(detail.econ.margin)} />
                    <InfoLine k="每小时利润" v={fmt(detail.econ.profitPerHour, 0)} tone="gold" />
                    <InfoLine k="每小时经验" v={fmt(detail.econ.xpPerHour, 0)} />
                  </>
                )}
              </div>
              {detail.econ.costOnly && (
                <p className="mt-2 text-[9px] leading-4 text-muted">
                  装备类成品（不含工具）不估价：成品价格不参与计算，仅显示材料成本，也不参与利润排行。
                </p>
              )}
              {(sectBlessing.type === 'qiaogong' || artsHallXp > 0) ? (
                <p className="mt-2 text-[9px] text-jade/80">
                  {sectBlessing.type === 'qiaogong' ? `宗门祈福 · 巧工 +${sectBlessing.value}%` : ''}
                  {sectBlessing.type === 'qiaogong' && artsHallXp > 0 ? ' · ' : ''}
                  {artsHallXp > 0 ? `百艺堂 +${artsHallXp}%` : ''}
                  {' '}已计入每小时经验。
                </p>
              ) : null}

              <div className="mt-3">
                <div className="text-[10px] text-muted">材料</div>
                <div className="mt-1 space-y-1">
                  {detail.econ.inputs.map((input) => (
                    <div key={input.itemId} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <ItemGlyph category={input.item?.category ?? 'other'} name={input.item?.name ?? input.itemId} size="sm" />
                        <CopyText text={input.item?.name ?? input.itemId} className="text-ink">{input.item?.name ?? input.itemId}</CopyText>
                        <span className="text-muted">× {input.qty}</span>
                      </span>
                      <span className="num flex items-center gap-0.5 text-muted">
                        <span>{fmt(input.unit)}</span>
                        {usesMerchantFallback(prices[input.itemId], inputPriceBasis(input.item, settings.priceRules, settings.priceRules.input), settings.priceRules.missing) ? (
                          <AlertTriangle size={10} className="text-gold" aria-label="缺少坊市价格，使用商人回收价" />
                        ) : null}
                        <span>× {input.qty} = <span className="text-ink">{fmt(input.subtotal, 0)}</span></span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-3">
                <div className="text-[10px] text-muted">产出</div>
                <div className="mt-1 space-y-1">
                  {detail.econ.outputs.map((output) => (
                    <div key={output.itemId} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <ItemGlyph category={output.item?.category ?? 'other'} name={output.item?.name ?? output.itemId} size="sm" />
                        <CopyText text={output.item?.name ?? output.itemId} className="text-ink">{output.item?.name ?? output.itemId}</CopyText>
                        <span className="text-muted">× {output.qty}</span>
                      </span>
                      {detail.econ.costOnly ? (
                        <span className="text-[10px] text-muted">成品不估价</span>
                      ) : (
                        <span className="num flex items-center gap-0.5 text-muted">
                          <span>{fmt(output.unit)}</span>
                          <span>× {output.qty} = <span className="text-gold">{fmt(output.subtotal, 0)}</span></span>
                          {usesMerchantFallback(prices[output.itemId], settings.priceRules.output, settings.priceRules.missing) ? (
                            <AlertTriangle size={10} className="text-gold" aria-label="缺少坊市价格，使用商人回收价" />
                          ) : null}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
                <div className="mt-2">
                  <MerchantPriceLegend />
                </div>
              </div>

              {detail.recipe.note && <p className="mt-3 text-[10px] leading-4 text-muted">{detail.recipe.note}</p>}
            </Card>

            <UpgradePlanCard
              key={detail.recipe.skill}
              mode="craft"
              skillName={SKILL_BY_ID[detail.recipe.skill]?.name ?? detail.recipe.skill}
              skillLevel={profile.skills[detail.recipe.skill]}
              skillXp={profile.skillXp?.[detail.recipe.skill]}
              xpPerRun={detail.econ.xpPerHour * detail.recipe.time / 3600}
              secondsPerRun={detail.recipe.time}
              requiredLevel={detail.recipe.level}
              materialCost={detail.econ.cost / Math.max(1, quantity)}
              fixedFee={detail.econ.fee / Math.max(1, quantity)}
              revenue={detail.econ.revenue / Math.max(1, quantity)}
              profit={detail.econ.profit / Math.max(1, quantity)}
              costOnly={detail.econ.costOnly}
              materials={detail.econ.inputs.map((input) => ({
                itemId: input.itemId,
                name: input.item?.name ?? input.itemId,
                category: input.item?.category,
                qty: input.qty / Math.max(1, quantity),
                unit: input.unit,
              }))}
              storage={profile.storage}
            />

            <Card title="计算假设" subtitle="透明、可调整">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-muted">成交税率</span>
                <div className="flex items-center gap-1">
                  <input
                    className="input h-7 w-[60px] text-right text-[11px]"
                    type="number"
                    min={0}
                    max={50}
                    value={Math.round(settings.taxRate * 100)}
                    onChange={(event) => setTaxRate(Number(event.target.value) / 100)}
                  />
                  <span className="text-[11px] text-muted">%</span>
                </div>
              </div>
              <p className="mt-3 text-[10px] leading-5 text-muted">
                {detail.econ.costOnly ? (
                  <>装备类成品（不含工具）按材料成本计算，不估算成品价格、不扣税，也不计入利润排行。</>
                ) : (
                  <>
                    材料按「材料价格」口径「{PRICE_BASIS_OPTIONS.find((option) => option.value === settings.priceRules.material)?.label ?? settings.priceRules.material}」计价；
                    产出按产物口径「{PRICE_BASIS_OPTIONS.find((option) => option.value === settings.priceRules.output)?.label ?? settings.priceRules.output}」扣税。
                  </>
                )}
                固定费用可在数据页设置。实际游戏中的品质、暴击产出与工具损耗可能让结果偏离。
              </p>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
