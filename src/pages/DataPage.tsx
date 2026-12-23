import { useEffect, useMemo, useState } from 'react';
import {
  Download,
  Database,
  Github,
  Plus,
  RefreshCcw,
  Search,
  Trash2,
  Upload,
  UserRound,
} from 'lucide-react';
import { useStore, useCatalog, useMarketNow } from '../store/useStore';
import { useUIStore } from '../store/useUIStore';
import { dateTime, fmt, timeAgo } from '../lib/format';
import { Card, EmptyState, PageHeader, Segmented, SortHeader, Tag } from '../components/ui';
import { CATEGORY_META, CATEGORY_ORDER, REALMS, SKILLS, realmName } from '../data/seed';
import { QUALITY_LABEL } from '../lib/items';
import { isMarketSnapshotStale } from '../lib/prices';
import { xpForLevel } from '../lib/skills';
import { resolveSectBlessing } from '../lib/sect';
import { useSort } from '../lib/useSort';
import type { Category, SectBlessingType } from '../types';

type PriceSort = 'name' | 'category' | 'buy' | 'sell' | 'custom' | 'source';

const SECT_BLESSINGS: Array<{ type: SectBlessingType; label: string; hint: string; unit: string }> = [
  { type: 'none', label: '未点亮 / 不计算', hint: '祈福坛当前没有生效的祝福', unit: '' },
  { type: 'fengnian', label: '丰年', hint: '采集高品质几率', unit: '%' },
  { type: 'qiaogong', label: '巧工', hint: '制作经验，不受上限', unit: '%' },
  { type: 'zhanhuo', label: '斩获', hint: '猎妖额外掉落几率', unit: '%' },
  { type: 'juling', label: '聚灵', hint: '山门灵气', unit: '点' },
];

const SECT_DEFAULTS: Record<SectBlessingType, number> = {
  none: 0,
  fengnian: 10,
  qiaogong: 3,
  zhanhuo: 10,
  juling: 0.05,
};

