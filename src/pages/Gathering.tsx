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
import { useStore, useCatalogMap, useMarketPrices } from '../store/useStore';
import { marketUnitPrice, taskEconomics } from '../lib/calc';
import { adjustQualityWeights, DEFAULT_QUALITY_WEIGHTS, getGatheringBonuses, weightedCatch, type GatheringBonuses } from '../lib/bonuses';
import { fmt, pct } from '../lib/format';
import { Card, CopyText, InfoLine, ItemGlyph, MerchantPriceLegend, PageHeader, SortHeader, Stat, Tag } from '../components/ui';
import { UpgradePlanCard } from '../components/UpgradePlanCard';
import { GATHER_TASKS, SKILL_BY_ID, SKILLS } from '../data/seed';
import { QUALITY_COLOR, QUALITY_LABEL, QUALITY_ORDER } from '../lib/items';
import { isTradeUnreliable, usesMerchantFallback } from '../lib/prices';
import { resolveSectBlessing, sectArtsHallXpPercent } from '../lib/sect';
import { useSort } from '../lib/useSort';

const KIND_LABEL: Record<string, string> = {
  gather: '采集',
  fish: '垂钓',
  farm: '种植',
  husbandry: '饲养',
};

function pathLength(waypoints: unknown): number {
  if (!Array.isArray(waypoints) || waypoints.length < 4) return 0;
  let total = 0;
  for (let index = 2; index < waypoints.length; index += 2) {
    const dx = Number(waypoints[index]) - Number(waypoints[index - 2]);
    const dy = Number(waypoints[index + 1]) - Number(waypoints[index - 1]);
    if (Number.isFinite(dx) && Number.isFinite(dy)) total += Math.hypot(dx, dy);
  }
  return total;
}

type WorkTrip = {
  seconds: number;
  source: 'measured' | 'manual';
  at: number;
};

type ExtraBuffs = {
  speed: number;
  xp: number;
  quality: number;
  yieldPct: number;
};

const WORK_TRIPS_KEY = 'tianji-work-trips-v1';
const EXTRA_BUFFS_KEY = 'tianji-gather-extra-buffs-v1';
const SECT_LABELS: Record<string, string> = {
  fengnian: '丰年（采集品质）',
  qiaogong: '巧工（制作经验）',
  zhanhuo: '斩获（猎妖掉落）',
  juling: '聚灵（山门灵气）',
};

function loadExtraBuffs(): ExtraBuffs {
  try {
    const raw = JSON.parse(localStorage.getItem(EXTRA_BUFFS_KEY) || '{}') as Record<string, unknown>;
    return {
      speed: Number(raw.speed) || 0,
      xp: Number(raw.xp) || 0,
      quality: Number(raw.quality) || 0,
      yieldPct: Number(raw.yieldPct) || 0,
    };
  } catch {
    return { speed: 0, xp: 0, quality: 0, yieldPct: 0 };
  }
}

function loadWorkTrips(): Record<string, WorkTrip> {
  try {
    const raw = JSON.parse(localStorage.getItem(WORK_TRIPS_KEY) || '{}') as Record<string, unknown>;
    const result: Record<string, WorkTrip> = {};
    Object.entries(raw).forEach(([workId, value]) => {
      if (!value || typeof value !== 'object') return;
      const row = value as Record<string, unknown>;
      const seconds = Number(row.seconds);
      if (!Number.isFinite(seconds) || seconds < 0) return;
      result[workId] = {
        seconds,
        source: row.source === 'manual' ? 'manual' : 'measured',
        at: Number(row.at) || 0,
      };
    });
    return result;
  } catch {
    return {};
  }
}

