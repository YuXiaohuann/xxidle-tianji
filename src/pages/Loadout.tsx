import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, RotateCcw, Wrench } from 'lucide-react';
import { useStore, useCatalog, useMarketPrices } from '../store/useStore';
import { DEFAULT_QUALITY_WEIGHTS, adjustQualityWeights, getGatheringBonuses, weightedCatch } from '../lib/bonuses';
import { taskEconomics } from '../lib/calc';
import { buildItemMap } from '../lib/catalog';
import { fmt, pct } from '../lib/format';
import { QUALITY_LABEL, QUALITY_ORDER, parseQualityId, qualityRank, type Quality } from '../lib/items';
import { GATHER_TASKS, SKILL_BY_ID } from '../data/seed';
import { Card, PageHeader, Tag } from '../components/ui';
import type { CharacterProfile, GatherTask, Item, PricePoint, Settings } from '../types';

const GATHER_SKILLS = ['mining', 'woodcutting', 'herbalism', 'fishing'] as const;
type GatherSkill = (typeof GATHER_SKILLS)[number];

interface SimRow {
  itemId: string;
  quality: Quality;
  enhance: number;
  level: number;
}

interface Entry {
  task: GatherTask;
  econ: ReturnType<typeof taskEconomics>;
  bonuses: ReturnType<typeof getGatheringBonuses>;
  level: number;
  locked: boolean;
}

const SIM_KEY = 'tianji-loadout-sim-v1';

function toolInstanceId(itemId: string, quality: Quality, enhance: number): string {
  const suffix = quality === 'ordinary' ? '' : `_q_${quality}`;
  return `${itemId}${suffix}~d100e${enhance}`;
}

function parseTool(raw: unknown): { itemId: string; quality: Quality; enhance: number } | null {
  if (typeof raw !== 'string' || !raw) return null;
  const parsed = parseQualityId(raw.split('~')[0]);
  const match = /~e(\d+)/.exec(raw) || /d\d+e(\d+)/.exec(raw);
  return { itemId: parsed.baseId, quality: parsed.quality, enhance: match ? Number(match[1]) : 0 };
}

function toolSpeed(item: Item | undefined, quality: Quality, enhance: number): number {
  const base = item?.tool?.speedBonus ?? 0;
  return base * (1 + qualityRank(quality) * 0.1) + Math.max(0, enhance) * 0.01;
}

function makeSim(profile: CharacterProfile): Record<string, SimRow> {
  const sim: Record<string, SimRow> = {};
  for (const skill of GATHER_SKILLS) {
    const current = parseTool(profile.equipment?.[skill]);
    sim[skill] = {
      itemId: current?.itemId ?? '',
      quality: current?.quality ?? 'ordinary',
      enhance: current?.enhance ?? 0,
      level: profile.skills[skill] ?? 0,
    };
  }
  return sim;
}

function loadSim(profileId: string): Record<string, SimRow> {
  try {
    const raw = JSON.parse(localStorage.getItem(`${SIM_KEY}:${profileId}`) || '{}') as Record<string, SimRow>;
    const result: Record<string, SimRow> = {};
    for (const skill of GATHER_SKILLS) {
      const row = raw[skill];
      if (!row || typeof row.itemId !== 'string') continue;
      result[skill] = {
        itemId: row.itemId,
        quality: QUALITY_ORDER.includes(row.quality) ? row.quality : 'ordinary',
        enhance: Math.max(0, Number(row.enhance) || 0),
        level: Math.max(0, Number(row.level) || 0),
      };
    }
    return result;
  } catch {
    return {};
  }
}

