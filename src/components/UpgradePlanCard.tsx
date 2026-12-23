import { useState } from 'react';
import { Calculator, ChevronDown } from 'lucide-react';
import { fmt } from '../lib/format';
import { SKILL_MAX_LEVEL } from '../lib/skills';
import {
  currentSkillXp,
  estimateUpgrade,
  formatDuration,
  normalizeSkillLevel,
  prepareMaterials,
  type UpgradeMaterial,
} from '../lib/upgradePlan';
import { CopyText, InfoLine, ItemGlyph } from './ui';

interface UpgradePlanCardProps {
  mode: 'gather' | 'craft';
  skillName: string;
  skillLevel: number | undefined;
  skillXp?: number;
  /** 当前作品每次执行获得的经验（含已经生效的加成）。 */
  xpPerRun: number;
  /** 当前作品每次执行耗时；采集的耗时已含仓库往返摊销。 */
  secondsPerRun: number;
  /** 当前配方/任务的解锁等级；目标等级低于它时给出提醒。 */
  requiredLevel?: number;
  /** 每次执行的材料成本（采集为工具/补给成本）。 */
  materialCost: number;
  /** 每次执行的固定费用（制作配方 stones / fee）。 */
  fixedFee?: number;
  /** 每次执行的税后收益。 */
  revenue: number;
  /** 每次执行的净利润。 */
  profit: number;
  /** 装备类成品不估价。 */
  costOnly?: boolean;
  /** 每次执行的材料需求（采集传空数组）。 */
  materials?: UpgradeMaterial[];
  /** 角色当前仓库库存（profile.storage），按物品 ID 精确匹配。 */
  storage?: Record<string, number>;
}