function activeTripInfo(active: unknown): { seconds: number; expectedSeconds: number; nodeId: string; workId: string } | null {
  if (!active || typeof active !== 'object') return null;
  const task = active as Record<string, unknown>;
  const journey = task.journey as Record<string, unknown> | undefined;
  if (!journey || typeof journey !== 'object') return null;
  const transfer = Number(journey.transferMs ?? journey.depositMs) || 2000;
  const speedOf = (motion?: Record<string, unknown>) => Math.max(0.1, Number(motion?.speed) || 6);
  const secondsOf = (to?: Record<string, unknown>, from?: Record<string, unknown>) => {
    const toMs = (pathLength(to?.waypoints) / speedOf(to)) * 1000;
    const fromMs = (pathLength(from?.waypoints) / speedOf(from)) * 1000;
    if (!(toMs > 0) || !(fromMs > 0)) return 0;
    return Math.round((toMs + fromMs + transfer) / 100) / 10;
  };
  const spots = Array.isArray(journey.spots) ? (journey.spots as Array<Record<string, unknown>>) : [];
  const weighted = spots
    .map((row) => ({
      weight: Math.max(0.0001, Number(row.weight) || 1),
      seconds: secondsOf(row.toWarehouse as Record<string, unknown> | undefined, row.fromWarehouse as Record<string, unknown> | undefined),
    }))
    .filter((row) => row.seconds > 0);
  const nodeId = String(task.nodeId ?? '');
  const currentSpot = spots.find((row) => String(row.nodeId ?? '') === nodeId)
    ?? (journey.toWarehouse || journey.fromWarehouse ? journey : null);
  const currentSeconds = currentSpot
    ? secondsOf(currentSpot.toWarehouse as Record<string, unknown> | undefined, currentSpot.fromWarehouse as Record<string, unknown> | undefined)
    : 0;
  const totalWeight = weighted.reduce((sum, row) => sum + row.weight, 0);
  const expectedSeconds = totalWeight > 0
    ? Math.round((weighted.reduce((sum, row) => sum + row.seconds * row.weight, 0) / totalWeight) * 10) / 10
    : currentSeconds;
  if (!(expectedSeconds > 0)) return null;
  return {
    seconds: currentSeconds || expectedSeconds,
    expectedSeconds,
    nodeId,
    workId: String(task.workId ?? ''),
  };
}

type SortKey = 'name' | 'kind' | 'level' | 'profit' | 'xp' | 'rounds';