function computeEntries(
  profile: CharacterProfile,
  itemMap: Record<string, Item>,
  prices: Record<string, PricePoint>,
  settings: Settings,
): Entry[] {
  return GATHER_TASKS.map((task) => {
    const level = profile.skills[task.skill] ?? 0;
    const bonuses = getGatheringBonuses(profile, task, itemMap, profile.bonuses);
    const catchStats = weightedCatch(task, level);
    const qualityWeights = adjustQualityWeights(catchStats?.qualityWeights ?? DEFAULT_QUALITY_WEIGHTS, bonuses.qualityPercent);
    const econTask: GatherTask = {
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
    const speed = bonuses.levelSpeed + bonuses.toolSpeed;
    const xp = bonuses.xpPercent / 100;
    const econ = taskEconomics(econTask, prices, settings.priceMode, settings.taxRate, itemMap, speed, 0, 0, xp, settings.priceRules, 0, 39);
    return { task, econ, bonuses, level, locked: level < task.level };
  });
}

export function Loadout() {
  const profile = useStore((s) => s.profiles.find((p) => p.id === s.activeProfileId) ?? s.profiles[0]);
  const prices = useMarketPrices();
  const settings = useStore((s) => s.settings);
  const items = useCatalog();
  const itemMap = useMemo(() => buildItemMap(items), [items]);
  const [sim, setSim] = useState<Record<string, SimRow>>(() => loadSim(profile.id));
  const [skill, setSkill] = useState<GatherSkill>('mining');

  const toolsBySkill = useMemo(() => {
    const map: Record<string, Item[]> = {};
    for (const current of GATHER_SKILLS) {
      map[current] = items
        .filter((item) => item.tool?.skill === current && !/_q_/.test(item.id))
        .sort((a, b) => (a.tool?.level ?? 0) - (b.tool?.level ?? 0) || a.name.localeCompare(b.name, 'zh-CN'));
    }
    return map;
  }, [items]);

  useEffect(() => {
    setSim(loadSim(profile.id));
  }, [profile.id]);

  useEffect(() => {
    if (!Object.keys(sim).length) setSim(makeSim(profile));
  }, [profile, sim, toolsBySkill]);

  useEffect(() => {
    try {
      localStorage.setItem(`${SIM_KEY}:${profile.id}`, JSON.stringify(sim));
    } catch { /* ignore */ }
  }, [sim, profile.id]);

  const simProfile = useMemo(() => {
    const equipment: Record<string, unknown> = { ...(profile.equipment ?? {}) };
    const skills: Record<string, number> = { ...profile.skills };
    for (const current of GATHER_SKILLS) {
      const row = sim[current];
      if (!row) continue;
      if (row.itemId) equipment[current] = toolInstanceId(row.itemId, row.quality, row.enhance);
      else delete equipment[current];
      skills[current] = row.level;
    }
    return { ...profile, equipment, skills };
  }, [profile, sim]);

  const currentEntries = useMemo(() => computeEntries(profile, itemMap, prices, settings), [profile, itemMap, prices, settings]);
  const simEntries = useMemo(
    () => computeEntries(simProfile, itemMap, prices, settings),
    [simProfile, itemMap, prices, settings],
  );

  const currentBest = currentEntries
    .filter((entry) => entry.task.skill === skill && !entry.locked)
    .sort((a, b) => b.econ.profitPerHour - a.econ.profitPerHour)[0];
  const simBest = simEntries
    .filter((entry) => entry.task.skill === skill && !entry.locked)
    .sort((a, b) => b.econ.profitPerHour - a.econ.profitPerHour)[0];
  const currentById = new Map(currentEntries.map((entry) => [entry.task.id, entry]));
  const rows = simEntries
    .filter((entry) => entry.task.skill === skill)
    .sort((a, b) => Number(a.locked) - Number(b.locked) || b.econ.profitPerHour - a.econ.profitPerHour);

  const currentSkillTool = (() => {
    const parsed = parseTool(profile.equipment?.[skill]);
    if (!parsed) return null;
    const item = itemMap[parsed.itemId];
    return { ...parsed, item, speed: toolSpeed(item, parsed.quality, parsed.enhance) };
  })();
  const simRow = sim[skill];
  const simItem = simRow ? itemMap[simRow.itemId] : undefined;
  const simSpeed = simRow ? toolSpeed(simItem, simRow.quality, simRow.enhance) : 0;

  const reset = () => setSim(makeSim(profile));

  return (
    <div>
      <PageHeader
        eyebrow="LOADOUT"
        title="配装模拟"
        desc="修改工具品质、强化与技能等级，实时比较采集收益；模拟只保存在本机，不改游戏角色。"
        actions={
          <>
            <button className="btn btn-sm" onClick={reset}><RotateCcw size={12} /> 重置为当前装备</button>
            <Link to="/gathering" className="btn btn-sm"><ArrowUpRight size={12} /> 查看采集页</Link>
          </>
        }
      />

      <div className="space-y-4">
        <Card
          title="工具与技能"
          subtitle={`当前：${SKILL_BY_ID[skill]?.name ?? skill} · 修改后下方收益自动重算`}
          actions={
            <div className="flex flex-wrap gap-1.5">
              {GATHER_SKILLS.map((currentSkill) => (
                <button
                  key={currentSkill}
                  className={`btn btn-sm ${skill === currentSkill ? 'border-jade/40 text-jade' : ''}`}
                  onClick={() => setSkill(currentSkill)}
                >
                  {SKILL_BY_ID[currentSkill]?.name ?? currentSkill}
                </button>
              ))}
            </div>
          }
        >
          <div className="space-y-3">
            {GATHER_SKILLS.filter((currentSkill) => currentSkill === skill).map((currentSkill) => {
              const row = sim[currentSkill];
              const tools = toolsBySkill[currentSkill] ?? [];
              const current = parseTool(profile.equipment?.[currentSkill]);
              const currentItem = current ? itemMap[current.itemId] : undefined;
              const currentSpeed = toolSpeed(currentItem, current?.quality ?? 'ordinary', current?.enhance ?? 0);
              const selectedItem = row ? itemMap[row.itemId] : undefined;
              const selectedSpeed = row ? toolSpeed(selectedItem, row.quality, row.enhance) : 0;
              return (
                <div key={currentSkill} className="rounded-lg border border-line/70 bg-panel2/40 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-[12px] text-ink">
                        <Wrench size={12} className="text-jade" />
                        {SKILL_BY_ID[currentSkill]?.name ?? currentSkill}
                        <Tag>{selectedItem?.tool ? `+${(selectedSpeed * 100).toFixed(1)}%` : '无工具'}</Tag>
                      </div>
                      <div className="mt-0.5 text-[9px] text-muted">
                        当前：{currentItem?.tool ? `${QUALITY_LABEL[current?.quality ?? 'ordinary']}${currentItem.name} +${(currentSpeed * 100).toFixed(1)}%` : '未读取到工具'}
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 grid gap-2 md:grid-cols-[minmax(0,1.6fr)_120px_100px_80px]">
                    <label>
                      <span className="field-label">工具</span>
                      <select
                        className="select h-8 text-[10px]"
                        value={row?.itemId ?? ''}
                        onChange={(event) => setSim((prev) => ({
                          ...prev,
                          [currentSkill]: { ...(prev[currentSkill] ?? { quality: 'ordinary', enhance: 0, level: 0 }), itemId: event.target.value },
                        }))}
                      >
                        <option value="">无工具</option>
                        {tools.map((item) => (
                          <option key={item.id} value={item.id}>{item.name}（Lv.{item.tool?.level ?? 1}）</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span className="field-label">品质</span>
                      <select
                        className="select h-8 text-[10px]"
                        value={row?.quality ?? 'ordinary'}
                        onChange={(event) => setSim((prev) => ({
                          ...prev,
                          [currentSkill]: { ...(prev[currentSkill] ?? { itemId: '', enhance: 0, level: 0 }), quality: event.target.value as Quality },
                        }))}
                      >
                        {QUALITY_ORDER.map((quality) => <option key={quality} value={quality}>{QUALITY_LABEL[quality]}</option>)}
                      </select>
                    </label>
                    <label>
                      <span className="field-label">强化</span>
                      <input
                        className="input h-8 text-right text-[11px]"
                        type="number"
                        min={0}
                        max={15}
                        step={1}
                        value={row?.enhance ?? 0}
                        onChange={(event) => setSim((prev) => ({
                          ...prev,
                          [currentSkill]: { ...(prev[currentSkill] ?? { itemId: '', quality: 'ordinary', level: 0 }), enhance: Math.max(0, Math.round(Number(event.target.value) || 0)) },
                        }))}
                      />
                    </label>
                    <label>
                      <span className="field-label">等级</span>
                      <input
                        className="input h-8 text-right text-[11px]"
                        type="number"
                        min={0}
                        max={99}
                        value={row?.level ?? 0}
                        onChange={(event) => setSim((prev) => ({
                          ...prev,
                          [currentSkill]: { ...(prev[currentSkill] ?? { itemId: '', quality: 'ordinary', enhance: 0, level: 0 }), level: Math.max(0, Number(event.target.value) || 0) },
                        }))}
                      />
                    </label>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[9px] text-muted">
                    <span>
                      模拟：{selectedItem?.tool ? `${QUALITY_LABEL[row?.quality ?? 'ordinary']}${selectedItem.name}` : '无工具'}
                      {' '}基础 {(selectedItem?.tool?.speedBonus ?? 0) * 100}% · 品质 ×{(1 + qualityRank(row?.quality ?? 'ordinary') * 0.1).toFixed(1)}
                      {' '}· 强化 +{row?.enhance ?? 0}%
                    </span>
                    <span className="num text-jade">+{(selectedSpeed * 100).toFixed(1)}%</span>
                  </div>
                  {selectedItem?.tool && row && row.level < selectedItem.tool.level ? (
                    <div className="mt-0.5 text-[9px] text-danger">工具需要 {selectedItem.tool.level} 级，当前模拟等级 {row.level}，不会生效</div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-[9px] leading-4 text-muted/70">
            工具数值按游戏公式：基础速度 × 品质倍率 + 强化等级 × 1%。技能等级只影响可执行任务和等级速度；宗门祈福、百艺堂仍按当前角色自动计算。
          </p>
        </Card>

        <Card title="收益对比" subtitle="不含仓库往返；按当前价格与加成">
          <div className="grid grid-cols-3 gap-2">
            <div className="panel-inset rounded-lg p-2.5">
              <div className="text-[9px] text-muted">当前最高 / 小时</div>
              <div className="num text-[15px] text-ink">{fmt(currentBest?.econ.profitPerHour ?? 0, 0)}</div>
              <div className="truncate text-[9px] text-muted">{currentBest?.task.name ?? '无可执行'}</div>
            </div>
            <div className="panel-inset rounded-lg p-2.5">
              <div className="text-[9px] text-muted">模拟最高 / 小时</div>
              <div className="num text-[15px] text-jade">{fmt(simBest?.econ.profitPerHour ?? 0, 0)}</div>
              <div className="truncate text-[9px] text-muted">{simBest?.task.name ?? '无可执行'}</div>
            </div>
            <div className="panel-inset rounded-lg p-2.5">
              <div className="text-[9px] text-muted">变化</div>
              <div className={`num text-[15px] ${(simBest?.econ.profitPerHour ?? 0) >= (currentBest?.econ.profitPerHour ?? 0) ? 'text-jade' : 'text-danger'}`}>
                {currentBest && simBest
                  ? `${simBest.econ.profitPerHour >= currentBest.econ.profitPerHour ? '+' : ''}${pct((simBest.econ.profitPerHour - currentBest.econ.profitPerHour) / Math.max(1, currentBest.econ.profitPerHour), 1)}`
                  : '—'}
              </div>
              <div className="truncate text-[9px] text-muted">工具 {currentSkillTool ? `+${(currentSkillTool.speed * 100).toFixed(1)}%` : '无'} → +{(simSpeed * 100).toFixed(1)}%</div>
            </div>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="data-table w-full text-[10px]">
              <thead>
                <tr>
                  <th className="text-left">任务</th>
                  <th className="text-right">当前 / 小时</th>
                  <th className="text-right">模拟 / 小时</th>
                  <th className="text-right">变化</th>
                  <th className="text-right">当前耗时</th>
                  <th className="text-right">模拟耗时</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((entry) => {
                  const current = currentById.get(entry.task.id);
                  const currentProfit = current?.econ.profitPerHour ?? 0;
                  const delta = currentProfit > 0 ? (entry.econ.profitPerHour - currentProfit) / currentProfit : 0;
                  return (
                    <tr key={entry.task.id}>
                      <td>
                        <div className="flex items-center gap-1.5">
                          <span className="text-ink">{entry.task.name}</span>
                          {entry.locked ? <Tag tone="danger">未达</Tag> : null}
                        </div>
                        <div className="text-[8.5px] text-muted">{entry.task.location} · Lv.{entry.task.level}</div>
                      </td>
                      <td className="num text-right text-muted">{fmt(currentProfit, 0)}</td>
                      <td className="num text-right text-jade">{fmt(entry.econ.profitPerHour, 0)}</td>
                      <td className={`num text-right ${delta >= 0 ? 'text-jade' : 'text-danger'}`}>
                        {current ? `${delta >= 0 ? '+' : ''}${pct(delta, 1)}` : '—'}
                      </td>
                      <td className="num text-right text-muted">{current ? `${current.econ.cycleTime.toFixed(1)}s` : '—'}</td>
                      <td className="num text-right">{entry.econ.cycleTime.toFixed(1)}s</td>
                    </tr>
                  );
                })}
                {!rows.length ? (
                  <tr><td colSpan={6} className="py-6 text-center text-muted">这个技能暂无可计算任务</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <p className="mt-3 text-[9px] leading-4 text-muted/70">
            当前列是角色快照里的真实装备，模拟列是左侧配置；两者使用同一套价格、宗门祈福、百艺堂和等级速度。仓库往返未计入，换工具看相对变化即可。
          </p>
        </Card>
      </div>
    </div>
  );
}
