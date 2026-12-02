import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowUpRight, RotateCcw, Search, Swords } from 'lucide-react';
import { useStore, useCatalog } from '../store/useStore';
import { combatEstimate } from '../lib/calc';
import { fmt, pct } from '../lib/format';
import { Card, InfoLine, ItemGlyph, PageHeader, SortHeader, Stat, Tag } from '../components/ui';
import { MONSTERS, SKILL_BY_ID } from '../data/seed';
import { resolveSectBlessing, sectArtsHallXpPercent } from '../lib/sect';
import { useSort } from '../lib/useSort';
import { isTradeUnreliable, usesMerchantFallback } from '../lib/prices';
import type { CombatParams } from '../types';

type CombatSort = 'name' | 'level' | 'element' | 'hp' | 'killTime' | 'dropValue' | 'profit' | 'xp';

function defaultParams(): CombatParams {
  return {
    attack: 180,
    defense: 42,
    accuracy: 38,
    evasion: 14,
    critRate: 0.12,
    critDamage: 1.5,
    skillMultiplier: 1.2,
    attackInterval: 1.4,
    potionCostPerHour: 36,
  };
}

const ELEMENT_LABEL: Record<string, string> = {
  metal: '金',
  wood: '木',
  water: '水',
  fire: '火',
  earth: '土',
  none: '无',
};