export function DataPage() {
  const profiles = useStore((s) => s.profiles);
  const activeProfileId = useStore((s) => s.activeProfileId);
  const setActiveProfile = useStore((s) => s.setActiveProfile);
  const updateProfile = useStore((s) => s.updateProfile);
  const renameProfile = useStore((s) => s.renameProfile);
  const deleteProfile = useStore((s) => s.deleteProfile);
  const addProfile = useStore((s) => s.addProfile);
  const prices = useStore((s) => s.prices);
  const setPrice = useStore((s) => s.setPrice);
  const settings = useStore((s) => s.settings);
  const sectBlessing = settings.sectBlessing ?? { type: 'none' as SectBlessingType, value: 0 };
  const setTaxRate = useStore((s) => s.setTaxRate);
  const setFee = useStore((s) => s.setFee);
  const setSectBlessing = useStore((s) => s.setSectBlessing);
  const setTheme = useStore((s) => s.setTheme);
  const resetAll = useStore((s) => s.resetAll);
  const clearSnapshots = useStore((s) => s.clearSnapshots);
  const snapshots = useStore((s) => s.snapshots);
  const lastImport = useStore((s) => s.lastImport);
  const marketCapturedAt = useStore((s) => s.marketCapturedAt);
  const marketNow = useMarketNow();
  const marketStale = isMarketSnapshotStale(marketCapturedAt, marketNow);
  const items = useCatalog();
  const openImport = useUIStore((s) => s.openImport);
  const pushToast = useUIStore((s) => s.pushToast);

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [newName, setNewName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 50;
  const { sortKey, sortDir, direction, toggleSort } = useSort<PriceSort>('name', 'asc', ['name', 'category', 'source']);
  useEffect(() => { setPage(0); }, [search, category, sortKey, sortDir]);
  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
  const autoSectBlessing = activeProfile ? resolveSectBlessing(activeProfile) : undefined;
  const itemMap = useMemo(() => Object.fromEntries(items.map((item) => [item.id, item])), [items]);
  const totalSkillXp = Object.values(activeProfile?.skillXp ?? {}).reduce((sum, value) => sum + (Number(value) || 0), 0);

  const filteredItems = useMemo(() => {
    return items
      .filter((item) => {
        if (category !== 'all' && item.category !== category) return false;
        if (search && !`${item.name} ${item.id}`.toLowerCase().includes(search.toLowerCase())) return false;
        return true;
      })
      .sort((a, b) => {
        const priceA = prices[a.id];
        const priceB = prices[b.id];
        if (sortKey === 'category') return (CATEGORY_META[a.category]?.name ?? '').localeCompare(CATEGORY_META[b.category]?.name ?? '', 'zh-CN') * direction;
        if (sortKey === 'buy') return ((priceA?.buy ?? 0) - (priceB?.buy ?? 0)) * direction;
        if (sortKey === 'sell') return ((priceA?.sell ?? 0) - (priceB?.sell ?? 0)) * direction;
        if (sortKey === 'custom') return ((priceA?.custom ?? 0) - (priceB?.custom ?? 0)) * direction;
        if (sortKey === 'source') return (priceA?.source ?? 'merchant').localeCompare(priceB?.source ?? 'merchant', 'zh-CN') * direction;
        return a.name.localeCompare(b.name, 'zh-CN') * direction;
      });
  }, [items, search, category, prices, sortKey, direction]);

  const pageCount = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pagedItems = filteredItems.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  const handleReset = () => {
    if (!window.confirm('确定清空所有数据？角色、价格簿和历史快照都会被删除。')) return;
    resetAll();
    pushToast({ kind: 'success', title: '已清空所有数据' });
  };

  const handleClearSnapshots = () => {
    if (!snapshots.length) {
      pushToast({ kind: 'info', title: '当前没有历史快照' });
      return;
    }
    if (!window.confirm(`确定清除全部 ${snapshots.length} 份历史快照？当前价格簿、角色和设置会保留。`)) return;
    clearSnapshots();
    pushToast({ kind: 'success', title: '历史快照已清除', message: '价格走势会从下一次导入/同步重新开始记录。' });
  };

  const handleAddProfile = () => {
    const id = addProfile(newName.trim() || undefined);
    setNewName('');
    pushToast({ kind: 'success', title: '已新建角色配置', message: '可以手动填写技能等级，或导入游戏角色。' });
    return id;
  };

  return (
    <div>
      <PageHeader
        eyebrow="DATA"
        title="数据与配置"
        desc="角色、价格簿与历史快照都保存在本机浏览器；可随时清除或重新导入。"
        actions={
          <button className="btn btn-sm btn-primary" onClick={openImport}><Upload size={12} /> 导入游戏数据</button>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-4">
          <Card title="角色配置" subtitle="多套配置，切换后所有计算会使用当前角色的技能等级" bodyClassName="p-0">
            <div className="dense-list">
              {profiles.map((profile) => {
                const active = profile.id === activeProfileId;
                return (
                  <div key={profile.id} className="flex flex-wrap items-center gap-2 px-4 py-3">
                    <div className={`grid h-9 w-9 place-items-center rounded-lg border ${active ? 'border-jade/40 bg-jade/10 text-jade' : 'border-line bg-panel2 text-muted'}`}>
                      <UserRound size={15} />
                    </div>
                    <div className="min-w-0 flex-1">
                      {renaming === profile.id ? (
                        <div className="flex items-center gap-1.5">
                          <input className="input h-7 w-[140px] text-[11px]" value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus />
                          <button
                            className="btn btn-sm btn-primary"
                            onClick={() => { renameProfile(profile.id, renameValue); setRenaming(null); }}
                          >
                            保存
                          </button>
                          <button className="btn btn-sm btn-ghost" onClick={() => setRenaming(null)}>取消</button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="text-[12.5px] text-ink">{profile.name}</span>
                          {active && <Tag tone="jade">当前</Tag>}
                          <Tag tone={profile.source === 'demo' ? 'gold' : 'default'}>{profile.source === 'demo' ? '示例' : profile.source === 'import' ? '导入' : '手动'}</Tag>
                        </div>
                      )}
                      <div className="mt-0.5 text-[10px] text-muted">
                        {profile.realmName} · 百艺 {fmt(Object.values(profile.skills).reduce((a, b) => a + (Number(b) || 0), 0), 0)} 级 · 更新于 {timeAgo(profile.updatedAt)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!active && <button className="btn btn-sm" onClick={() => setActiveProfile(profile.id)}>切换</button>}
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={() => { setRenaming(profile.id); setRenameValue(profile.name); }}
                      >
                        改名
                      </button>
                      <button
                        className="btn btn-sm btn-ghost text-danger"
                        disabled={profiles.length <= 1}
                        onClick={() => {
                          if (!window.confirm(`删除角色「${profile.name}」？`)) return;
                          deleteProfile(profile.id);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
              <input className="input h-8 w-[180px] text-[11px]" placeholder="新角色名称（可选）" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <button className="btn btn-sm" onClick={handleAddProfile}><Plus size={12} /> 新建角色</button>
              <span className="text-[10px] text-muted">新建后可在价格簿/计算页手动填入技能等级。</span>
            </div>
          </Card>

          <Card title="当前角色数值" subtitle="手动校准境界、属性和 17 项技能；导入游戏角色后会覆盖这些值">
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <label>
                <span className="field-label">境界</span>
                <select
                  className="select"
                  value={activeProfile?.realmId ?? 'ningqi'}
                  onChange={(event) => {
                    if (!activeProfile) return;
                    const realm = REALMS.find((r) => r.id === event.target.value) ?? REALMS[0];
                    updateProfile(activeProfile.id, { realmId: realm.id, stage: 1, realmName: realmName(realm.id, 1) });
                  }}
                >
                  {REALMS.map((realm) => <option key={realm.id} value={realm.id}>{realm.name}</option>)}
                </select>
              </label>
              <label>
                <span className="field-label">层数 / 期</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={13}
                  value={activeProfile?.stage ?? 1}
                  onChange={(event) => {
                    if (!activeProfile) return;
                    const stage = Math.max(1, Number(event.target.value) || 1);
                    updateProfile(activeProfile.id, { stage, realmName: realmName(activeProfile.realmId, stage) });
                  }}
                />
              </label>
              <label>
                <span className="field-label">修为</span>
                <input className="input" type="number" min={0} value={activeProfile?.cultivation ?? 0} onChange={(event) => activeProfile && updateProfile(activeProfile.id, { cultivation: Math.max(0, Number(event.target.value)) })} />
              </label>
              <label>
                <span className="field-label">灵石</span>
                <input className="input" type="number" min={0} value={activeProfile?.stones ?? 0} onChange={(event) => activeProfile && updateProfile(activeProfile.id, { stones: Math.max(0, Number(event.target.value)) })} />
              </label>
              <label>
                <span className="field-label">气血</span>
                <input className="input" type="number" min={0} value={activeProfile?.vitals.health ?? 0} onChange={(event) => activeProfile && updateProfile(activeProfile.id, { vitals: { ...activeProfile.vitals, health: Math.max(0, Number(event.target.value)) } })} />
              </label>
              <label>
                <span className="field-label">灵力</span>
                <input className="input" type="number" min={0} value={activeProfile?.vitals.mana ?? 0} onChange={(event) => activeProfile && updateProfile(activeProfile.id, { vitals: { ...activeProfile.vitals, mana: Math.max(0, Number(event.target.value)) } })} />
              </label>
              <div className="sm:col-span-2 lg:col-span-2 flex items-end">
                <div className="w-full rounded-lg border border-line bg-base/30 px-3 py-2 text-[10px] text-muted">
                  当前：{activeProfile?.realmName ?? '—'} · 百艺 {fmt(Object.values(activeProfile?.skills ?? {}).reduce((a, b) => a + (Number(b) || 0), 0), 0)} 级
                  {totalSkillXp > 0 ? ` · 累计 ${fmt(totalSkillXp, 0)} 经验` : ''}
                </div>
              </div>
            </div>

            <div className="mt-4">
              <div className="mb-2 text-[10px] text-muted">技能等级</div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3 lg:grid-cols-4">
                {SKILLS.map((skill) => (
                  <label key={skill.id} className="flex items-center gap-2">
                    <span className="h-2 w-2 flex-none rounded-full" style={{ background: skill.color }} />
                    <span className="w-[34px] flex-none text-[10.5px] text-muted">{skill.name}</span>
                    <input
                      className="input h-7 text-right text-[11px]"
                      type="number"
                      min={0}
                      max={241}
                      title={activeProfile?.skillXp?.[skill.id] ? `累计经验 ${activeProfile.skillXp[skill.id]}` : undefined}
                      value={activeProfile?.skills[skill.id] ?? 0}
                      onChange={(event) => {
                        if (!activeProfile) return;
                        const level = Math.max(0, Math.min(241, Number(event.target.value)));
                        updateProfile(activeProfile.id, {
                          skills: { ...activeProfile.skills, [skill.id]: level },
                          skillXp: { ...(activeProfile.skillXp ?? {}), [skill.id]: xpForLevel(level) },
                        });
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>

            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10px] text-muted">背包 · 导入时同步</span>
                <span className="text-[9px] text-muted/70">{Object.keys(activeProfile?.inventory ?? {}).length} 种</span>
              </div>
              {Object.keys(activeProfile?.inventory ?? {}).length ? (
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(activeProfile.inventory).slice(0, 24).map(([id, qty]) => (
                    <span key={id} className="chip">
                      {itemMap[id]?.name ?? id}
                      <span className="num text-ink">×{fmt(qty, 0)}</span>
                    </span>
                  ))}
                  {Object.keys(activeProfile.inventory).length > 24 && <span className="chip">等 {Object.keys(activeProfile.inventory).length} 种</span>}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-line px-3 py-2 text-[10px] text-muted">导入角色后显示背包物品；也可以继续使用手动价格簿。</div>
              )}
            </div>
          </Card>

          <Card
            title="价格簿"
            subtitle={`${items.length} 项物品 · 修改后立即生效`}
            bodyClassName="p-0"
            actions={
              <div className="flex gap-1.5">
                <div className="relative">
                  <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
                  <input className="input h-7 w-[120px] pl-6 text-[11px]" placeholder="搜索物品" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                <select className="select h-7 w-[88px] text-[11px]" value={category} onChange={(e) => setCategory(e.target.value as Category | 'all')}>
                  <option value="all">全部</option>
                  {CATEGORY_ORDER.map((cat) => <option key={cat} value={cat}>{CATEGORY_META[cat].name}</option>)}
                </select>
              </div>
            }
          >
            <div className="table-wrap max-h-[560px] overflow-y-auto">
              <table className="data-table min-w-[640px]">
                <thead>
                  <tr>
                    <SortHeader label="物品" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortHeader label="类别" sortKey="category" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                    <SortHeader label="卖方最低价" sortKey="buy" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="买方最高价" sortKey="sell" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="自定义价" sortKey="custom" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                    <SortHeader label="来源" sortKey="source" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  </tr>
                </thead>
                <tbody>
                  {pagedItems.map((item) => {
                    const price = prices[item.id];
                    return (
                      <tr key={item.id}>
                        <td>
                          <span className="text-ink">{item.name}</span>
                          <span className="ml-1.5 text-[9px] text-muted/70">{item.id}</span>
                          {item.quality && !item.name.startsWith(QUALITY_LABEL[item.quality as keyof typeof QUALITY_LABEL] ?? item.quality) && <span className="ml-1.5 text-[9px] text-gold">{QUALITY_LABEL[item.quality as keyof typeof QUALITY_LABEL] ?? item.quality}</span>}
                        </td>
                        <td><span style={{ color: CATEGORY_META[item.category].color }}>{CATEGORY_META[item.category].name}</span></td>
                        <td className="text-right">
                          <input className="price-edit text-jade" type="number" min={0} placeholder="—" value={price?.buy ?? ''} onChange={(e) => setPrice(item.id, { buy: e.target.value === '' ? undefined : Number(e.target.value) })} />
                        </td>
                        <td className="text-right">
                          <input className="price-edit text-gold" type="number" min={0} placeholder="—" value={price?.sell ?? ''} onChange={(e) => setPrice(item.id, { sell: e.target.value === '' ? undefined : Number(e.target.value) })} />
                        </td>
                        <td className="text-right">
                          <input className="price-edit" type="number" min={0} placeholder="—" value={price?.custom ?? ''} onChange={(e) => setPrice(item.id, { custom: e.target.value === '' ? undefined : Number(e.target.value) })} />
                        </td>
                        <td><Tag tone={price?.source === 'import' ? 'jade' : price?.source === 'manual' ? 'gold' : 'default'}>{price?.source === 'import' ? (marketStale ? '导入 · 已过期' : '导入') : price?.source === 'manual' ? '手动' : '商人'}</Tag></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between border-t border-line px-3 py-2 text-[10px] text-muted">
              <span>共 {filteredItems.length} 项 · 第 {currentPage + 1} / {pageCount} 页</span>
              <div className="flex gap-1.5">
                <button className="btn btn-sm" disabled={currentPage <= 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
                <button className="btn btn-sm" disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>下一页</button>
              </div>
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="用户脚本" subtitle="WebSocket 全量读取 · 只读不操作">
            <div className="rounded-lg border border-jade/20 bg-jade/[0.04] p-3">
              <div className="flex items-center gap-2 text-[12px] text-ink"><Database size={14} className="text-jade" /> 天机阁同步脚本</div>
              <p className="mt-1 text-[10px] leading-5 text-muted">
                安装到 Tampermonkey / Violentmonkey 后，在 xxidle 游戏中点右上角「天机阁」按钮。
                脚本会捕获角色存档与坊市行情；在游戏里手动打开一次坊市后，回到天机阁点「从游戏同步」。
              </p>
              <div className="mt-2 flex gap-2">
                <a className="btn btn-sm btn-primary" href="/xxidle-tianji.user.js" download><Download size={12} /> 下载脚本</a>
                <a className="btn btn-sm" href="/xxidle-tianji.user.js" target="_blank" rel="noreferrer">查看源码</a>
                <a className="btn btn-sm" href="https://github.com/YuXiaohuann/xxidle-tianji" target="_blank" rel="noreferrer"><Github size={12} /> GitHub</a>
              </div>
            </div>
            <div className="mt-3">
              <div className="text-[10px] text-muted">当前同步状态</div>
              <div className="mt-1.5 space-y-1 text-[11px]">
                <div className="flex justify-between"><span className="text-muted">角色</span><span>{lastImport?.character ? '已同步' : '未同步'}</span></div>
                <div className="flex justify-between"><span className="text-muted">行情</span><span>{lastImport?.marketCount ? `${lastImport.marketCount} 条` : '未同步'}</span></div>
                <div className="flex justify-between"><span className="text-muted">最近</span><span>{lastImport ? dateTime(lastImport.at) : '—'}</span></div>
                <div className="flex justify-between"><span className="text-muted">行情快照</span><span>{marketCapturedAt ? `${dateTime(marketCapturedAt)}${marketStale ? '（已过期）' : ''}` : '—'}</span></div>
                <div className="flex justify-between"><span className="text-muted">价格快照</span><span>{snapshots.length} 份</span></div>
              </div>
            </div>
            <p className="mt-3 text-[9.5px] leading-4 text-muted/70">
              脚本只在 xxidle.com 页面内读取 WebSocket 消息，不向游戏发送指令；同步通过浏览器 GM 存储桥完成，无后端。
            </p>
          </Card>

          <Card title="计算设置" subtitle="影响所有页面的估价">
            <div className="space-y-3">
              <label className="block">
                <span className="field-label">主题</span>
                <Segmented
                  value={settings.theme}
                  options={[{ value: 'dark', label: '深色' }, { value: 'light', label: '浅色' }]}
                  onChange={setTheme}
                />
              </label>
              <label className="block">
                <span className="field-label">成交税率 %</span>
                <input className="input" type="number" min={0} max={50} value={Math.round(settings.taxRate * 100)} onChange={(e) => setTaxRate(Number(e.target.value) / 100)} />
              </label>
              <label className="block">
                <span className="field-label">固定费用 · 灵石 / 次</span>
                <input className="input" type="number" min={0} value={settings.fee} onChange={(e) => setFee(Number(e.target.value))} />
              </label>
              <div className="border-t border-line/60 pt-3">
                {autoSectBlessing ? (
                  <div className="mb-2 rounded-lg border border-jade/25 bg-jade/[0.05] px-2.5 py-2 text-[10px] text-jade">
                    自动读取：{SECT_BLESSINGS.find((item) => item.type === autoSectBlessing.type)?.label ?? autoSectBlessing.type} +{autoSectBlessing.value}
                    {SECT_BLESSINGS.find((item) => item.type === autoSectBlessing.type)?.unit}
                    <span className="ml-1 text-muted/70">同步时从游戏宗门状态自动读取，优先于下面的手动值</span>
                  </div>
                ) : null}
                <label className="block">
                  <span className="field-label">{autoSectBlessing ? '宗门祈福（手动兜底）' : '宗门祈福'}</span>
                  <select
                    className="select"
                    value={sectBlessing.type}
                    onChange={(e) => {
                      const type = e.target.value as SectBlessingType;
                      setSectBlessing({ type, value: SECT_DEFAULTS[type] });
                    }}
                  >
                    {SECT_BLESSINGS.map((item) => <option key={item.type} value={item.type}>{item.label}</option>)}
                  </select>
                </label>
                {sectBlessing.type !== 'none' ? (
                  <label className="mt-2 block">
                    <span className="field-label">
                      加成 {SECT_BLESSINGS.find((item) => item.type === sectBlessing.type)?.unit}
                    </span>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      step={sectBlessing.type === 'juling' ? 0.01 : 0.1}
                      value={sectBlessing.value}
                      onChange={(e) => setSectBlessing({ ...sectBlessing, value: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </label>
                ) : null}
                <p className="mt-1.5 text-[9px] leading-4 text-muted/70">
                  {autoSectBlessing
                    ? '已自动读取当前生效祝福；下方手动值只在没有自动数据时生效。'
                    : sectBlessing.type === 'none'
                      ? '按游戏「宗门 → 祈福」面板选择当前点亮的祝福；未点亮不计算。'
                      : sectBlessing.type === 'juling'
                        ? `聚灵 +${sectBlessing.value} 点山门灵气；当前仅记录，不参与采集/制作收益估算。`
                        : `${SECT_BLESSINGS.find((item) => item.type === sectBlessing.type)?.hint} +${sectBlessing.value}${SECT_BLESSINGS.find((item) => item.type === sectBlessing.type)?.unit}。祈福坛 1 级默认：丰年 10%、巧工 3%、斩获 10%、聚灵 0.05，按面板实际值填。`}
                </p>
              </div>
            </div>
          </Card>

          <Card title="重置与快照">
            <p className="text-[10px] leading-5 text-muted">
              数据只保存在本机浏览器。清除历史快照只影响价格走势，不影响当前角色和价格簿。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button className="btn btn-sm btn-ghost text-danger" onClick={handleClearSnapshots} disabled={!snapshots.length}>
                <Trash2 size={12} /> 清除历史快照
              </button>
              <button className="btn btn-sm btn-ghost text-danger" onClick={handleReset}><RefreshCcw size={12} /> 清空所有数据</button>
            </div>
            <p className="mt-2 text-[9.5px] leading-4 text-muted/70">
              清空所有数据会删除角色、价格簿、历史快照与设置。
            </p>
          </Card>
        </div>
      </div>

      {!profiles.length && <EmptyState title="还没有角色配置" hint="导入游戏角色，或新建一套手动配置开始计算。" />}
    </div>
  );
}