export function UpgradePlanCard({
  mode,
  skillName,
  skillLevel,
  skillXp,
  xpPerRun,
  secondsPerRun,
  requiredLevel,
  materialCost,
  fixedFee = 0,
  revenue,
  profit,
  costOnly = false,
  materials = [],
  storage,
}: UpgradePlanCardProps) {
  const currentLevel = normalizeSkillLevel(skillLevel);
  const currentXp = currentSkillXp(currentLevel, skillXp);
  const [targetText, setTargetText] = useState(() => (
    currentLevel < SKILL_MAX_LEVEL ? String(Math.min(SKILL_MAX_LEVEL, currentLevel + 1)) : ''
  ));
  const targetValue = Number(targetText);
  const targetLevel = Number.isFinite(targetValue) ? Math.floor(targetValue) : NaN;
  const targetValid = targetLevel > currentLevel && targetLevel <= SKILL_MAX_LEVEL;
  const estimate = targetValid
    ? estimateUpgrade({ level: currentLevel, skillXp, targetLevel, xpPerRun, secondsPerRun })
    : null;
  const runs = estimate?.runs ?? null;
  const prep = runs != null && mode === 'craft' ? prepareMaterials(materials, runs, storage) : null;
  const totalCost = runs == null ? null : (materialCost + fixedFee) * runs;
  const totalRevenue = runs == null || costOnly ? null : revenue * runs;
  const totalProfit = runs == null || costOnly ? null : profit * runs;
  const runsText = runs == null ? '—' : Math.max(0, Math.round(runs)).toLocaleString('zh-CN');
  const countText = (value: number) => Math.max(0, Math.round(value)).toLocaleString('zh-CN');
  const summaryText = estimate && runs != null
    ? `${skillName} Lv.${currentLevel} → Lv.${targetLevel} · 需 ${runsText} 次 · ${formatDuration(estimate.totalSeconds ?? 0)}`
    : '输入目标等级，计算需要执行次数、仓库缺料、成本收益与预计耗时';

  let validation: string | null = null;
  if (currentLevel >= SKILL_MAX_LEVEL) validation = `已达到最高等级 Lv.${SKILL_MAX_LEVEL}。`;
  else if (!targetValid) validation = `请输入 ${currentLevel + 1}–${SKILL_MAX_LEVEL} 之间的目标等级。`;
  else if (estimate && estimate.runs == null) validation = '当前作品每次经验为 0，无法估算执行次数。';

  return (
    <details className="planner-panel panel overflow-hidden">
      <summary className="planner-summary">
        <div className="min-w-0">
          <div className="section-title flex items-center gap-1.5">
            <Calculator size={13} className="text-jade" />
            升级与备料计算
          </div>
          <div className="mt-0.5 text-[10px] text-muted">{summaryText}</div>
        </div>
        <ChevronDown size={14} className="planner-chevron" />
      </summary>

      <div className="border-t border-line p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <label className="block w-[150px]">
            <span className="field-label">{skillName} · 目标等级</span>
            <input
              className="input h-8 text-right text-[12px]"
              type="number"
              min={currentLevel + 1}
              max={SKILL_MAX_LEVEL}
              step={1}
              value={targetText}
              disabled={currentLevel >= SKILL_MAX_LEVEL}
              placeholder={currentLevel >= SKILL_MAX_LEVEL ? '已满级' : ''}
              aria-label={`${skillName}目标等级`}
              onChange={(event) => setTargetText(event.target.value)}
            />
          </label>
          <div className="text-right text-[10px] leading-4 text-muted">
            <div>当前 {skillName} <b className="text-ink">Lv.{currentLevel}</b></div>
            <div>累计经验 <span className="num">{fmt(currentXp, 0)}</span></div>
          </div>
        </div>

        {validation ? (
          <p className="mt-2 text-[10px] leading-4 text-gold">{validation}</p>
        ) : estimate ? (
          <>
            {requiredLevel != null && targetLevel < requiredLevel ? (
              <p className="mt-2 text-[10px] leading-4 text-gold">
                目标等级低于当前{mode === 'craft' ? '配方' : '任务'}的解锁等级 Lv.{requiredLevel}，达到目标前仍无法执行。
              </p>
            ) : null}

            <div className="mt-3 grid grid-cols-2 gap-x-4 border-y border-line py-2">
              <InfoLine k="还需经验" v={fmt(estimate.remainingXp, 0)} />
              <InfoLine k="每次经验" v={fmt(estimate.xpPerRun, 2)} />
              <InfoLine k="需要执行" v={`${runsText} 次`} tone="jade" />
              <InfoLine k="预计耗时" v={formatDuration(estimate.totalSeconds ?? 0)} />
            </div>

            <div className="mt-3">
              <div className="flex items-center justify-between gap-2 text-[10px] text-muted">
                <span>备料计算</span>
                {prep ? (
                  <span>{prep.shortageCount > 0 ? `${prep.shortageCount} 种原料需购买` : '仓库库存充足'}</span>
                ) : null}
              </div>
              {mode === 'gather' ? (
                <p className="mt-1 text-[10px] leading-4 text-muted/80">采集任务不消耗原料，无需备料。</p>
              ) : materials.length === 0 ? (
                <p className="mt-1 text-[10px] leading-4 text-muted/80">当前配方不消耗原料。</p>
              ) : prep ? (
                <>
                  {storage === undefined ? (
                    <p className="mt-1 text-[10px] leading-4 text-gold">未找到仓库库存快照，以下按库存 0 计算；请先从游戏同步角色。</p>
                  ) : null}
                  <div className="mt-1 divide-y divide-line/60">
                    {prep.rows.map((row) => (
                      <div key={row.itemId} className="py-1.5 first:pt-0 last:pb-0">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <ItemGlyph category={row.category ?? 'other'} name={row.name} size="sm" />
                            <CopyText text={row.name} className="truncate text-ink">{row.name}</CopyText>
                            <span className="shrink-0 text-muted">需 {countText(row.required)}</span>
                          </span>
                          <span className="num shrink-0 text-right text-muted">仓库 {countText(row.stock)}</span>
                        </div>
                        <div className="mt-0.5 flex items-center justify-between gap-2 pl-7 text-[10px]">
                          <span className={row.buy > 0 ? 'text-gold' : 'text-jade'}>
                            {row.buy > 0 ? `需购买 ${countText(row.buy)}` : '库存充足'}
                          </span>
                          <span className="num text-muted">
                            {row.buy > 0 ? `约 ${fmt(row.purchaseCost, 0)} 灵石` : '无需购买'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex items-center justify-between border-t border-line/60 pt-2 text-[10px]">
                    <span className="text-muted">缺料购买成本合计</span>
                    <span className="num text-gold">{fmt(prep.purchaseCost, 0)} 灵石</span>
                  </div>
                </>
              ) : null}
            </div>

            <div className="mt-3 grid grid-cols-2 gap-x-4 border-y border-line py-2">
              <InfoLine k={mode === 'gather' ? '工具 / 补给成本' : '总成本（含库存材料估值）'} v={fmt(totalCost ?? 0, 0)} />
              {mode === 'craft' && fixedFee * (runs ?? 0) > 0 ? (
                <InfoLine k="固定费用" v={fmt(fixedFee * (runs ?? 0), 0)} />
              ) : null}
              {costOnly ? (
                <InfoLine k="收益" v="成品不估价" />
              ) : (
                <>
                  <InfoLine k="收益（税后）" v={fmt(totalRevenue ?? 0, 0)} tone="jade" />
                  <InfoLine k="净利润" v={fmt(totalProfit ?? 0, 0)} tone={(totalProfit ?? 0) >= 0 ? 'gold' : 'danger'} />
                </>
              )}
            </div>
            <p className="mt-2 text-[9px] leading-4 text-muted/70">
              {mode === 'gather'
                ? '按当前加成与价格估算；次数为单次采集次数，耗时已含仓库往返。'
                : '按当前配方单次制作估算，与上方制作次数无关；成本按当前材料价计入全部所需材料，库存只减少需要购买的份数；收益按产出税后价估算。'}
            </p>
          </>
        ) : null}
      </div>
    </details>
  );
}