export function Combat() {
  const profile = useStore((s) => s.profiles.find((p) => p.id === s.activeProfileId) ?? s.profiles[0]);
  const prices = useStore((s) => s.prices);
  const settings = useStore((s) => s.settings);
  const sectBlessing = resolveSectBlessing(profile) ?? settings.sectBlessing ?? { type: 'none' as const, value: 0 };
  const artsHallXp = sectArtsHallXpPercent(profile);
  const items = useCatalog();
  const itemMap = useMemo(() => Object.fromEntries(items.map((i) => [i.id, i])), [items]);

  const [params, setParams] = useState<CombatParams>(defaultParams());
  const [selectedId, setSelectedId] = useState('');
  const [search, setSearch] = useState('');
  const { sortKey, sortDir, direction, toggleSort } = useSort<CombatSort>('profit', 'desc', ['name', 'element']);

  const entries = useMemo(
    () =>
      MONSTERS.map((monster) => {
        const estimate = combatEstimate(params, monster, prices, settings.priceMode, itemMap, settings.priceRules);
        if (artsHallXp) estimate.xpPerHour *= 1 + artsHallXp / 100;
        if (sectBlessing.type === 'zhanhuo') {
          const multiplier = 1 + sectBlessing.value / 100;
          estimate.dropValue *= multiplier;
          estimate.drops.forEach((drop) => {
            drop.expected *= multiplier;
            drop.subtotal *= multiplier;
          });
          estimate.profitPerHour = (estimate.stonesPerKill + estimate.dropValue - estimate.potionCost) * estimate.killsPerHour;
        }
        return { monster, estimate };
      }).sort(
        (a, b) => b.estimate.profitPerHour - a.estimate.profitPerHour,
      ),
    [params, prices, settings.priceRules, itemMap, sectBlessing, artsHallXp],
  );

  const filtered = entries
    .filter((entry) => !search || entry.monster.name.includes(search))
    .sort((a, b) => {
      if (sortKey === 'name') return a.monster.name.localeCompare(b.monster.name, 'zh-CN') * direction;
      if (sortKey === 'level') return (a.monster.level - b.monster.level) * direction;
      if (sortKey === 'element') return (ELEMENT_LABEL[a.monster.element] ?? '').localeCompare(ELEMENT_LABEL[b.monster.element] ?? '', 'zh-CN') * direction;
      if (sortKey === 'hp') return (a.monster.hp - b.monster.hp) * direction;
      if (sortKey === 'killTime') return (a.estimate.killTime - b.estimate.killTime) * direction;
      if (sortKey === 'dropValue') return (a.estimate.dropValue - b.estimate.dropValue) * direction;
      if (sortKey === 'xp') return (a.estimate.xpPerHour - b.estimate.xpPerHour) * direction;
      return (a.estimate.profitPerHour - b.estimate.profitPerHour) * direction;
    });
  const selected = filtered.find((e) => e.monster.id === selectedId) ?? filtered[0] ?? entries[0];
  const best = entries[0];
  const focusBest = () => {
    if (!best) return;
    setSearch('');
    setSelectedId(best.monster.id);
  };
  const combatSkill = SKILL_BY_ID[['metal', 'wood', 'water', 'fire', 'earth'].find((id) => (profile.skills[id] ?? 0) > 0) ?? 'fire'];

  const update = <K extends keyof CombatParams>(key: K, value: CombatParams[K]) => {
    setParams((p) => ({ ...p, [key]: value }));
  };

  const resetFromProfile = () => {
    const level = profile.skills.fire ?? 0;
    setParams({
      ...defaultParams(),
      attack: 120 + level * 4,
      defense: 24 + (profile.skills.earth ?? 0) * 2,
      accuracy: 30 + (profile.skills.metal ?? 0),
      evasion: 8 + (profile.skills.water ?? 0),
      critRate: 0.1 + (profile.skills.fire ?? 0) * 0.002,
    });
  };

  return (
    <div>
      <PageHeader
        eyebrow="COMBAT"
        title="战斗 · 狩猎"
        desc="静态估算命中、减伤、击杀时间与掉落期望；结果用于比较目标，不替代逐技能战斗模拟。"
      />

      <div className="mb-4 flex items-start gap-3 rounded-xl border border-danger/40 bg-danger/[0.08] px-4 py-3 text-danger shadow-[0_0_24px_rgba(239,68,68,0.08)]">
        <AlertTriangle size={18} className="mt-0.5 shrink-0" />
        <div>
          <div className="text-[13px] font-semibold tracking-wide">此页面数据未经验证，请勿相信</div>
          <div className="mt-0.5 text-[10.5px] leading-5 text-danger/75">战斗结果只是静态公式估算，未经过游戏实测校验，不能作为实际收益、配装或挑战首领的依据。</div>
        </div>
      </div>

      <div className="grid-4">
        <Stat label="最高净收益 / 小时" value={fmt(best?.estimate.profitPerHour ?? 0, 0)} sub={best?.monster.name ?? '暂无'} tone="jade" icon={<Swords size={15} />} onClick={focusBest} title="选中净收益最高的妖兽" />
        <Stat label="当前 DPS" value={fmt(selected?.estimate.dps ?? 0, 1)} sub={selected ? `${selected.monster.name} · 命中 ${pct(selected.estimate.hitChance, 0)}` : ''} tone="gold" />
        <Stat label="击杀耗时" value={selected ? `${selected.estimate.killTime.toFixed(1)}s` : '—'} sub={selected ? `每小时 ${fmt(selected.estimate.killsPerHour, 0)} 只` : ''} />
        <Stat label="角色战斗主修" value={combatSkill ? `${combatSkill.name} Lv.${profile.skills[combatSkill.id] ?? 0}` : '—'} sub="可在左侧手动覆盖属性" />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <Card
          title="角色战斗参数"
          subtitle="静态估算的输入；导入角色后点「按角色重置」"
          actions={<button className="btn btn-sm" onClick={resetFromProfile}><RotateCcw size={12} /> 按角色重置</button>}
        >
          <div className="grid grid-cols-2 gap-2.5">
            <label><span className="field-label">攻击</span><input className="input" type="number" value={params.attack} onChange={(e) => update('attack', Number(e.target.value))} /></label>
            <label><span className="field-label">防御</span><input className="input" type="number" value={params.defense} onChange={(e) => update('defense', Number(e.target.value))} /></label>
            <label><span className="field-label">命中</span><input className="input" type="number" value={params.accuracy} onChange={(e) => update('accuracy', Number(e.target.value))} /></label>
            <label><span className="field-label">闪避</span><input className="input" type="number" value={params.evasion} onChange={(e) => update('evasion', Number(e.target.value))} /></label>
            <label><span className="field-label">会心率 %</span><input className="input" type="number" value={Math.round(params.critRate * 100)} onChange={(e) => update('critRate', Number(e.target.value) / 100)} /></label>
            <label><span className="field-label">会心伤害 ×</span><input className="input" type="number" step="0.1" value={params.critDamage} onChange={(e) => update('critDamage', Number(e.target.value))} /></label>
            <label><span className="field-label">技能倍率</span><input className="input" type="number" step="0.05" value={params.skillMultiplier} onChange={(e) => update('skillMultiplier', Number(e.target.value))} /></label>
            <label><span className="field-label">攻击间隔 秒</span><input className="input" type="number" step="0.1" value={params.attackInterval} onChange={(e) => update('attackInterval', Number(e.target.value))} /></label>
            <label className="col-span-2"><span className="field-label">丹药 / 补给消耗 · 灵石 / 小时</span><input className="input" type="number" value={params.potionCostPerHour} onChange={(e) => update('potionCostPerHour', Number(e.target.value))} /></label>
          </div>
          <p className="mt-3 rounded-lg border border-line bg-base/30 p-2.5 text-[10px] leading-5 text-muted">
            公式：命中率 = 55% +（命中 − 敌方闪避）/100；减伤 = 防御 /（防御 + 120 + 等级 × 8）；
            DPS = 单次伤害 × 命中率 / 攻击间隔。结果用于横向比较，不包含技能循环、走位、群怪与首领机制。
          </p>
        </Card>

        {selected && (
          <div className="space-y-4">
            <Card
              title="目标结果"
              subtitle={`${selected.monster.name} · Lv.${selected.monster.level} · ${ELEMENT_LABEL[selected.monster.element]}系`}
              actions={<Tag tone="gold">{selected.monster.note ? '首领估算' : '普通妖兽'}</Tag>}
            >
              <div className="grid grid-cols-3 gap-2">
                <div className="panel-inset rounded-lg p-2.5"><div className="text-[9px] text-muted">DPS</div><div className="num text-[16px] text-jade">{fmt(selected.estimate.dps, 1)}</div></div>
                <div className="panel-inset rounded-lg p-2.5"><div className="text-[9px] text-muted">命中率</div><div className="num text-[16px]">{pct(selected.estimate.hitChance, 1)}</div></div>
                <div className="panel-inset rounded-lg p-2.5"><div className="text-[9px] text-muted">减伤</div><div className="num text-[16px]">{pct(selected.estimate.mitigation, 1)}</div></div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-x-4 border-y border-line py-2">
                <InfoLine k="击杀耗时" v={`${selected.estimate.killTime.toFixed(1)} 秒`} />
                <InfoLine k="每小时击杀" v={fmt(selected.estimate.killsPerHour, 0)} />
                <InfoLine k="妖兽灵石 / 只" v={fmt(selected.estimate.stonesPerKill, 0)} />
                <InfoLine k="掉落价值 / 只" v={fmt(selected.estimate.dropValue, 0)} tone="gold" />
                <InfoLine k="净利润 / 小时" v={fmt(selected.estimate.profitPerHour, 0)} tone={selected.estimate.profitPerHour >= 0 ? 'jade' : 'danger'} />
                <InfoLine k="经验 / 小时" v={fmt(selected.estimate.xpPerHour, 0)} />
                {artsHallXp > 0 ? <p className="mt-1 text-[9px] text-jade/80">百艺堂 +{artsHallXp}% 已计入术法经验。</p> : null}
                <InfoLine k="承受伤害 / 小时" v={fmt(selected.estimate.incomingPerHour, 0)} />
                <InfoLine k="药耗 / 小时" v={fmt(params.potionCostPerHour, 0)} />
              </div>
              {sectBlessing.type === 'zhanhuo' ? (
                <p className="mt-2 text-[9px] text-jade/80">宗门祈福 · 斩获 +{sectBlessing.value}% 已计入掉落期望（按额外掉落概率近似）。</p>
              ) : null}

              <div className="mt-3">
                <div className="text-[10px] text-muted">掉落期望</div>
                <div className="mt-1 space-y-1">
                  {selected.estimate.drops.map((drop) => (
                    <div key={drop.itemId} className="flex items-center justify-between text-[11px]">
                      <span className="flex items-center gap-1.5">
                        <ItemGlyph category={drop.item?.category ?? 'other'} name={drop.item?.name ?? drop.itemId} size="sm" />
                        <span className="text-ink">{drop.item?.name ?? drop.itemId}</span>
                      </span>
                      <span className="num flex items-center gap-1 text-muted">
                        <span>{fmt(drop.unit)}</span>
                        <span>× {drop.expected.toFixed(3)} = <span className="text-gold">{fmt(drop.subtotal, 0)}</span></span>
                        {usesMerchantFallback(prices[drop.itemId], settings.priceRules.output, settings.priceRules.missing) ? (
                          <AlertTriangle size={12} className="shrink-0 text-gold" aria-label="缺少坊市价格，使用商人收购价" />
                        ) : null}
                        {isTradeUnreliable(prices[drop.itemId]) ? (
                          <AlertTriangle size={12} className="shrink-0 text-danger" aria-label="7日成交缺失或太少" />
                        ) : null}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {selected.monster.note && <p className="mt-3 text-[10px] leading-5 text-muted">{selected.monster.note}</p>}
              <div className="mt-3 flex gap-2">
                <Link className="btn btn-sm flex-1" to="/market">查看掉落行情 <ArrowUpRight size={12} /></Link>
                <Link className="btn btn-sm flex-1" to="/crafting">补给与丹药 <ArrowUpRight size={12} /></Link>
              </div>
            </Card>

            <Card title="目标属性" subtitle="来自游戏妖兽数据；可自行校准">
              <div className="grid grid-cols-2 gap-x-4">
                <InfoLine k="气血" v={fmt(selected.monster.hp, 0)} />
                <InfoLine k="攻击" v={fmt(selected.monster.attack, 0)} />
                <InfoLine k="防御" v={fmt(selected.monster.defense, 0)} />
                <InfoLine k="闪避" v={fmt(selected.monster.evasion, 0)} />
                <InfoLine k="五行" v={ELEMENT_LABEL[selected.monster.element]} />
                <InfoLine k="经验" v={fmt(selected.monster.xp, 0)} />
              </div>
            </Card>
          </div>
        )}
      </div>

      <Card
        className="mt-4"
        title="妖兽收益对比"
        subtitle="按当前角色参数与价格簿计算；点击切换目标"
        bodyClassName="p-0"
        actions={
          <div className="relative">
            <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
            <input className="input h-7 w-[130px] pl-6 text-[11px]" placeholder="搜索妖兽" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        }
      >
        <div className="table-wrap hidden sm:block">
          <table className="data-table min-w-[760px]">
            <thead>
              <tr>
                <SortHeader label="妖兽" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortHeader label="等级" sortKey="level" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortHeader label="五行" sortKey="element" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortHeader label="气血" sortKey="hp" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                <SortHeader label="击杀耗时" sortKey="killTime" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                <SortHeader label="掉落价值" sortKey="dropValue" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                <SortHeader label="净收益 / 小时" sortKey="profit" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                <SortHeader label="经验 / 小时" sortKey="xp" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((entry) => (
                <tr key={entry.monster.id} tabIndex={0} role="button" className={selected?.monster.id === entry.monster.id ? 'selected cursor-pointer' : 'cursor-pointer'} onClick={() => setSelectedId(entry.monster.id)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(entry.monster.id); } }}>
                  <td>
                    <div className="flex items-center gap-2">
                      <span className="text-jade"><Swords size={12} /></span>
                      <span className="text-ink">{entry.monster.name}</span>
                      {entry.monster.id.startsWith('boss') && <Tag tone="gold">首领</Tag>}
                    </div>
                  </td>
                  <td className="num text-muted">{entry.monster.level}</td>
                  <td className="text-muted">{ELEMENT_LABEL[entry.monster.element]}</td>
                  <td className="num text-right text-muted">{fmt(entry.monster.hp, 0)}</td>
                  <td className="num text-right">{entry.estimate.killTime.toFixed(1)}s</td>
                  <td className="num text-right text-gold">{fmt(entry.estimate.dropValue, 0)}</td>
                  <td className={`num text-right ${entry.estimate.profitPerHour >= 0 ? 'text-jade' : 'text-danger'}`}>{fmt(entry.estimate.profitPerHour, 0)}</td>
                  <td className="num text-right text-muted">{fmt(entry.estimate.xpPerHour, 0)}</td>
                </tr>
              ))}
              {!filtered.length && <tr><td colSpan={8} className="table-empty">没有匹配的妖兽</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="max-h-[360px] divide-y divide-line overflow-y-auto sm:hidden">
          {filtered.map((entry) => (
            <div key={`m-${entry.monster.id}`} className={`flex items-center justify-between gap-3 px-3 py-2.5 ${selected?.monster.id === entry.monster.id ? 'bg-jade/[0.06]' : ''}`} onClick={() => setSelectedId(entry.monster.id)}>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[12px] text-ink">
                  <Swords size={12} className="text-jade" />
                  <span className="truncate">{entry.monster.name}</span>
                  {entry.monster.id.startsWith('boss') && <Tag tone="gold">首领</Tag>}
                </div>
                <div className="mt-0.5 text-[9.5px] text-muted">
                  Lv.{entry.monster.level} · {ELEMENT_LABEL[entry.monster.element]}系 · 击杀 {entry.estimate.killTime.toFixed(1)}s
                </div>
              </div>
              <div className="text-right">
                <div className={`num text-[13px] ${entry.estimate.profitPerHour >= 0 ? 'text-jade' : 'text-danger'}`}>{fmt(entry.estimate.profitPerHour, 0)}</div>
                <div className="text-[8.5px] text-muted">净收益 / 小时</div>
              </div>
            </div>
          ))}
          {!filtered.length && <div className="table-empty">没有匹配的妖兽</div>}
        </div>
      </Card>
    </div>
  );
}
