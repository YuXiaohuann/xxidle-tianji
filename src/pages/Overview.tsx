import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  CircleDollarSign,
  Database,
  FlaskConical,
  Pickaxe,
  Sparkles,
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
import { useStore, useCatalogMap, useMarketPrices } from '../store/useStore';
import { inputPriceBasis, recipeEconomics, taskEconomics } from '../lib/calc';
import { isTradeUnreliable, usesMerchantFallback } from '../lib/prices';
import type { Item } from '../types';
import { dateTime, fmt, pct, timeAgo } from '../lib/format';
import { Bar, Card, InfoLine, PageHeader, SortHeader, Stat, Tag } from '../components/ui';
import { GATHER_TASKS, RECIPES, SKILL_BY_ID, SKILLS } from '../data/seed';
import { QUALITY_COLOR, type Quality } from '../lib/items';
import { useSort } from '../lib/useSort';

type OverviewSort = 'name' | 'kind' | 'skill' | 'profit' | 'margin' | 'xp';

export function Overview() {
  const profile = useStore((s) => s.profiles.find((p) => p.id === s.activeProfileId) ?? s.profiles[0]);
  const allPrices = useStore((s) => s.prices);
  const prices = useMarketPrices();
  const marketCapturedAt = useStore((s) => s.marketCapturedAt);
  const snapshots = useStore((s) => s.snapshots);
  const settings = useStore((s) => s.settings);
  const favorites = useStore((s) => s.favorites);
  const lastImport = useStore((s) => s.lastImport);
  const itemMap = useCatalogMap();
  const navigate = useNavigate();
  const [chartItem, setChartItem] = useState(favorites[0] ?? 'qi_pill');
  const { sortKey, sortDir, direction, toggleSort } = useSort<OverviewSort>('profit', 'desc', ['name', 'kind', 'skill']);

  const warningsFor = (inputs: Array<{ item?: Item; itemId: string }>, outputs: Array<{ item?: Item; itemId: string }>) => {
    let priceWarning = false;
    let tradeWarning = false;
    inputs.forEach((input) => {
      const basis = inputPriceBasis(input.item, settings.priceRules, settings.priceRules.input);
      if (usesMerchantFallback(prices[input.itemId], basis, settings.priceRules.missing)) priceWarning = true;
      if (isTradeUnreliable(prices[input.itemId])) tradeWarning = true;
    });
    outputs.forEach((output) => {
      if (usesMerchantFallback(prices[output.itemId], settings.priceRules.output, settings.priceRules.missing)) priceWarning = true;
      if (isTradeUnreliable(prices[output.itemId])) tradeWarning = true;
    });
    return { priceWarning, tradeWarning };
  };

  const recipeRows = useMemo(
    () =>
      RECIPES.map((recipe) => {
        const economics = recipeEconomics(recipe, prices, settings.priceMode, settings.taxRate, settings.fee, itemMap, 1, settings.priceRules);
        return {
          id: recipe.id,
          kind: '制作' as const,
          name: recipe.name,
          skill: recipe.skill,
          level: recipe.level,
          quality: (recipe.quality ?? 'ordinary') as Quality,
          economics,
          ...warningsFor(economics.inputs, economics.outputs),
        };
      })
        .filter((r) => r.economics.profitPerHour > 0)
        .sort((a, b) => b.economics.profitPerHour - a.economics.profitPerHour),
    [prices, settings, itemMap],
  );

  const taskRows = useMemo(
    () =>
      GATHER_TASKS.map((task) => {
        const economics = taskEconomics(task, prices, settings.priceMode, settings.taxRate, itemMap, 0, 0, 0, 0, settings.priceRules);
        return {
          id: task.id,
          kind: '采集' as const,
          name: task.name,
          skill: task.skill,
          level: task.level,
          economics,
          ...warningsFor([], economics.outputs),
        };
      })
        .filter((r) => r.economics.profitPerHour > 0)
        .sort((a, b) => b.economics.profitPerHour - a.economics.profitPerHour),
    [prices, settings, itemMap],
  );

  const topRows = useMemo(
    () =>
      [...recipeRows.map((r) => ({ ...r, profit: r.economics.profitPerHour, margin: r.economics.margin, xp: r.economics.xpPerHour })),
        ...taskRows.map((r) => ({ ...r, quality: undefined as Quality | undefined, profit: r.economics.profitPerHour, margin: r.economics.outputValue > 0 ? r.economics.profit / r.economics.outputValue : 0, xp: r.economics.xpPerHour }))]
        .filter((row) => (profile.skills[row.skill] ?? 0) >= row.level)
        .sort((a, b) => b.profit - a.profit)
        .slice(0, 7),
    [recipeRows, taskRows, profile.skills],
  );

  const displayTopRows = useMemo(
    () =>
      [...topRows].sort((a, b) => {
        if (sortKey === 'name') return a.name.localeCompare(b.name, 'zh-CN') * direction;
        if (sortKey === 'kind') return a.kind.localeCompare(b.kind, 'zh-CN') * direction;
        if (sortKey === 'skill') return (SKILL_BY_ID[a.skill]?.name ?? '').localeCompare(SKILL_BY_ID[b.skill]?.name ?? '', 'zh-CN') * direction;
        if (sortKey === 'margin') return (a.margin - b.margin) * direction;
        if (sortKey === 'xp') return (a.xp - b.xp) * direction;
        return (a.profit - b.profit) * direction;
      }),
    [topRows, sortKey, direction],
  );

  const chartOptions = favorites.filter((id) => itemMap[id]);
  const activeChartItem = itemMap[chartItem] ? chartItem : chartOptions[0] ?? 'qi_pill';

  const chartData = useMemo(() => {
    return snapshots
      .slice()
      .sort((a, b) => a.at - b.at)
      .map((snap) => {
        const price = snap.prices[activeChartItem];
        return {
          label: new Date(snap.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }),
          buy: price?.buy ?? null,
          sell: price?.sell ?? null,
        };
      })
      .filter((d) => d.buy != null || d.sell != null);
  }, [snapshots, activeChartItem]);

  const skillRows = useMemo(
    () =>
      SKILLS.map((skill) => ({ ...skill, level: profile.skills[skill.id] ?? 0 }))
        .filter((s) => s.group !== 'combat')
        .sort((a, b) => b.level - a.level)
        .slice(0, 8),
    [profile.skills],
  );

  const totalSkill = Object.values(profile.skills).reduce((sum, v) => sum + (Number(v) || 0), 0);
  const daily = profile.quests.filter((q) => q.kind === 'daily');
  const questLabel = (quest: { title: string }) => {
    const raw = quest.title.replace(/^任务任务\s*·\s*/, '').trim();
    const id = raw.replace(/\s+/g, '_');
    return RECIPES.find((recipe) => recipe.id === id)?.name
      ?? GATHER_TASKS.find((task) => task.id === id)?.name
      ?? raw;
  };
  const chartPrice = prices[activeChartItem];
  const chartMeta = itemMap[activeChartItem];

  return (
    <div>
      <PageHeader
        eyebrow="DASHBOARD"
        title="总览"
        desc="角色、行情与收益一屏掌握；所有结果都按当前价格簿实时计算。"
        actions={
          <Tag tone={profile.source === 'demo' ? 'gold' : 'jade'}>
            {profile.source === 'demo' ? '示例数据' : '已导入角色'}
          </Tag>
        }
      />

      <div className="grid-4">
        <Stat
          label="当前境界"
          value={profile.realmName}
          sub={`修为 ${fmt(profile.cultivation, 0)} · 气血 ${fmt(profile.vitals.health, 0)}`}
          icon={<Sparkles size={15} />}
          tone="gold"
        />
        <Stat label="灵石" value={fmt(profile.stones, 0)} sub="角色持有 · 不含仓库估值" icon={<CircleDollarSign size={15} />} tone="jade" />
        <Stat label="百艺总等级" value={fmt(totalSkill, 0)} sub={`${Object.values(profile.skills).filter((v) => v > 0).length} 项技能已修炼`} icon={<FlaskConical size={15} />} />
        <Stat
          label="行情快照"
          value={fmt(snapshots.length, 0)}
          sub={lastImport ? `上次导入 ${timeAgo(lastImport.at)}` : '当前没有行情快照'}
          icon={<Database size={15} />}
          onClick={() => navigate('/market')}
          title="打开行情页"
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(360px,0.85fr)]">
        <div className="space-y-4">
          <Card
            title="收益 Top"
            subtitle={`按${settings.priceMode === 'buy' ? '买价' : settings.priceMode === 'sell' ? '卖价' : '自定义价'} · 税率 ${pct(settings.taxRate, 0)} 计算 · 采集未计工具消耗`}
            actions={<Link className="btn btn-sm btn-ghost" to="/crafting">制作 <ArrowUpRight size={12} /></Link>}
            bodyClassName="p-0"
          >
            <div className="table-wrap hidden sm:block">
              <table className="data-table min-w-[620px]">
                <thead>
                  <tr>
                    <SortHeader label="项目" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortHeader label="类型" sortKey="kind" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortHeader label="技能" sortKey="skill" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <th className="w-7 text-[9px] text-muted" style={{ textAlign: 'center' }} title="材料/产出价格提示（黄色缺价 / 红色成交不足）">⚠</th>
                    <SortHeader label="利润 / 小时" sortKey="profit" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="利润率" sortKey="margin" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="经验 / 小时" sortKey="xp" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  </tr>
                </thead>
                <tbody>
                  {displayTopRows.map((row) => (
                    <tr
                      key={`${row.kind}-${row.id}`}
                      tabIndex={0}
                      role="button"
                      className="cursor-pointer"
                      onClick={() => navigate(row.kind === '制作' ? `/crafting?skill=${row.skill}` : `/gathering?skill=${row.skill}`)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          navigate(row.kind === '制作' ? `/crafting?skill=${row.skill}` : `/gathering?skill=${row.skill}`);
                        }
                      }}
                      title={`打开${row.kind}页并筛选${SKILL_BY_ID[row.skill]?.name ?? row.skill}`}
                    >
                      <td>
                        <div className="flex items-center gap-2">
                          <span className={row.kind === '制作' ? 'text-jade' : 'text-gold'}>
                            {row.kind === '制作' ? <FlaskConical size={13} /> : <Pickaxe size={13} />}
                          </span>
                          <span className="text-ink" style={row.quality ? { color: QUALITY_COLOR[row.quality] } : undefined}>{row.name}</span>
                        </div>
                      </td>
                      <td><Tag tone={row.kind === '制作' ? 'jade' : 'gold'}>{row.kind}</Tag></td>
                      <td className="text-muted">{SKILL_BY_ID[row.skill]?.name ?? row.skill} · {row.level}</td>
                      <td className="w-7 text-center">
                        <div className="flex items-center justify-center gap-0.5">
                          {row.priceWarning ? <span className="inline-flex shrink-0" title="材料或产出缺少坊市价格，按商人收购价计算"><AlertTriangle size={12} className="text-gold" aria-label="材料或产出缺少坊市价格" /></span> : null}
                          {row.tradeWarning ? <span className="inline-flex shrink-0" title="材料或产出 7 日成交缺失或太少"><AlertTriangle size={12} className="text-danger" aria-label="材料或产出成交不足" /></span> : null}
                        </div>
                      </td>
                      <td className="num text-right text-jade">{fmt(row.profit, 0)}</td>
                      <td className="num text-right text-muted">{pct(row.margin, 1)}</td>
                      <td className="num text-right text-muted">{fmt(row.xp, 0)}</td>
                    </tr>
                  ))}
                  {!topRows.length && <tr><td colSpan={7} className="table-empty">当前价格下没有正收益项目</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="divide-y divide-line sm:hidden">
              {displayTopRows.map((row) => (
                <div
                  key={`m-${row.kind}-${row.id}`}
                  className="flex cursor-pointer items-center justify-between gap-3 px-4 py-2.5"
                  onClick={() => navigate(row.kind === '制作' ? `/crafting?skill=${row.skill}` : `/gathering?skill=${row.skill}`)}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[12px] text-ink">
                      <span className={row.kind === '制作' ? 'text-jade' : 'text-gold'}>
                        {row.kind === '制作' ? <FlaskConical size={12} /> : <Pickaxe size={12} />}
                      </span>
                      <span className="truncate" style={row.quality ? { color: QUALITY_COLOR[row.quality] } : undefined}>{row.name}</span>
                    </div>
                    <div className="mt-0.5 text-[9.5px] text-muted">{SKILL_BY_ID[row.skill]?.name} · Lv.{row.level} · {row.kind}</div>
                  </div>
                  <div className="text-right">
                    <div className="num flex items-center justify-end gap-1 text-[13px] text-jade">
                      {row.priceWarning ? <AlertTriangle size={12} className="shrink-0 text-gold" aria-label="材料或产出缺价" /> : null}
                      {row.tradeWarning ? <AlertTriangle size={12} className="shrink-0 text-danger" aria-label="材料或产出成交不足" /> : null}
                      {fmt(row.profit, 0)}
                    </div>
                    <div className="text-[9px] text-muted">{pct(row.margin, 1)} · {fmt(row.xp, 0)} 经验/h</div>
                  </div>
                </div>
              ))}
              {!topRows.length && <div className="table-empty">当前价格下没有正收益项目</div>}
            </div>
          </Card>

          <Card
            title="价格走势"
            subtitle={chartMeta ? `${chartMeta.name} · 来自本地价格快照` : '暂无该物品快照'}
            actions={
              <select className="select h-7 w-[150px] text-[11px]" value={activeChartItem} onChange={(event) => setChartItem(event.target.value)}>
                {chartOptions.map((id) => (
                  <option key={id} value={id}>{itemMap[id]?.name ?? id}</option>
                ))}
                {!chartOptions.length && <option value="qi_pill">{itemMap.qi_pill?.name ?? '聚气丹'}</option>}
              </select>
            }
          >
            <div className="mb-3 flex flex-wrap items-center gap-3 text-[10px] text-muted">
              <span className="flex items-center gap-1.5"><span className="h-1.5 w-3 rounded bg-jade" /> 买价</span>
              <span className="flex items-center gap-1.5"><span className="h-1.5 w-3 rounded bg-gold" /> 卖价</span>
              {chartPrice && <span className="ml-auto">最新：买 {fmt(chartPrice.buy)} / 卖 {fmt(chartPrice.sell)}</span>}
            </div>
            <div className="sparkline-wrap">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 4, right: 6, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="buyFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="rgb(var(--c-jade))" stopOpacity={0.22} />
                      <stop offset="100%" stopColor="rgb(var(--c-jade))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={16} />
                  <YAxis tickLine={false} axisLine={false} width={46} tickFormatter={(v) => fmt(Number(v))} />
                  <Tooltip
                    contentStyle={{ background: 'rgb(var(--c-panel))', border: '1px solid rgb(var(--c-line))', borderRadius: 8, fontSize: 11 }}
                    labelStyle={{ color: 'rgb(var(--c-muted))' }}
                    formatter={(value: number, name: string) => [fmt(value), name === 'buy' ? '买价' : '卖价']}
                  />
                  <Area type="monotone" dataKey="buy" stroke="rgb(var(--c-jade))" strokeWidth={1.5} fill="url(#buyFill)" connectNulls />
                  <Area type="monotone" dataKey="sell" stroke="rgb(var(--c-gold))" strokeWidth={1.2} fill="transparent" connectNulls />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            {!chartData.length && <div className="text-center text-[11px] text-muted">导入一次坊市快照后，这里会显示价格历史。</div>}
          </Card>

          <Card title="百艺进度" subtitle="以当前导入角色的技能等级为准" actions={<Link className="btn btn-sm btn-ghost" to="/data">角色配置 <ArrowUpRight size={12} /></Link>}>
            <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              {skillRows.map((skill) => (
                <div key={skill.id}>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="flex items-center gap-1.5 text-ink"><span className="text-jade">{skill.short}</span>{skill.name}</span>
                    <span className="num text-muted">Lv.{skill.level}</span>
                  </div>
                  <Bar className="mt-1.5" value={Math.min(1, skill.level / 40)} />
                </div>
              ))}
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="修士档案" subtitle="从游戏同步或手动维护">
            <div className="flex items-center gap-3">
              <div className="grid h-14 w-14 flex-none place-items-center rounded-2xl border border-jade/25 bg-jade/10 text-[22px] font-serif text-jade">
                {profile.name.slice(0, 1)}
              </div>
              <div className="min-w-0">
                <div className="truncate text-[16px] font-medium text-ink">{profile.name}</div>
                <div className="text-[11px] text-gold">{profile.realmName}</div>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  <Tag>{profile.source === 'demo' ? '示例角色' : '游戏导入'}</Tag>
                  <Tag tone="jade">{Object.keys(profile.skills).length} 项技能</Tag>
                </div>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <div className="panel-inset rounded-lg p-2.5">
                <div className="text-[9.5px] text-muted">修为</div>
                <div className="num mt-0.5 text-[15px] text-jade">{fmt(profile.cultivation, 0)}</div>
              </div>
              <div className="panel-inset rounded-lg p-2.5">
                <div className="text-[9.5px] text-muted">灵石</div>
                <div className="num mt-0.5 text-[15px] text-gold">{fmt(profile.stones, 0)}</div>
              </div>
              <div className="panel-inset rounded-lg p-2.5">
                <div className="text-[9.5px] text-muted">气血</div>
                <div className="num mt-0.5 text-[15px]">{fmt(profile.vitals.health, 0)}</div>
              </div>
              <div className="panel-inset rounded-lg p-2.5">
                <div className="text-[9.5px] text-muted">灵力</div>
                <div className="num mt-0.5 text-[15px]">{fmt(profile.vitals.mana, 0)}</div>
              </div>
            </div>
            <div className="mt-3">
              <InfoLine k="数据来源" v={profile.source === 'import' ? '游戏导入' : profile.source === 'demo' ? '示例数据' : '手动配置'} />
              <InfoLine k="最近更新" v={timeAgo(profile.updatedAt)} />
              <InfoLine k="行情快照" v={`${snapshots.length} 份`} />
            </div>
          </Card>

          <Card
            title="今日日程"
            subtitle={`${daily.filter((q) => q.progress >= q.target).length}/${daily.length} 已完成`}
            actions={<Link className="btn btn-sm btn-ghost" to="/data">配置</Link>}
          >
            {daily.length ? (
              <div className="dense-list">
                {daily.map((quest) => (
                  <div key={quest.id} className="py-2">
                    <div className="flex items-start justify-between gap-2 text-[11px]">
                      <span className="text-ink">{questLabel(quest)}</span>
                      <span className="num shrink-0 text-[10px] text-muted">{quest.progress}/{quest.target}</span>
                    </div>
                    <Bar className="mt-1.5" value={quest.target ? quest.progress / quest.target : 0} tone={quest.progress >= quest.target ? 'jade' : 'gold'} />
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-muted">导入角色后会显示今日/本周历练进度。</div>
            )}
          </Card>

          <Card title="数据状态" subtitle="本地计算，无后端">
            <div className="space-y-2 text-[11px]">
              <div className="flex items-center justify-between"><span className="text-muted">角色</span><span>{profile.source === 'demo' ? '示例' : '已导入'}</span></div>
              <div className="flex items-center justify-between"><span className="text-muted">价格簿</span><span>{Object.keys(allPrices).length} 项</span></div>
              <div className="flex items-center justify-between"><span className="text-muted">历史快照</span><span>{snapshots.length} 份</span></div>
              <div className="flex items-center justify-between"><span className="text-muted">行情快照</span><span>{marketCapturedAt ? dateTime(marketCapturedAt) : '—'}</span></div>
              <div className="flex items-center justify-between"><span className="text-muted">上次导入</span><span>{lastImport ? dateTime(lastImport.at) : '—'}</span></div>
            </div>
            <div className="mt-3 rounded-lg border border-gold/20 bg-gold/[0.05] p-2.5 text-[10px] leading-4 text-muted">
              <span className="text-gold">提示：</span>行情来自你主动导入的坊市快照，不是全服实时行情。快照超过 5 分钟未更新时，会暂停使用过期坊市价并提醒你手动打开坊市。
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
