import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, AlertTriangle, Filter, Pickaxe, Search } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useStore, useCatalog } from '../store/useStore';
import { marketUnitPrice, taskEconomics } from '../lib/calc';
import { adjustQualityWeights, DEFAULT_QUALITY_WEIGHTS, getGatheringBonuses, weightedCatch, type GatheringBonuses } from '../lib/bonuses';
import { fmt } from '../lib/format';
import { Card, CopyText, InfoLine, ItemGlyph, MerchantPriceLegend, PageHeader, SortHeader, Stat, Tag } from '../components/ui';
import { GATHER_TASKS, SKILL_BY_ID, SKILLS } from '../data/seed';
import { QUALITY_COLOR, QUALITY_LABEL, QUALITY_ORDER } from '../lib/items';
import { isTradeUnreliable, usesMerchantFallback } from '../lib/prices';
import { useSort } from '../lib/useSort';

const KIND_LABEL: Record<string, string> = {
  gather: '采集',
  fish: '垂钓',
  farm: '种植',
  husbandry: '饲养',
};

type SortKey = 'name' | 'kind' | 'level' | 'profit' | 'xp' | 'rounds';

export function Gathering() {
  const profile = useStore((s) => s.profiles.find((p) => p.id === s.activeProfileId) ?? s.profiles[0]);
  const prices = useStore((s) => s.prices);
  const settings = useStore((s) => s.settings);
  const items = useCatalog();
  const itemMap = useMemo(() => Object.fromEntries(items.map((i) => [i.id, i])), [items]);

  const [search, setSearch] = useState('');
  const [searchParams] = useSearchParams();
  const [skill, setSkill] = useState(searchParams.get('skill') ?? 'all');
  const [kind, setKind] = useState('all');
  const [runnableOnly, setRunnableOnly] = useState(false);
  const { sortKey, sortDir, direction, toggleSort } = useSort<SortKey>('profit', 'desc', ['name', 'kind']);
  const [selectedId, setSelectedId] = useState('gather_spirit_grass');
  const [speedBonus, setSpeedBonus] = useState(0);
  const [yieldBonus, setYieldBonus] = useState(0);
  const [xpBonus, setXpBonus] = useState(0);
  const [costPerHour, setCostPerHour] = useState(0);
  const [autoCalc, setAutoCalc] = useState(true);

  useEffect(() => {
    const next = searchParams.get('skill');
    if (next) setSkill(next);
  }, [searchParams]);

  const entries = useMemo(() => {
    return GATHER_TASKS.map((task) => {
      const level = profile.skills[task.skill] ?? 0;
      const bonuses = getGatheringBonuses(profile, task, itemMap, profile.bonuses);
      const catchStats = weightedCatch(task, level);
      const qualityWeights = adjustQualityWeights(catchStats?.qualityWeights ?? DEFAULT_QUALITY_WEIGHTS, bonuses.qualityPercent);
      const econTask = {
        ...task,
        ...(catchStats ? { time: catchStats.durationMs / 1000, xp: catchStats.xp } : {}),
        outputs: task.outputs.map((output) => ({
          ...output,
          qualityWeights: qualityWeights.map((quality) => ({
            ...quality,
            itemId: quality.quality === 'ordinary' ? output.itemId : `${output.itemId}_q_${quality.quality}`,
          })),
        })),
      };
      const speed = autoCalc ? bonuses.levelSpeed + bonuses.toolSpeed : speedBonus;
      const xp = autoCalc ? bonuses.xpPercent / 100 : xpBonus;
      const econ = taskEconomics(econTask, prices, settings.priceMode, settings.taxRate, itemMap, speed, yieldBonus, costPerHour, xp, settings.priceRules);
      let priceWarning = false;
      let tradeWarning = false;
      econ.outputs.forEach((output) => {
        const qualities = output.qualityWeights?.filter((quality) => quality.weight > 0)
          ?? [{ itemId: output.itemId, weight: 1 }];
        qualities.forEach((quality) => {
          const price = prices[quality.itemId];
          if (usesMerchantFallback(price, settings.priceRules.output, settings.priceRules.missing)) priceWarning = true;
          if (isTradeUnreliable(price)) tradeWarning = true;
        });
      });
      return { task, econ, level, bonuses, catchStats, locked: level < task.level, priceWarning, tradeWarning };
    }).sort((a, b) => b.econ.profitPerHour - a.econ.profitPerHour);
  }, [prices, settings, itemMap, profile, speedBonus, yieldBonus, costPerHour, xpBonus, autoCalc]);

  const filtered = entries
    .filter((entry) => {
      if (skill !== 'all' && entry.task.skill !== skill) return false;
      if (kind !== 'all' && entry.task.kind !== kind) return false;
      if (runnableOnly && entry.locked) return false;
      if (search && !`${entry.task.name} ${entry.task.location}`.includes(search)) return false;
      return true;
    })
    .sort((a, b) => {
      if (sortKey === 'name') return a.task.name.localeCompare(b.task.name, 'zh-CN') * direction;
      if (sortKey === 'kind') return (KIND_LABEL[a.task.kind] ?? '').localeCompare(KIND_LABEL[b.task.kind] ?? '', 'zh-CN') * direction;
      if (sortKey === 'level') return (a.task.level - b.task.level) * direction;
      if (sortKey === 'xp') return (a.econ.xpPerHour - b.econ.xpPerHour) * direction;
      if (sortKey === 'rounds') return (a.econ.expectedItemsPerHour - b.econ.expectedItemsPerHour) * direction;
      return (a.econ.profitPerHour - b.econ.profitPerHour) * direction;
    });
  const selected = filtered.find((e) => e.task.id === selectedId) ?? filtered[0] ?? entries.find((e) => e.task.id === selectedId) ?? entries[0];
  const detail = useMemo(() => {
    if (!selected) return null;
    const speed = autoCalc ? selected.bonuses.levelSpeed + selected.bonuses.toolSpeed : speedBonus;
    const xp = autoCalc ? selected.bonuses.xpPercent / 100 : xpBonus;
    const econTask = {
      ...selected.task,
      ...(selected.catchStats ? { time: selected.catchStats.durationMs / 1000, xp: selected.catchStats.xp } : {}),
      outputs: selected.task.outputs.map((output) => ({
        ...output,
        qualityWeights: adjustQualityWeights(selected.catchStats?.qualityWeights ?? DEFAULT_QUALITY_WEIGHTS, selected.bonuses.qualityPercent).map((quality) => ({
          ...quality,
          itemId: quality.quality === 'ordinary' ? output.itemId : `${output.itemId}_q_${quality.quality}`,
        })),
      })),
    };
    return {
      ...selected,
      econ: taskEconomics(econTask, prices, settings.priceMode, settings.taxRate, itemMap, speed, yieldBonus, costPerHour, xp, settings.priceRules),
    };
  }, [selected, prices, settings, itemMap, speedBonus, yieldBonus, costPerHour, xpBonus, autoCalc]);

  const gameBonuses = profile.bonuses;

  const applyGameBonuses = () => {
    if (!gameBonuses || !selected) return;
    setSpeedBonus(((gameBonuses.levelSpeed ?? 0) + (gameBonuses.toolSpeed ?? 0)) / 100);
    setXpBonus((gameBonuses.xpPercent ?? 0) / 100);
    setAutoCalc(false);
  };

  const effectiveSpeed = autoCalc && detail
    ? detail.bonuses.levelSpeed + detail.bonuses.toolSpeed
    : speedBonus;
  const effectiveXp = autoCalc && detail ? detail.bonuses.xpPercent / 100 : xpBonus;
  const sourceLabel = (source: GatheringBonuses['toolSource']) => (
    source === 'equipment' ? '装备' : source === 'panel' ? '面板' : '无'
  );

  const chartData = entries.slice(0, 9).map((entry) => ({
    name: entry.task.name,
    profit: Math.round(entry.econ.profitPerHour),
    xp: Math.round(entry.econ.xpPerHour),
  }));
  const runnableEntries = entries.filter((entry) => !entry.locked);
  const best = runnableEntries[0];
  const highestXpEntry = runnableEntries.reduce<(typeof runnableEntries)[number] | undefined>(
    (bestXp, entry) => (!bestXp || entry.econ.xpPerHour > bestXp.econ.xpPerHour ? entry : bestXp),
    undefined,
  );
  const focusTask = (entry: (typeof entries)[number] | undefined) => {
    if (!entry) return;
    setSelectedId(entry.task.id);
    setSearch('');
    setSkill('all');
    setKind('all');
    setRunnableOnly(false);
  };
  const available = runnableEntries.length;
  const gatherSkills = SKILLS.filter((s) => s.group === 'gather');

  return (
    <div>
      <PageHeader
        eyebrow="GATHERING"
        title="采集 · 种植 · 饲养"
        desc="按单次耗时、期望产出与当前价格估算每小时收益；等级、装备和当前增益会自动计算，也可切到手动调整。"
      />

      <div className="grid-3">
        <Stat
          label="可执行最高收益"
          value={fmt(best?.econ.profitPerHour ?? 0, 0)}
          sub={best?.task.name ?? '暂无'}
          tone="jade"
          icon={<Pickaxe size={15} />}
          onClick={() => focusTask(best)}
          title="点击选中收益最高的任务"
        />
        <Stat
          label="可执行最高经验 / 小时"
          value={fmt(highestXpEntry?.econ.xpPerHour ?? 0, 0)}
          sub={highestXpEntry?.task.name ?? '暂无'}
          onClick={() => focusTask(highestXpEntry)}
          title="点击选中经验最高的任务"
        />
        <Stat
          label="可执行任务"
          value={`${available}/${entries.length}`}
          sub="按角色技能等级 · 点击只看可执行"
          tone="gold"
          onClick={() => setRunnableOnly(true)}
          title="打开可执行任务筛选"
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(390px,0.9fr)]">
        <div className="space-y-4">
          <Card
            title="任务收益"
            subtitle="包含采集、垂钓、种植与饲养"
            bodyClassName="p-0"
            actions={
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="relative">
                  <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
                  <input className="input h-7 w-[110px] pl-6 text-[11px]" placeholder="搜索" value={search} onChange={(event) => setSearch(event.target.value)} />
                </div>
                <select className="select h-7 w-[86px] text-[11px]" value={skill} onChange={(event) => setSkill(event.target.value)}>
                  <option value="all">全部技能</option>
                  {gatherSkills.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <select className="select h-7 w-[78px] text-[11px]" value={kind} onChange={(event) => setKind(event.target.value)}>
                  <option value="all">全部类型</option>
                  <option value="gather">采集</option>
                  <option value="fish">垂钓</option>
                  <option value="farm">种植</option>
                  <option value="husbandry">饲养</option>
                </select>
                <button
                  className={`btn btn-sm ${runnableOnly ? 'border-jade/40 text-jade' : 'btn-ghost'}`}
                  onClick={() => setRunnableOnly((value) => !value)}
                  title="只显示技能等级达到要求的任务"
                >
                  <Filter size={11} /> 可执行
                </button>
              </div>
            }
          >
            <div className="table-wrap hidden max-h-[calc(100vh-300px)] overflow-y-auto sm:block">
              <table className="data-table min-w-[600px] w-full table-fixed">
                <colgroup>
                  <col className="w-[31%]" />
                  <col className="w-[8%]" />
                  <col className="w-[16%]" />
                  <col className="w-[5%]" />
                  <col className="w-[14%]" />
                  <col className="w-[14%]" />
                  <col className="w-[12%]" />
                </colgroup>
                <thead>
                  <tr>
                    <SortHeader label="任务" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortHeader label="类型" sortKey="kind" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortHeader label="技能 / 等级" sortKey="level" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <th className="px-1 text-[9px] text-muted" style={{ textAlign: 'center' }} title="产出价格提示（黄色缺价 / 红色成交不足）">⚠</th>
                    <SortHeader label="利润 / 小时" sortKey="profit" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="经验 / 小时" sortKey="xp" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="轮次 / 小时" sortKey="rounds" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((entry) => (
                    <tr key={entry.task.id} tabIndex={0} role="button" className={selected?.task.id === entry.task.id ? 'selected cursor-pointer' : 'cursor-pointer'} onClick={() => setSelectedId(entry.task.id)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(entry.task.id); } }}>
                      <td>
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="text-jade"><Pickaxe size={12} /></span>
                          <span className="truncate text-ink">{entry.task.name}</span>
                          {entry.locked && <Tag tone="danger">未达</Tag>}
                        </div>
                        <div className="ml-5 truncate text-[9px] text-muted/70">{entry.task.location}</div>
                      </td>
                      <td className="text-muted">{KIND_LABEL[entry.task.kind]}</td>
                      <td className="truncate text-muted">{SKILL_BY_ID[entry.task.skill]?.name} <span className="num">{entry.level}/{entry.task.level}</span></td>
                      <td className="px-1">
                        <div className="flex items-center justify-center gap-0.5">
                          {entry.priceWarning ? <span className="inline-flex shrink-0" title="产出中存在缺少坊市价格的物品，按商人收购价计算"><AlertTriangle size={12} className="text-gold" aria-label="产出中存在缺少坊市价格的物品，按商人收购价计算" /></span> : null}
                          {entry.tradeWarning ? <span className="inline-flex shrink-0" title="产出中存在 7 日成交缺失或太少的物品"><AlertTriangle size={12} className="text-danger" aria-label="产出中存在 7 日成交缺失或太少的物品" /></span> : null}
                        </div>
                      </td>
                      <td className="num whitespace-nowrap text-right text-jade">{fmt(entry.econ.profitPerHour, 0)}</td>
                      <td className="num whitespace-nowrap text-right text-muted">{fmt(entry.econ.xpPerHour, 0)}</td>
                      <td className="num whitespace-nowrap text-right text-muted">{entry.econ.expectedItemsPerHour.toFixed(0)}</td>
                    </tr>
                  ))}
                  {!filtered.length && <tr><td colSpan={7} className="table-empty">没有匹配的任务</td></tr>}
                </tbody>
              </table>
            </div>

            <div className="max-h-[360px] divide-y divide-line overflow-y-auto sm:hidden">
              {filtered.map((entry) => (
                <div key={`m-${entry.task.id}`} className={`flex items-center justify-between gap-3 px-3 py-2.5 ${selected?.task.id === entry.task.id ? 'bg-jade/[0.06]' : ''}`} onClick={() => setSelectedId(entry.task.id)}>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[12px] text-ink">
                      <Pickaxe size={12} className="text-jade" />
                      <span className="truncate">{entry.task.name}</span>
                      {entry.locked && <Tag tone="danger">未达</Tag>}
                    </div>
                    <div className="mt-0.5 text-[9.5px] text-muted">
                      {KIND_LABEL[entry.task.kind]} · {SKILL_BY_ID[entry.task.skill]?.name} Lv.{entry.level}/{entry.task.level} · {entry.econ.cycleTime.toFixed(0)}s
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="num flex items-center justify-end gap-1 text-[13px] text-jade">
                      {entry.priceWarning ? <AlertTriangle size={12} className="shrink-0 text-gold" aria-label="产出缺价" /> : null}
                      {entry.tradeWarning ? <AlertTriangle size={12} className="shrink-0 text-danger" aria-label="产出成交不足" /> : null}
                      {fmt(entry.econ.profitPerHour, 0)}
                    </div>
                    <div className="text-[8.5px] text-muted">利润 / 小时 · {fmt(entry.econ.xpPerHour, 0)} 经验</div>
                  </div>
                </div>
              ))}
              {!filtered.length && <div className="table-empty">没有匹配的任务</div>}
            </div>
          </Card>

          <Card title="收益对比" subtitle="前 9 个任务的每小时利润">
            <div className="h-[230px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 9 }} />
                  <YAxis tickLine={false} axisLine={false} width={46} tickFormatter={(v) => fmt(Number(v))} />
                  <Tooltip
                    contentStyle={{ background: 'rgb(var(--c-panel))', border: '1px solid rgb(var(--c-line))', borderRadius: 8, fontSize: 11 }}
                    formatter={(value: number, name: string) => [fmt(value), name === 'profit' ? '利润 / 小时' : '经验 / 小时']}
                  />
                  <Bar dataKey="profit" fill="rgb(var(--c-jade))" radius={[4, 4, 0, 0]} maxBarSize={34} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>

        {detail && (
          <div className="space-y-4">
            <Card
              title="任务计算"
              subtitle={`${detail.task.name} · ${detail.task.location}`}
              actions={<Tag tone={detail.locked ? 'danger' : 'jade'}>{detail.locked ? '等级不足' : '可执行'}</Tag>}
            >
              <div className="grid grid-cols-2 gap-x-4 border-b border-line pb-2">
                <InfoLine k="技能" v={`${SKILL_BY_ID[detail.task.skill]?.name} Lv.${detail.task.level}`} />
                <InfoLine k="类型" v={KIND_LABEL[detail.task.kind]} />
                <InfoLine k="单次耗时" v={`${detail.econ.cycleTime.toFixed(1)} 秒`} />
                <InfoLine k="单次经验" v={fmt(detail.econ.xpPerRun, 2)} />
              </div>
              <div className="mt-1 text-[9px] text-muted">
                基础：{(detail.catchStats ? detail.catchStats.durationMs / 1000 : detail.task.time).toFixed(1)} 秒 /{' '}
                {(detail.catchStats ? detail.catchStats.xp : detail.task.xp).toFixed(2)} 经验
                {detail.catchStats ? '（按鱼种权重）' : ''} · 已计入下方加成
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-jade/15 bg-jade/[0.04] px-2.5 py-2 text-[10px]">
                <span className="text-muted">
                  {autoCalc ? (
                    <>
                      自动：等级 <b className="text-jade">+{(detail.bonuses.levelSpeed * 100).toFixed(1)}%</b> ·
                      工具 <b className="text-jade">+{(detail.bonuses.toolSpeed * 100).toFixed(1)}%</b>
                      <span className="text-muted/60">（{detail.bonuses.toolName ?? sourceLabel(detail.bonuses.toolSource)}）</span> ·
                      经验 <b className="text-jade">+{detail.bonuses.xpPercent.toFixed(1)}%</b>
                      <span className="text-muted/60">（{detail.bonuses.xpSource === 'buffs' ? '增益' : detail.bonuses.xpSource === 'panel' ? '面板' : '无'}）</span> ·
                      品质 <b className="text-jade">+{detail.bonuses.qualityPercent.toFixed(1)}%</b>
                    </>
                  ) : gameBonuses ? (
                    <>
                      游戏面板：等级 <b className="text-jade">+{gameBonuses.levelSpeed}%</b> · 工具{' '}
                      <b className="text-jade">+{gameBonuses.toolSpeed}%</b> · 经验{' '}
                      <b className="text-jade">+{gameBonuses.xpPercent}%</b>
                      {gameBonuses.capturedAt ? <span className="ml-1 text-muted/60">（{new Date(gameBonuses.capturedAt).toLocaleTimeString('zh-CN', { hour12: false })}）</span> : null}
                    </>
                  ) : (
                    '打开游戏「百艺道图」并选中工作，脚本会自动读取面板加成作为兜底。'
                  )}
                </span>
                <div className="flex gap-1.5">
                  {!autoCalc && gameBonuses ? <button className="btn btn-sm border-jade/30 text-jade" onClick={applyGameBonuses}>套用面板</button> : null}
                  <button className={`btn btn-sm ${autoCalc ? 'border-jade/30 text-jade' : ''}`} onClick={() => setAutoCalc((value) => !value)}>
                    {autoCalc ? '切到手动' : '自动计算'}
                  </button>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2">
                <label>
                  <span className="field-label">速度加成 · % {autoCalc ? '（自动）' : ''}</span>
                  <input className="input h-8 text-right text-[11px] disabled:opacity-70" type="number" step="0.1" disabled={autoCalc} value={Number((effectiveSpeed * 100).toFixed(1))} onChange={(event) => setSpeedBonus(Number(event.target.value) / 100)} />
                </label>
                <label>
                  <span className="field-label">产量加成 · %</span>
                  <input className="input h-8 text-right text-[11px]" type="number" step="0.1" value={Number((yieldBonus * 100).toFixed(1))} onChange={(event) => setYieldBonus(Number(event.target.value) / 100)} />
                </label>
                <label>
                  <span className="field-label">经验加成 · % {autoCalc ? '（自动）' : ''}</span>
                  <input className="input h-8 text-right text-[11px] disabled:opacity-70" type="number" step="0.1" disabled={autoCalc} value={Number((effectiveXp * 100).toFixed(1))} onChange={(event) => setXpBonus(Number(event.target.value) / 100)} />
                </label>
                <label>
                  <span className="field-label">工具 / 补给成本 · 灵石 / 小时</span>
                  <input className="input h-8 text-right text-[11px]" type="number" value={costPerHour} onChange={(event) => setCostPerHour(Math.max(0, Number(event.target.value)))} />
                </label>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-x-4 border-y border-line py-2">
                <InfoLine k="产出价值 / 次" v={fmt(detail.econ.outputValue, 0)} />
                <InfoLine k="税费 / 次" v={fmt(detail.econ.tax, 0)} tone="danger" />
                <InfoLine k="净利润 / 次" v={fmt(detail.econ.profit, 0)} tone={detail.econ.profit >= 0 ? 'jade' : 'danger'} />
                <InfoLine k="利润 / 小时" v={fmt(detail.econ.profitPerHour, 0)} tone="gold" />
                <InfoLine k="经验 / 小时" v={fmt(detail.econ.xpPerHour, 0)} />
                <InfoLine k="执行次数 / 小时" v={detail.econ.expectedItemsPerHour.toFixed(1)} />
              </div>

              <div className="mt-3">
                <div className="flex items-center justify-between text-[10px] text-muted">
                  <span>期望产出</span>
                  <span>单价 · 产量 / 小时</span>
                </div>
                <div className="mt-1 divide-y divide-line/60">
                  {detail.econ.outputs.map((output) => {
                    const baseName = output.item?.name ?? output.itemId;
                    const qualityRows = (output.qualityWeights?.length
                      ? output.qualityWeights
                      : [{ quality: 'ordinary', weight: 1, itemId: output.itemId }]
                    )
                      .slice()
                      .sort((a, b) => QUALITY_ORDER.indexOf(a.quality as (typeof QUALITY_ORDER)[number]) - QUALITY_ORDER.indexOf(b.quality as (typeof QUALITY_ORDER)[number]))
                      .map((quality) => {
                        const itemId = quality.itemId ?? output.itemId;
                        const qualityItem = itemMap[itemId];
                        const price = marketUnitPrice(
                          prices,
                          itemId,
                          settings.priceRules.output,
                          output.item?.basePrice ?? qualityItem?.basePrice ?? 0,
                          settings.priceRules.missing,
                        );
                        const perHour = output.expected * detail.econ.expectedItemsPerHour * quality.weight;
                        return {
                          quality: quality.quality,
                          weight: quality.weight,
                          name: quality.quality === 'ordinary' ? baseName : `${QUALITY_LABEL[quality.quality as keyof typeof QUALITY_LABEL] ?? quality.quality}${baseName}`,
                          price,
                          perHour,
                          merchantFallback: usesMerchantFallback(prices[itemId], settings.priceRules.output, settings.priceRules.missing),
                          tradeWeak: isTradeUnreliable(prices[itemId]),
                        };
                      });
                    const totalPerHour = qualityRows.reduce((sum, row) => sum + row.price * row.perHour, 0);
                    return (
                      <div key={output.itemId} className="py-1.5 first:pt-0 last:pb-0">
                        <div className="flex items-center justify-between gap-2 text-[10.5px]">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <ItemGlyph category={output.item?.category ?? 'other'} name={baseName} size="sm" />
                            <CopyText text={baseName} className="text-ink">{baseName}</CopyText>
                            <span className="text-muted">× {output.expected.toFixed(2)}</span>
                          </span>
                          <span className="num shrink-0 text-gold">{fmt(totalPerHour, 0)} / 小时</span>
                        </div>
                        <div className="mt-1 space-y-0.5 pl-6">
                          <div className="grid grid-cols-[minmax(0,1fr)_76px_12px_12px_82px] items-center gap-1 text-[9px] text-muted/60">
                            <span>品质</span>
                            <span className="text-right">单价</span>
                            <span className="text-center text-gold">⚠</span>
                            <span className="text-center text-danger">⚠</span>
                            <span className="text-right">产量/h</span>
                          </div>
                          {qualityRows.map((row) => (
                            <div key={row.quality} className="grid grid-cols-[minmax(0,1fr)_76px_12px_12px_82px] items-center gap-1 text-[10px]" title={`出现概率 ${(row.weight * 100).toFixed(3)}%`}>
                              <CopyText text={row.name} style={{ color: QUALITY_COLOR[row.quality as keyof typeof QUALITY_COLOR] }}>{row.name}</CopyText>
                              <span className="num text-right text-muted">{fmt(row.price, 0)}</span>
                              <span className="flex justify-center">
                                {row.merchantFallback ? <AlertTriangle size={10} className="text-gold" aria-label="缺少坊市价格，使用商人回收价" /> : null}
                              </span>
                              <span className="flex justify-center">
                                {row.tradeWeak ? <AlertTriangle size={10} className="text-danger" aria-label="7日成交缺失或太少，仅供参考" /> : null}
                              </span>
                              <span className="num text-right text-jade">{fmt(row.perHour, 2)}/h</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-2">
                  <MerchantPriceLegend />
                </div>
              </div>

              {detail.task.note && <p className="mt-3 text-[10px] leading-4 text-muted">{detail.task.note}</p>}
              <div className="mt-3 flex gap-2">
                <Link className="btn btn-sm flex-1" to="/market">查看产出行情 <ArrowUpRight size={12} /></Link>
                <button className="btn btn-sm flex-1" onClick={() => { setSpeedBonus(0); setYieldBonus(0); setXpBonus(0); setCostPerHour(0); setAutoCalc(true); }}>重置加成</button>
              </div>
            </Card>

            <Card title="计算说明">
              <p className="text-[10px] leading-5 text-muted">
                产出按区间平均值 × 产量加成计算；单次耗时 = 基础耗时 ÷ (1 + 速度加成)；单次经验 = 基础经验 × (1 + 经验加成)。
                税费从产出价值中扣除，工具成本按每小时折算。游戏面板里的“约 2.6 秒 / 经验 +2.82”就是基础 3 秒、2 经验叠加等级/工具/经验加成后的结果。
                游戏内的天气、地力、稀有产出与工具耐久没有自动纳入，建议把它们折算进「产量加成」或「成本」。
              </p>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