export function Gathering() {
  const profile = useStore((s) => s.profiles.find((p) => p.id === s.activeProfileId) ?? s.profiles[0]);
  const prices = useMarketPrices();
  const settings = useStore((s) => s.settings);
  const sectBlessing = resolveSectBlessing(profile) ?? settings.sectBlessing ?? { type: 'none' as const, value: 0 };
  const artsHallXp = sectArtsHallXpPercent(profile);
  const itemMap = useCatalogMap();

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
  const [manualOpen, setManualOpen] = useState(false);
  const [bagItems, setBagItems] = useState(39);
  const [workTrips, setWorkTrips] = useState<Record<string, WorkTrip>>(loadWorkTrips);
  const [extraBuffs, setExtraBuffs] = useState<ExtraBuffs>(loadExtraBuffs);
  const activeTrip = useMemo(() => activeTripInfo(profile.activeTask), [profile.activeTask]);
  const tripFor = (workId: string) => workTrips[workId]?.seconds ?? 0;

  useEffect(() => {
    try {
      localStorage.setItem(EXTRA_BUFFS_KEY, JSON.stringify(extraBuffs));
    } catch { /* ignore */ }
  }, [extraBuffs]);

  useEffect(() => {
    try {
      localStorage.setItem(WORK_TRIPS_KEY, JSON.stringify(workTrips));
    } catch { /* ignore */ }
  }, [workTrips]);

  useEffect(() => {
    if (!activeTrip || !activeTrip.workId || !(activeTrip.expectedSeconds > 0)) return;
    setWorkTrips((prev) => {
      const existing = prev[activeTrip.workId];
      if (existing && existing.source === 'manual') return prev;
      if (existing && Math.abs(existing.seconds - activeTrip.expectedSeconds) < 0.05) return prev;
      return {
        ...prev,
        [activeTrip.workId]: { seconds: activeTrip.expectedSeconds, source: 'measured', at: Date.now() },
      };
    });
  }, [activeTrip]);

  useEffect(() => {
    const next = searchParams.get('skill');
    if (next) setSkill(next);
  }, [searchParams]);

  const entries = useMemo(() => {
    return GATHER_TASKS.map((task) => {
      const level = profile.skills[task.skill] ?? 0;
      const bonuses = getGatheringBonuses(profile, task, itemMap, profile.bonuses);
      const effectiveBonuses = {
        ...bonuses,
        xpPercent: bonuses.xpPercent + extraBuffs.xp,
        qualityPercent: bonuses.qualityPercent + extraBuffs.quality + (sectBlessing.type === 'fengnian' ? sectBlessing.value : 0),
      };
      const catchStats = weightedCatch(task, level);
      const qualityWeights = adjustQualityWeights(catchStats?.qualityWeights ?? DEFAULT_QUALITY_WEIGHTS, effectiveBonuses.qualityPercent);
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
      const speed = autoCalc ? bonuses.levelSpeed + bonuses.toolSpeed + extraBuffs.speed / 100 : speedBonus;
      const xp = autoCalc ? effectiveBonuses.xpPercent / 100 : xpBonus;
      const yieldPct = autoCalc ? yieldBonus + extraBuffs.yieldPct / 100 : yieldBonus;
      const econ = taskEconomics(econTask, prices, settings.priceMode, settings.taxRate, itemMap, speed, yieldPct, costPerHour, xp, settings.priceRules, tripFor(task.id), bagItems);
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
      return { task, econ, level, bonuses: effectiveBonuses, catchStats, locked: level < task.level, priceWarning, tradeWarning };
    }).sort((a, b) => b.econ.profitPerHour - a.econ.profitPerHour);
  }, [prices, settings, itemMap, profile, speedBonus, yieldBonus, costPerHour, xpBonus, autoCalc, workTrips, bagItems, extraBuffs]);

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
    const speed = autoCalc ? selected.bonuses.levelSpeed + selected.bonuses.toolSpeed + extraBuffs.speed / 100 : speedBonus;
    const xp = autoCalc ? selected.bonuses.xpPercent / 100 : xpBonus;
    const yieldPct = autoCalc ? yieldBonus + extraBuffs.yieldPct / 100 : yieldBonus;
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
      econ: taskEconomics(econTask, prices, settings.priceMode, settings.taxRate, itemMap, speed, yieldPct, costPerHour, xp, settings.priceRules, tripFor(selected.task.id), bagItems),
    };
  }, [selected, prices, settings, itemMap, speedBonus, yieldBonus, costPerHour, xpBonus, autoCalc, workTrips, bagItems, extraBuffs]);

  const gameBonuses = profile.bonuses;

  const applyGameBonuses = () => {
    if (!gameBonuses || !selected) return;
    setSpeedBonus(((gameBonuses.levelSpeed ?? 0) + (gameBonuses.toolSpeed ?? 0)) / 100);
    setXpBonus((gameBonuses.xpPercent ?? 0) / 100);
    setAutoCalc(false);
    setManualOpen(true);
  };

  const effectiveSpeed = autoCalc && detail
    ? detail.bonuses.levelSpeed + detail.bonuses.toolSpeed + extraBuffs.speed / 100
    : speedBonus;
  const effectiveXp = autoCalc && detail ? detail.bonuses.xpPercent / 100 : xpBonus;
  const effectiveYield = autoCalc ? yieldBonus + extraBuffs.yieldPct / 100 : yieldBonus;
  const perBag = detail?.econ.itemsPerTrip || 1;
  const workSecPerBag = detail ? detail.econ.workCycle * perBag : 0;
  const tripSecPerBag = detail?.econ.tripSeconds ?? 0;
  const totalSecPerBag = workSecPerBag + tripSecPerBag;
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
        desc="按单次耗时（含仓库往返）、期望产出与当前价格估算每小时收益；等级、装备和当前增益会自动计算，也可切到手动调整。"
        actions={<Link to="/loadout" className="btn btn-sm"><ArrowUpRight size={12} /> 配装模拟</Link>}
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
            subtitle="包含采集、垂钓、种植与饲养 · 往返按工作记录，未记录的按 0 秒"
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
                          {entry.econ.tripSeconds <= 0 ? <Tag>未记往返</Tag> : null}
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
                <InfoLine k="单次耗时（含往返）" v={`${detail.econ.cycleTime.toFixed(1)} 秒`} />
                <InfoLine k="其中采集" v={`${detail.econ.workCycle.toFixed(1)} 秒`} />
                <InfoLine k="仓库往返 / 趟" v={`${detail.econ.tripSeconds.toFixed(1)} 秒`} />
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
                      <span className="text-muted/60">（{detail.bonuses.xpSource === 'buffs' ? '增益' : detail.bonuses.xpSource === 'panel' ? '面板' : '无'}）</span>
                      {artsHallXp > 0 ? <span className="text-muted/60"> · 百艺堂 +{artsHallXp}%</span> : null} ·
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
                  <button
                    className={`btn btn-sm ${autoCalc ? 'border-jade/30 text-jade' : ''}`}
                    onClick={() => {
                      if (autoCalc) setManualOpen(true);
                      setAutoCalc((value) => !value);
                    }}
                  >
                    {autoCalc ? '切到手动' : '自动计算'}
                  </button>
                </div>
              </div>

              <details className="mt-2 rounded-lg border border-line/60 bg-panel2/40 px-2.5 py-2 text-[10px]">
                <summary className="cursor-pointer text-muted">
                  额外加成（宗门祈福 / 未自动读取的 buff）
                  {extraBuffs.speed || extraBuffs.xp || extraBuffs.quality || extraBuffs.yieldPct ? (
                    <span className="ml-1 text-jade">
                      +{extraBuffs.speed}% 速度 · +{extraBuffs.xp}% 经验 · +{extraBuffs.quality}% 品质 · +{extraBuffs.yieldPct}% 产量
                    </span>
                  ) : null}
                </summary>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label>
                    <span className="field-label">速度 + %</span>
                    <input className="input h-8 text-right text-[11px]" type="number" step="0.1" value={extraBuffs.speed} onChange={(event) => setExtraBuffs((prev) => ({ ...prev, speed: Number(event.target.value) || 0 }))} />
                  </label>
                  <label>
                    <span className="field-label">经验 + %</span>
                    <input className="input h-8 text-right text-[11px]" type="number" step="0.1" value={extraBuffs.xp} onChange={(event) => setExtraBuffs((prev) => ({ ...prev, xp: Number(event.target.value) || 0 }))} />
                  </label>
                  <label>
                    <span className="field-label">品质 + %</span>
                    <input className="input h-8 text-right text-[11px]" type="number" step="0.1" value={extraBuffs.quality} onChange={(event) => setExtraBuffs((prev) => ({ ...prev, quality: Number(event.target.value) || 0 }))} />
                  </label>
                  <label>
                    <span className="field-label">产量 + %</span>
                    <input className="input h-8 text-right text-[11px]" type="number" step="0.1" value={extraBuffs.yieldPct} onChange={(event) => setExtraBuffs((prev) => ({ ...prev, yieldPct: Number(event.target.value) || 0 }))} />
                  </label>
                </div>
                <p className="mt-1 text-[9px] leading-4 text-muted/70">
                  自动计算时生效。装备强化已经计入工具速度；宗门祈福在「数据 → 计算设置」里选，其他面板外 buff 填在这里。
                </p>
                {sectBlessing.type !== 'none' ? (
                  <p className="mt-1 text-[9px] leading-4 text-jade/80">
                    宗门祈福当前：{SECT_LABELS[sectBlessing.type] ?? sectBlessing.type} +{sectBlessing.value}
                    {sectBlessing.type === 'fengnian' ? '（已计入品质）' : '（不作用于采集速度/经验）'}
                  </p>
                ) : null}
              </details>

              <details
                className="mt-2 rounded-lg border border-line/60 bg-panel2/40 px-2.5 py-2 text-[10px]"
                open={manualOpen}
                onToggle={(event) => setManualOpen(event.currentTarget.open)}
              >
                <summary className="cursor-pointer text-muted">
                  手动调整
                  <span className="ml-1 text-muted/50">（速度 / 产量 / 经验 / 成本 / 每趟份数 / 往返）</span>
                  <span className="mt-0.5 block text-[9px] text-muted/60">
                    当前：速度 +{(effectiveSpeed * 100).toFixed(1)}% · 经验 +{(effectiveXp * 100).toFixed(1)}% · 产量 +{(effectiveYield * 100).toFixed(1)}% · 成本 {fmt(costPerHour, 0)} 灵石/时 · 每趟 {bagItems} 份 · 往返 {workTrips[detail.task.id] ? `${workTrips[detail.task.id].seconds.toFixed(1)}s` : '未记录'}
                  </span>
                </summary>
                <div className="mt-2 space-y-2">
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

                  <div className="grid grid-cols-2 gap-2">
                    <label>
                      <span className="field-label">每趟仓库份数</span>
                      <input className="input h-8 text-right text-[11px]" type="number" min={1} step={1} value={bagItems} onChange={(event) => setBagItems(Math.max(1, Math.round(Number(event.target.value) || 1)))} />
                    </label>
                    <label>
                      <span className="field-label">
                        仓库往返 · 秒
                        <span className="ml-1 text-muted/60">
                          {workTrips[detail.task.id]?.source === 'manual' ? '手动' : workTrips[detail.task.id] ? '自动' : '未记录'}
                        </span>
                      </span>
                      <input
                        className="input h-8 text-right text-[11px]"
                        type="number"
                        min={0}
                        step={0.1}
                        placeholder="未记录"
                        value={workTrips[detail.task.id] ? workTrips[detail.task.id].seconds : ''}
                        onChange={(event) => {
                          const raw = event.target.value;
                          if (raw === '') {
                            setWorkTrips((prev) => {
                              const next = { ...prev };
                              delete next[detail.task.id];
                              return next;
                            });
                            return;
                          }
                          const seconds = Math.max(0, Number(raw) || 0);
                          setWorkTrips((prev) => ({
                            ...prev,
                            [detail.task.id]: { seconds, source: 'manual', at: Date.now() },
                          }));
                        }}
                      />
                    </label>
                  </div>
                  {activeTrip ? (
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[9px] text-muted">
                      {activeTrip.workId === detail.task.id ? (
                        <span>
                          当前任务实测往返 <b className="text-gold">{activeTrip.seconds.toFixed(1)}s</b>
                          {Math.abs(activeTrip.expectedSeconds - activeTrip.seconds) >= 0.05
                            ? <>（各点平均 {activeTrip.expectedSeconds.toFixed(1)}s）</>
                            : null}
                        </span>
                      ) : (
                        <span>当前任务属于其他工作，未套用它的往返</span>
                      )}
                      {activeTrip.workId === detail.task.id ? (
                        <button
                          className="btn btn-sm"
                          onClick={() => setWorkTrips((prev) => ({
                            ...prev,
                            [detail.task.id]: { seconds: activeTrip.expectedSeconds, source: 'measured', at: Date.now() },
                          }))}
                        >
                          按平均重记
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  <p className="mt-1 text-[9px] leading-4 text-muted/70">
                    往返按工作分别记录：当前导入的任务会自动记录；其他工作跑一次并同步后也会记录。没记录的工作按 0 秒计算，可手动填。
                  </p>
                </div>
              </details>

              <div className="mt-4 grid grid-cols-2 gap-x-4 border-y border-line py-2">
                <InfoLine k="产出价值 / 次" v={fmt(detail.econ.outputValue, 0)} />
                <InfoLine k="税费 / 次" v={fmt(detail.econ.tax, 0)} tone="danger" />
                <InfoLine k="净利润 / 次" v={fmt(detail.econ.profit, 0)} tone={detail.econ.profit >= 0 ? 'jade' : 'danger'} />
                <InfoLine k="利润 / 小时" v={fmt(detail.econ.profitPerHour, 0)} tone="gold" />
                <InfoLine k="经验 / 小时" v={fmt(detail.econ.xpPerHour, 0)} />
                <InfoLine k="执行次数 / 小时" v={detail.econ.expectedItemsPerHour.toFixed(1)} />
              </div>

              <div className="mt-3 rounded-lg border border-line px-2.5 py-2">
                <div className="flex items-center justify-between text-[9px] text-muted">
                  <span>工时构成 · 每 {perBag} 份</span>
                  <span className="num">{totalSecPerBag.toFixed(1)}s</span>
                </div>
                <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-line">
                  <div className="h-full bg-jade/60" style={{ width: `${detail.econ.workShare * 100}%` }} />
                  {detail.econ.tripShare > 0 ? (
                    <div className="h-full bg-gold/60" style={{ width: `${detail.econ.tripShare * 100}%` }} />
                  ) : null}
                </div>
                <div className="mt-1 flex justify-between gap-2 text-[10px]">
                  <span className="text-jade">采集 {workSecPerBag.toFixed(1)}s · {pct(detail.econ.workShare, 1)}</span>
                  <span className="text-gold">往返 {tripSecPerBag.toFixed(1)}s · {pct(detail.econ.tripShare, 1)}</span>
                </div>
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

            <UpgradePlanCard
              key={detail.task.skill}
              mode="gather"
              skillName={SKILL_BY_ID[detail.task.skill]?.name ?? detail.task.skill}
              skillLevel={profile.skills[detail.task.skill]}
              skillXp={profile.skillXp?.[detail.task.skill]}
              xpPerRun={detail.econ.xpPerRun}
              secondsPerRun={detail.econ.cycleTime}
              requiredLevel={detail.task.level}
              materialCost={detail.econ.cost}
              revenue={detail.econ.outputValue - detail.econ.tax}
              profit={detail.econ.profit}
              storage={profile.storage}
            />

            <Card title="计算说明">
              <p className="text-[10px] leading-5 text-muted">
                产出按区间平均值 × 产量加成计算；单次采集耗时 = 基础耗时 ÷ (1 + 速度加成)，再按每趟份数摊入仓库往返时间，利润/小时和经验/小时都使用含往返的耗时；单次经验 = 基础经验 × (1 + 经验加成)。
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
