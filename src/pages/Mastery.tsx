import { useMemo, useState } from 'react';
import clsx from 'clsx';
import {
  Clock3,
  Coins,
  ListChecks,
  RotateCcw,
  Search,
  Sparkles,
  Target,
} from 'lucide-react';
import { Card, EmptyState, PageHeader, Segmented, Stat, Tag } from '../components/ui';
import { GATHER_TASKS, ITEMS, RECIPES, SKILLS, SKILL_BY_ID } from '../data/seed';
import { fmt } from '../lib/format';
import { parseQualityId, QUALITY_COLOR, QUALITY_LABEL, QUALITY_ORDER, type Quality } from '../lib/items';
import {
  buildMasteryTargets,
  masteryStock,
  planMastery,
  rankMasteryTargets,
  summarizeMastery,
  type MasterySortKey,
  type MasterySourceOption,
} from '../lib/mastery';
import { formatDuration } from '../lib/upgradePlan';
import { useCatalogMap, useMarketPrices, useStore } from '../store/useStore';

type Tab = 'queue' | 'materials';
type SourceFilter = 'all' | 'craft' | 'gather';

function parsePositiveInteger(text: string): number | null {
  if (!text.trim()) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function parseOptionalNumber(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

function sourceKindLabel(option: MasterySourceOption): string {
  return option.kind === 'craft' ? '制作' : '采集';
}

function skillName(skillId: string): string {
  return SKILL_BY_ID[skillId]?.name ?? skillId;
}

export function Mastery() {
  const profile = useStore((s) => s.profiles.find((entry) => entry.id === s.activeProfileId) ?? s.profiles[0]);
  const prices = useMarketPrices();
  const settings = useStore((s) => s.settings);
  const itemMap = useCatalogMap();

  const [tab, setTab] = useState<Tab>('queue');
  const [targetPointsText, setTargetPointsText] = useState('10');
  const [budgetText, setBudgetText] = useState('');
  const [timeText, setTimeText] = useState('');
  const [capText, setCapText] = useState('');
  const [sortKey, setSortKey] = useState<MasterySortKey>('cash');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [skillFilter, setSkillFilter] = useState('all');
  const [qualityFilter, setQualityFilter] = useState<Quality[]>([...QUALITY_ORDER]);
  const [query, setQuery] = useState('');
  const [visibleCandidates, setVisibleCandidates] = useState(20);

  const summary = useMemo(() => summarizeMastery(profile.collection, profile.bestiary), [profile.collection, profile.bestiary]);
  const stock = useMemo(() => masteryStock(profile), [profile.storage, profile.inventory, profile.carried]);
  const targets = useMemo(
    () => (summary.hasCollection
      ? buildMasteryTargets({ profile, items: ITEMS, itemMap, recipes: RECIPES, tasks: GATHER_TASKS, prices, settings })
      : []),
    [summary.hasCollection, profile, itemMap, prices, settings],
  );
  const skillIds = useMemo(() => {
    const available = new Set<string>();
    targets.forEach((target) => target.options.forEach((option) => {
      if (sourceFilter === 'all' || option.kind === sourceFilter) available.add(option.skill);
    }));
    return SKILLS.filter((skill) => available.has(skill.id)).map((skill) => skill.id);
  }, [targets, sourceFilter]);
  const activeSkillFilter = skillFilter === 'all' || skillIds.includes(skillFilter) ? skillFilter : 'all';

  const filteredTargets = useMemo(() => {
    const selectedQualities = new Set(qualityFilter);
    const keyword = query.trim().toLowerCase();
    return targets
      .filter((target) => selectedQualities.has(target.quality))
      .map((target) => {
        const options = target.options.filter((option) => (
          (sourceFilter === 'all' || option.kind === sourceFilter)
          && (activeSkillFilter === 'all' || option.skill === activeSkillFilter)
        ));
        return { ...target, options };
      })
      .filter((target) => target.options.some((option) => option.available))
      .filter((target) => {
        if (!keyword) return true;
        const haystack = [
          target.name,
          target.baseName,
          target.targetId,
          ...target.options.map((option) => `${option.sourceName} ${option.skill} ${skillName(option.skill)}`),
        ].join(' ').toLowerCase();
        return haystack.includes(keyword);
      });
  }, [targets, qualityFilter, sourceFilter, activeSkillFilter, query]);

  const targetPoints = parsePositiveInteger(targetPointsText);
  const budgetParsed = parseOptionalNumber(budgetText);
  const timeParsed = parseOptionalNumber(timeText);
  const capParsed = parseOptionalNumber(capText);
  const formError = !targetPoints
    ? '请填写大于 0 的整数目标新增点数。'
    : budgetParsed === undefined
      ? '采购预算需为不小于 0 的数字，或留空表示不限。'
      : timeParsed === undefined
        ? '可用时间需为不小于 0 的数字，或留空表示不限。'
        : capParsed === undefined
          ? '每点成本上限需为不小于 0 的数字，或留空表示不限。'
          : null;

  const plan = useMemo(() => {
    if (formError || targetPoints == null) return null;
    return planMastery(filteredTargets, {
      targetPoints,
      budget: budgetParsed ?? null,
      timeLimitSec: timeParsed == null ? null : timeParsed * 3600,
      perPointCap: capParsed ?? null,
      sortKey,
    }, stock);
  }, [filteredTargets, formError, targetPoints, budgetParsed, timeParsed, capParsed, sortKey, stock]);
  const rankedTargets = useMemo(
    () => rankMasteryTargets(filteredTargets, stock, sortKey),
    [filteredTargets, stock, sortKey],
  );
  const selectedIds = useMemo(() => new Set((plan?.rows ?? []).map((row) => row.target.targetId)), [plan]);
  const visibleRanked = rankedTargets.slice(0, visibleCandidates);

  const allQualitiesSelected = qualityFilter.length === QUALITY_ORDER.length;
  const toggleQuality = (quality: Quality) => {
    setQualityFilter((previous) => (
      previous.includes(quality) ? previous.filter((entry) => entry !== quality) : [...previous, quality]
    ));
  };
  const resetConditions = () => {
    setTargetPointsText('10');
    setBudgetText('');
    setTimeText('');
    setCapText('');
    setSortKey('cash');
    setSourceFilter('all');
    setSkillFilter('all');
    setQualityFilter([...QUALITY_ORDER]);
    setQuery('');
    setVisibleCandidates(20);
  };

  const optionLabel = (option: MasterySourceOption) => (
    <>
      <Tag tone={option.kind === 'craft' ? 'jade' : 'gold'} className="mr-1">{sourceKindLabel(option)}</Tag>
      <span className="text-ink">{option.sourceName}</span>
      <span className="text-[10px] text-muted"> · {skillName(option.skill)} Lv.{option.level} · {fmt(option.actions, 0)} 次</span>
    </>
  );

  return (
    <div>
      <PageHeader
        eyebrow="MASTERY"
        title="精通助手"
        desc="从博古架的下一档收藏目标里，按当前库存和价格找更省材料、补款或时间的做法。"
        actions={<Tag tone="jade">角色快照 · 本地计算</Tag>}
      />

      <div className="grid-4">
        <Stat
          label="已获精通点"
          value={fmt(summary.earnedPoints, 0)}
          sub={`收藏 ${fmt(summary.collectionPoints, 0)} · 妖兽志 ${fmt(summary.bestiaryPoints, 0)}`}
          icon={<Sparkles size={15} />}
          tone="jade"
        />
        <Stat
          label="已分配精通点"
          value={fmt(summary.spentPoints, 0)}
          sub={`当前快照有数量记录的收藏项 ${fmt(summary.collectedEntries, 0)} 个`}
          icon={<ListChecks size={15} />}
        />
        <Stat
          label="可用精通点"
          value={fmt(summary.availablePoints, 0)}
          sub="已获 − 已分配；不自动洗点或加点"
          icon={<Target size={15} />}
          tone={summary.availablePoints > 0 ? 'gold' : 'default'}
        />
        <Stat
          label="下一档收藏目标"
          value={fmt(targets.length, 0)}
          sub={`当前筛选 ${fmt(filteredTargets.length, 0)} 个`}
          icon={<Coins size={15} />}
        />
      </div>

      {!summary.hasCollection ? (
        <div className="mt-4">
          <EmptyState
            title="当前快照没有收藏进度"
            hint="请更新到最新用户脚本，在游戏页同步一次，再回到这里。角色快照里的 collection 会提供收藏数量、已分配精通点与收藏品质数据。"
          />
        </div>
      ) : (
        <>
          <div className="mt-4">
            <Card
              title="规划条件"
              subtitle="留空表示不限。预算只限制这次要额外掏出的现金；时间不会自动折算成灵石。"
              actions={
                <button type="button" className="btn btn-sm btn-ghost" onClick={resetConditions}>
                  <RotateCcw size={12} /> 重置
                </button>
              }
            >
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <label className="block">
                  <span className="field-label">目标新增点数</span>
                  <input
                    className="input h-8 w-full text-[11px]"
                    type="number"
                    min={1}
                    step={1}
                    value={targetPointsText}
                    onChange={(event) => setTargetPointsText(event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className="field-label">采购预算（灵石）</span>
                  <input
                    className="input h-8 w-full text-[11px]"
                    type="number"
                    min={0}
                    placeholder="不限"
                    value={budgetText}
                    onChange={(event) => setBudgetText(event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className="field-label">可用时间（小时）</span>
                  <input
                    className="input h-8 w-full text-[11px]"
                    type="number"
                    min={0}
                    step="0.1"
                    placeholder="不限"
                    value={timeText}
                    onChange={(event) => setTimeText(event.target.value)}
                  />
                </label>
                <label className="block">
                  <span className="field-label">每点成本上限（灵石）</span>
                  <input
                    className="input h-8 w-full text-[11px]"
                    type="number"
                    min={0}
                    placeholder="不限"
                    value={capText}
                    onChange={(event) => setCapText(event.target.value)}
                  />
                </label>
              </div>

              <div className="mt-3 flex flex-wrap items-end gap-3">
                <div>
                  <span className="field-label">来源</span>
                  <Segmented
                    value={sourceFilter}
                    options={[
                      { value: 'all', label: '全部' },
                      { value: 'craft', label: '制作' },
                      { value: 'gather', label: '采集' },
                    ]}
                    onChange={setSourceFilter}
                  />
                </div>
                <label className="block">
                  <span className="field-label">技能 / 工作</span>
                  <select
                    className="select h-8 w-[140px] text-[11px]"
                    value={activeSkillFilter}
                    onChange={(event) => setSkillFilter(event.target.value)}
                  >
                    <option value="all">全部技能</option>
                    {skillIds.map((id) => <option key={id} value={id}>{skillName(id)}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="field-label">排序</span>
                  <select
                    className="select h-8 w-[160px] text-[11px]"
                    value={sortKey}
                    onChange={(event) => setSortKey(event.target.value as MasterySortKey)}
                  >
                    <option value="cash">每点补款最低</option>
                    <option value="cost">每点材料成本最低</option>
                    <option value="time">每点耗时最短</option>
                  </select>
                </label>
                <label className="block min-w-[210px] flex-1">
                  <span className="field-label">搜索收藏目标</span>
                  <span className="relative block">
                    <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
                    <input
                      className="input h-8 w-full pl-7 text-[11px]"
                      placeholder="物品、配方或技能名"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </span>
                </label>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <span className="field-label !mb-0">目标品质</span>
                <button
                  type="button"
                  className={clsx('chip', allQualitiesSelected && 'chip-jade')}
                  onClick={() => setQualityFilter([...QUALITY_ORDER])}
                >
                  全部
                </button>
                {QUALITY_ORDER.map((quality) => {
                  const active = qualityFilter.includes(quality);
                  return (
                    <button
                      key={quality}
                      type="button"
                      aria-pressed={active}
                      className={clsx('chip', active && 'chip-jade', !active && 'opacity-55')}
                      style={active ? { color: QUALITY_COLOR[quality], borderColor: `${QUALITY_COLOR[quality]}99` } : undefined}
                      onClick={() => toggleQuality(quality)}
                    >
                      {QUALITY_LABEL[quality]}
                    </button>
                  );
                })}
              </div>

              {formError ? (
                <div className="mt-3 rounded-lg border border-gold/35 bg-gold/[0.07] px-3 py-2 text-[10.5px] leading-5 text-gold" role="status">
                  {formError}
                </div>
              ) : null}

              <details className="mt-3 text-[10.5px] leading-5 text-muted">
                <summary className="cursor-pointer select-none text-jade">计算口径与限制</summary>
                <div className="mt-2 space-y-1.5 rounded-lg border border-line/70 bg-base/25 p-3">
                  <p>收藏积分按收藏数量档位 1 / 10 / 100 / 1,000 / 10,000 / 100,000 / 1,000,000 / 10,000,000 计算，每档基础分 1 / 1 / 2 / 3 / 5 / 8 / 12 / 18，再乘品质倍率（普通 1、罕见 2、稀有 3、史诗 4、传说 5）。妖兽志初次遇见与 5 / 20 / 50 / 100 / 300 次击杀的档位也会贡献精通点。</p>
                  <p>队列只考虑每个物品、每个品质的<strong className="text-ink">下一档</strong>收藏，不会自动连续做同一物品的多档；按每点指标逐项贪心挑选，不是全局最优组合。可用 = 收藏积分 + 妖兽志奖励 − 快照的已分配点数。</p>
                  <p>来源只估算当前角色技能已满足的制作配方和采集 / 种植 / 饲养任务。制作按配方输入与当前价格规则计算；“材料成本”是全部投入按市价计的机会成本，“补款”是库存抵扣后还要花出去的灵石（含配方自有灵石费用与设置里的每件手续费）。采集任务未计工具、种子、饲料等消耗，也不包含战斗掉落、活动、购买成品或其他随机来源。</p>
                  <p>库存按快照里的仓库、背包与携带合并抵扣；锁定、托管、在途或尚未同步的物品没有单独核对，所以实际缺口可能不同。买入成品不进收藏，制作仍需要你手动游玩，本页只做估算。</p>
                </div>
              </details>
            </Card>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <Segmented
              value={tab}
              options={[{ value: 'queue', label: '精通队列' }, { value: 'materials', label: '精通材料' }]}
              onChange={setTab}
            />
            <span className="text-[10px] text-muted">价格来自当前价格规则；制作 / 采集来源都以已同步的快照数据估算。</span>
          </div>

          {tab === 'queue' ? (
            <>
              <div className="mt-3">
                <Card
                  title="精通队列"
                  subtitle={formError
                    ? '请先填写有效的规划条件'
                    : `目标新增 ${fmt(targetPoints ?? 0, 0)} 点 · 筛选后 ${fmt(filteredTargets.length, 0)} 个可执行目标`}
                >
                  {formError ? (
                    <EmptyState title="规划条件还不完整" hint={formError} />
                  ) : !filteredTargets.length ? (
                    <EmptyState title="没有符合条件的收藏目标" hint="放宽目标品质、来源或技能筛选；也可以清空搜索词再看看。" />
                  ) : !plan || !plan.rows.length ? (
                    <EmptyState
                      title="没有找到可执行的目标"
                      hint="当前预算、可用时间或每点成本上限下没有可选项。可以放宽限制，或先清空预算 / 时间 / 每点上限。"
                    />
                  ) : (
                    <>
                      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                        <div className="panel-inset rounded-lg px-3 py-2.5">
                          <div className="text-[9.5px] text-muted">目标新增</div>
                          <div className={clsx('num mt-0.5 text-[15px] font-semibold', plan.reachedTarget ? 'text-jade' : 'text-gold')}>
                            {fmt(plan.gainedPoints, 0)} / {fmt(plan.targetPoints, 0)} 点
                          </div>
                          <div className="mt-0.5 text-[9.5px] text-muted">{plan.reachedTarget ? '已覆盖目标；最后一项可能超额' : '受预算、时间或上限限制，未达到目标'}</div>
                        </div>
                        <div className="panel-inset rounded-lg px-3 py-2.5">
                          <div className="text-[9.5px] text-muted">预计补款（灵石）</div>
                          <div className="num mt-0.5 text-[15px] font-semibold text-gold">{fmt(plan.totalCash, 0)}</div>
                          <div className="mt-0.5 text-[9.5px] text-muted">含配方固定费用与手续费</div>
                        </div>
                        <div className="panel-inset rounded-lg px-3 py-2.5">
                          <div className="text-[9.5px] text-muted">材料机会成本（灵石）</div>
                          <div className="num mt-0.5 text-[15px] font-semibold text-ink">{fmt(plan.totalFullCost, 0)}</div>
                          <div className="mt-0.5 text-[9.5px] text-muted">不因已有库存而降低</div>
                        </div>
                        <div className="panel-inset rounded-lg px-3 py-2.5">
                          <div className="flex items-center gap-1 text-[9.5px] text-muted"><Clock3 size={10} /> 预计耗时</div>
                          <div className="num mt-0.5 text-[15px] font-semibold text-ink">{formatDuration(plan.totalTimeSec)}</div>
                          <div className="mt-0.5 text-[9.5px] text-muted">顺序执行这些动作的估算值</div>
                        </div>
                      </div>

                      {!plan.reachedTarget ? (
                        <div className="mt-3 rounded-lg border border-gold/35 bg-gold/[0.07] px-3 py-2 text-[10.5px] leading-5 text-gold" role="status">
                          当前限制下只凑到 {fmt(plan.gainedPoints, 0)} / {fmt(plan.targetPoints, 0)} 点。提高预算或可用时间、放宽每点上限，或减少筛选条件后再看看；本轮每个目标只计下一档。
                        </div>
                      ) : plan.gainedPoints > plan.targetPoints ? (
                        <div className="mt-3 text-[10px] text-muted">
                          最后一项会让累计新增达到 {fmt(plan.gainedPoints, 0)} 点，超过目标 {fmt(plan.gainedPoints - plan.targetPoints, 0)} 点。
                        </div>
                      ) : null}

                      <div className="table-wrap mt-3">
                        <table className="data-table min-w-[900px]">
                          <thead>
                            <tr>
                              <th className="w-7">#</th>
                              <th>收藏目标</th>
                              <th>下一档收藏</th>
                              <th className="text-right">新增</th>
                              <th>推荐来源</th>
                              <th className="text-right" title="库存抵扣后还需额外支付的灵石（含固定费用）">补款</th>
                              <th className="text-right" title="全部输入按当前价格规则计价的机会成本">每点成本</th>
                              <th className="text-right">耗时</th>
                            </tr>
                          </thead>
                          <tbody>
                            {plan.rows.map((row, index) => (
                              <tr key={row.target.targetId}>
                                <td className="num text-muted">{index + 1}</td>
                                <td>
                                  <div className="flex items-start gap-2">
                                    <span className="mt-1.5 h-2 w-2 flex-none rounded-full" style={{ background: QUALITY_COLOR[row.target.quality] }} />
                                    <div>
                                      <div className="text-[12px]" style={{ color: QUALITY_COLOR[row.target.quality] }}>{row.target.name}</div>
                                      <div className="mt-0.5 text-[9.5px] text-muted">{QUALITY_LABEL[row.target.quality]} · {row.target.targetId}</div>
                                    </div>
                                  </div>
                                </td>
                                <td className="text-[11px] text-muted">
                                  {fmt(row.target.count, 0)} → <span className="text-ink">{fmt(row.target.nextThreshold, 0)}</span>
                                  <div className="text-[9.5px] text-muted">还差 {fmt(row.target.missing, 0)} 件</div>
                                </td>
                                <td className="num text-right text-jade">+{fmt(row.pointsGain, 0)}</td>
                                <td className="text-[11px]">{optionLabel(row.option)}</td>
                                <td className="num text-right text-gold">{fmt(row.cashCost, 0)}</td>
                                <td className="num text-right text-muted">{fmt(row.fullCost / row.pointsGain, 0)}</td>
                                <td className="num text-right text-muted">{formatDuration(row.timeSec)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </Card>
              </div>

              <div className="mt-4">
                <Card
                  title="候选排行"
                  subtitle={`${fmt(rankedTargets.length, 0)} 个技能已满足的目标 · 不受预算 / 时间 / 每点上限约束`}
                  actions={
                    <span className="text-[10px] text-muted">按当前排序 · 每个目标只列下一档</span>
                  }
                >
                  {!rankedTargets.length ? (
                    <EmptyState title="没有技能已满足的候选" hint="确认角色技能等级已达到对应配方或采集任务要求，并放宽筛选。" />
                  ) : (
                    <>
                      <div className="table-wrap">
                        <table className="data-table min-w-[900px]">
                          <thead>
                            <tr>
                              <th className="w-7">#</th>
                              <th>收藏目标</th>
                              <th>下一档</th>
                              <th className="text-right">新增</th>
                              <th>最省来源（按当前排序）</th>
                              <th className="text-right">补款 / 点</th>
                              <th className="text-right">成本 / 点</th>
                              <th className="text-right">耗时 / 点</th>
                              <th className="w-10">队列</th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleRanked.map((entry, index) => (
                              <tr key={entry.target.targetId} className={selectedIds.has(entry.target.targetId) ? 'selected' : undefined}>
                                <td className="num text-muted">{index + 1}</td>
                                <td>
                                  <div className="flex items-start gap-2">
                                    <span className="mt-1.5 h-2 w-2 flex-none rounded-full" style={{ background: QUALITY_COLOR[entry.target.quality] }} />
                                    <div>
                                      <div className="text-[12px]" style={{ color: QUALITY_COLOR[entry.target.quality] }}>{entry.target.name}</div>
                                      <div className="mt-0.5 text-[9.5px] text-muted">{entry.target.targetId}</div>
                                    </div>
                                  </div>
                                </td>
                                <td className="text-[11px] text-muted">
                                  {fmt(entry.target.count, 0)} → {fmt(entry.target.nextThreshold, 0)}
                                  <div className="text-[9.5px]">还差 {fmt(entry.target.missing, 0)}</div>
                                </td>
                                <td className="num text-right text-jade">+{fmt(entry.target.pointsGain, 0)}</td>
                                <td className="text-[11px]">{optionLabel(entry.option)}</td>
                                <td className="num text-right text-gold">{fmt(entry.cashPerPoint, 0)}</td>
                                <td className="num text-right text-muted">{fmt(entry.fullCostPerPoint, 0)}</td>
                                <td className="num text-right text-muted">{formatDuration(entry.timePerPoint)}</td>
                                <td className="text-center">{selectedIds.has(entry.target.targetId) ? <Tag tone="jade">已入队</Tag> : null}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {visibleCandidates < rankedTargets.length ? (
                        <div className="mt-3 flex justify-center">
                          <button type="button" className="btn btn-sm" onClick={() => setVisibleCandidates((count) => count + 40)}>
                            显示更多（还有 {fmt(rankedTargets.length - visibleCandidates, 0)} 个）
                          </button>
                        </div>
                      ) : null}
                    </>
                  )}
                </Card>
              </div>
            </>
          ) : (
            <div className="mt-3">
              <Card
                title="精通材料"
                subtitle="当前精通队列的全部材料需求，按仓库 + 背包 + 携带库存抵扣；不会自动采购或制作。"
              >
                {formError ? (
                  <EmptyState title="规划条件还不完整" hint={formError} />
                ) : !plan || !plan.rows.length ? (
                  <EmptyState title="当前没有可汇总的精通队列" hint="先在「精通队列」里调整条件，得到至少一个可执行目标。" />
                ) : !plan.materialNeeds.length ? (
                  <EmptyState title="这个队列不需要额外材料" hint="选中的都是采集 / 种植类目标，直接按队列顺序去做即可。" />
                ) : (
                  <>
                    <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-[10.5px] text-muted">
                      <span>补款合计：<b className="num text-gold">{fmt(plan.totalCash, 0)}</b> 灵石</span>
                      <span>其中配方固定费用与手续费：<b className="num text-ink">{fmt(plan.totalMaybeFee, 0)}</b></span>
                      <span>材料机会成本：<b className="num text-ink">{fmt(plan.totalFullCost, 0)}</b></span>
                    </div>
                    <div className="table-wrap">
                      <table className="data-table min-w-[720px]">
                        <thead>
                          <tr>
                            <th>材料</th>
                            <th className="text-right">队列需求</th>
                            <th className="text-right">现有库存</th>
                            <th className="text-right">需补</th>
                            <th className="text-right">单价</th>
                            <th className="text-right">补款小计</th>
                          </tr>
                        </thead>
                        <tbody>
                          {plan.materialNeeds.map((need) => {
                            const item = itemMap[need.itemId];
                            const quality = parseQualityId(need.itemId).quality;
                            return (
                              <tr key={need.itemId}>
                                <td>
                                  <span style={{ color: QUALITY_COLOR[quality] }}>{item?.name ?? need.itemId}</span>
                                  <div className="mt-0.5 text-[9.5px] text-muted">{need.itemId}</div>
                                </td>
                                <td className="num text-right">{fmt(need.quantity, 0)}</td>
                                <td className="num text-right text-muted">{fmt(need.have, 0)}</td>
                                <td className="num text-right text-gold">{fmt(need.buyQuantity, 0)}</td>
                                <td className="num text-right text-muted">{fmt(need.unit, 1)}</td>
                                <td className="num text-right text-gold">{fmt(need.buyCost, 0)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <p className="mt-3 text-[10px] leading-5 text-muted/80">
                      补款合计 = 库存抵扣后的材料补购 + 配方固定费用与手续费。未扣除可能被锁定、托管或在途的物品；库存不足时默认按当前价格规则从坊市补料。购买成品不计入收藏，仍然要亲手制作或采集。
                    </p>
                  </>
                )}
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
