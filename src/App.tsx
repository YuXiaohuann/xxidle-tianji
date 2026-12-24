import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { BrowserRouter, Link, NavLink, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  Database,
  FlaskConical,
  Github,
  LayoutDashboard,
  Menu,
  Moon,
  Pickaxe,
  Puzzle,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  TrendingUp,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import { useMarketNow, useStore } from './store/useStore';
import { useUIStore } from './store/useUIStore';
import { parseSnapshot } from './lib/importer';
import { isMarketSnapshotStale } from './lib/prices';
import { dateTime } from './lib/format';
import { Toasts } from './components/Toasts';
import { ImportDialog } from './components/ImportDialog';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PriceSettingsPanel } from './components/ui';
const Overview = lazy(() => import('./pages/Overview').then((module) => ({ default: module.Overview })));
const Market = lazy(() => import('./pages/Market').then((module) => ({ default: module.Market })));
const Crafting = lazy(() => import('./pages/Crafting').then((module) => ({ default: module.Crafting })));
const Gathering = lazy(() => import('./pages/Gathering').then((module) => ({ default: module.Gathering })));
const Mastery = lazy(() => import('./pages/Mastery').then((module) => ({ default: module.Mastery })));
const Loadout = lazy(() => import('./pages/Loadout').then((module) => ({ default: module.Loadout })));
const DataPage = lazy(() => import('./pages/DataPage').then((module) => ({ default: module.DataPage })));
import { DAO_GROUPS, SKILL_BY_ID } from './data/seed';
import { BRIDGE_PROTOCOL, SCRIPT_VERSION, SITE_URL, SITE_VERSION } from './version';

const NAV = [
  { to: '/', label: '总览', icon: LayoutDashboard, desc: '角色与收益概览' },
  { to: '/market', label: '行情', icon: TrendingUp, desc: '坊市价格与利润' },
  { to: '/crafting', label: '制作', icon: FlaskConical, desc: '丹膳器符利润' },
  { to: '/gathering', label: '采集', icon: Pickaxe, desc: '采集种植饲养收益' },
  { to: '/mastery', label: '精通', icon: Sparkles, desc: '收藏目标与精通点规划' },
  { to: '/loadout', label: '配装', icon: Wrench, desc: '工具与收益模拟' },
  { to: '/data', label: '数据', icon: Database, desc: '导入与价格簿' },
];

const seenImportIds = new Set<string>();
const SCRIPT_UPDATE_DISMISS_KEY = 'tianji-script-update-dismissed';
const SITE_DESCRIPTION = '修仙世界（xxidle）辅助计算站：坊市行情与利润排行、制作/采集收益、角色存档导入和本地价格历史。所有计算在浏览器本地完成，免费使用。';
const SITE_TITLE_SUFFIX = ' · 天机阁 · 修仙世界辅助计算站';
const BASENAME = import.meta.env.BASE_URL.replace(/\/$/, '') || '/';

function versionParts(value: string): number[] {
  return String(value)
    .replace(/^v/i, '')
    .split('.')
    .map((part) => Number(part.replace(/[^\d].*$/, '')) || 0);
}

function isOlderVersion(installed: string, latest: string): boolean {
  const a = versionParts(installed);
  const b = versionParts(latest);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left < right;
  }
  return false;
}

function probeScriptVersion(): Promise<{ version: string; protocol?: number } | null> {
  return new Promise((resolve) => {
    const id = `probe-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;
    const finish = (value: { version: string; protocol?: number } | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      document.removeEventListener('tianji-sync-response', onResponse);
      resolve(value);
    };
    const onResponse = (event: Event) => {
      const raw = (event as CustomEvent<string>).detail;
      if (typeof raw !== 'string') return;
      let reply: { source?: string; id?: string; version?: unknown; protocol?: unknown };
      try {
        reply = JSON.parse(raw);
      } catch {
        return;
      }
      if (reply.source !== 'tianji-script' || reply.id !== id) return;
      finish({
        version: String(reply.version ?? ''),
        protocol: typeof reply.protocol === 'number' ? reply.protocol : undefined,
      });
    };
    document.addEventListener('tianji-sync-response', onResponse);
    const timer = window.setTimeout(() => finish(null), 1600);
    document.dispatchEvent(new CustomEvent('tianji-sync-request', {
      detail: JSON.stringify({ source: 'tianji-site', action: 'probe', id }),
    }));
  });
}

function requestSiteBridge(): Promise<{ snapshot: unknown; capturedAt?: number }> {
  return new Promise((resolve, reject) => {
    const id = `site-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const detail = JSON.stringify({ source: 'tianji-site', action: 'read', id });

    // 通知游戏页用户脚本提示手动打开一次坊市；脚本不会代点游戏 UI。
    document.dispatchEvent(new CustomEvent('tianji-refresh-request', {
      detail: JSON.stringify({ source: 'tianji-site', id: `refresh-${id}` }),
    }));

    const begin = () => {
      let settled = false;
      let retry = 0;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        window.clearInterval(retry);
        document.removeEventListener('tianji-sync-response', onResponse);
      };
      const fail = (message: string) => {
        cleanup();
        reject(new Error(message));
      };
      const onResponse = (event: Event) => {
        const raw = (event as CustomEvent<string>).detail;
        if (typeof raw !== 'string') return;
        let reply: { source?: string; id?: string; snapshot?: unknown; capturedAt?: number; error?: string; ready?: boolean; protocol?: number };
        try {
          reply = JSON.parse(raw);
        } catch {
          return;
        }
        if (reply.source !== 'tianji-script' || reply.id !== id) return;
        if (reply.error === 'noSnapshot') {
          fail('游戏页还没有角色快照，请刷新游戏并等待左上角提示读取成功。');
          return;
        }
        if (reply.error) {
          fail(reply.error);
          return;
        }
        if (typeof reply.protocol === 'number' && reply.protocol !== BRIDGE_PROTOCOL) {
          fail('用户脚本桥接协议不兼容，请更新一次用户脚本。');
          return;
        }
        if (!reply.snapshot) {
          fail('没有收到角色快照。');
          return;
        }
        cleanup();
        resolve({ snapshot: reply.snapshot, capturedAt: reply.capturedAt });
      };

      const timeout = window.setTimeout(
        () => fail('没有收到天机阁脚本响应。请确认脚本已安装并启用（桥接协议 v1）。'),
        4500,
      );
      document.addEventListener('tianji-sync-response', onResponse);
      const send = () => {
        if (settled) return;
        document.dispatchEvent(new CustomEvent('tianji-sync-request', { detail }));
      };
      retry = window.setInterval(send, 300);
      send();
    };

    window.setTimeout(begin, 2400);
  });
}

function pageMeta(pathname: string) {
  if (pathname === '/') return { title: '总览', desc: '角色、行情与收益一屏掌握' };
  const item = NAV.find((n) => n.to !== '/' && pathname.startsWith(n.to)) ?? NAV[0];
  return { title: item.label, desc: item.desc };
}

function PageLoading() {
  return (
    <div className="flex min-h-[320px] items-center justify-center text-[11px] text-muted">
      正在载入页面…
    </div>
  );
}

function EmptyData({
  syncing,
  autoStatus,
  onSync,
  onImport,
}: {
  syncing: boolean;
  autoStatus: 'idle' | 'trying' | 'failed' | 'done';
  onSync: () => void;
  onImport: () => void;
}) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center py-16 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-jade/25 bg-jade/[0.06] text-jade">
        <Puzzle size={26} />
      </div>
      <h1 className="mt-4 text-[22px] font-semibold text-ink">还没有游戏数据</h1>
      <p className="mt-2 max-w-md text-[11px] leading-5 text-muted">
        天机阁不内置示例角色或示例价格。安装油猴脚本后，在游戏里打开坊市并同步，页面才会载入你的角色与行情。
      </p>
      {autoStatus === 'trying' ? (
        <p className="mt-3 text-[10px] text-jade">正在尝试自动读取游戏数据…</p>
      ) : null}
      {autoStatus === 'failed' ? (
        <p className="mt-3 text-[10px] text-gold">没有读取到游戏数据。请安装插件、在游戏内打开一次坊市，再点「从游戏同步」。</p>
      ) : null}
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <a className="btn btn-sm btn-primary" href="/xxidle-tianji.user.js" target="_blank" rel="noreferrer">
          <Puzzle size={12} /> 安装插件
        </a>
        <button className="btn btn-sm" onClick={onSync} disabled={syncing}>
          <RefreshCw size={12} className={syncing ? 'animate-spin' : ''} /> {syncing ? '正在读取…' : '从游戏同步'}
        </button>
        <button className="btn btn-sm" onClick={onImport}><Upload size={12} /> 导入 JSON</button>
      </div>
      <ol className="mt-6 space-y-1 text-left text-[10px] leading-5 text-muted">
        <li>1. 安装 Tampermonkey / Violentmonkey，再点「安装插件」。</li>
        <li>2. 打开 xxidle，进入游戏，手动点开一次「坊市」获取行情（脚本不会代点）。</li>
        <li>3. 回到天机阁点「从游戏同步」或顶部「同步」。</li>
      </ol>
    </div>
  );
}

function Shell() {
  const theme = useStore((s) => s.settings.theme);
  const setTheme = useStore((s) => s.setTheme);
  const profiles = useStore((s) => s.profiles);
  const activeProfileId = useStore((s) => s.activeProfileId);
  const setActiveProfile = useStore((s) => s.setActiveProfile);
  const lastImport = useStore((s) => s.lastImport);
  const marketCapturedAt = useStore((s) => s.marketCapturedAt);
  const marketNow = useMarketNow();
  const marketStale = isMarketSnapshotStale(marketCapturedAt, marketNow);
  const priceRules = useStore((s) => s.settings.priceRules);
  const setPriceRules = useStore((s) => s.setPriceRules);
  const openImport = useUIStore((s) => s.openImport);
  const priceOpen = useUIStore((s) => s.priceOpen);
  const openPriceSettings = useUIStore((s) => s.openPriceSettings);
  const closePriceSettings = useUIStore((s) => s.closePriceSettings);
  const pushToast = useUIStore((s) => s.pushToast);
  const location = useLocation();
  const meta = pageMeta(location.pathname);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [autoStatus, setAutoStatus] = useState<'idle' | 'trying' | 'failed' | 'done'>('idle');
  const [scriptUpdate, setScriptUpdate] = useState<{ installed: string; latest: string } | null>(null);
  const hasProfile = profiles.length > 0;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const metaTag = document.querySelector('meta[name="theme-color"]');
    metaTag?.setAttribute('content', theme === 'light' ? '#f2f5f2' : '#080c0b');
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    void probeScriptVersion().then((probe) => {
      if (cancelled || !probe || !probe.version) return;
      if (!isOlderVersion(probe.version, SCRIPT_VERSION)) return;
      let dismissed = '';
      try {
        dismissed = localStorage.getItem(SCRIPT_UPDATE_DISMISS_KEY) || '';
      } catch { /* ignore */ }
      if (dismissed !== SCRIPT_VERSION) {
        setScriptUpdate({ installed: probe.version, latest: SCRIPT_VERSION });
      }
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const page = pageMeta(location.pathname);
    const title = `${page.title}${SITE_TITLE_SUFFIX}`;
    const description = location.pathname === '/' ? SITE_DESCRIPTION : `${page.desc}。${SITE_DESCRIPTION}`;
    document.title = title;
    const updateMeta = (selector: string, attribute: string, value: string) => {
      document.querySelector(selector)?.setAttribute(attribute, value);
    };
    updateMeta('meta[name="description"]', 'content', description);
    updateMeta('meta[property="og:title"]', 'content', title);
    updateMeta('meta[property="og:description"]', 'content', description);
    updateMeta('meta[name="twitter:title"]', 'content', title);
    updateMeta('meta[name="twitter:description"]', 'content', description);
    const canonical = `${SITE_URL}${location.pathname === '/' ? '/' : location.pathname}`;
    updateMeta('meta[property="og:url"]', 'content', canonical);
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', canonical);
  }, [location.pathname]);

  useEffect(() => {
    setSidebarOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const handler = (event: Event) => {
      let message = '浏览器本地存储空间不足。';
      try {
        const detail = JSON.parse((event as CustomEvent<string>).detail);
        if (detail?.message) message = `浏览器本地存储写入失败：${detail.message}`;
      } catch { /* ignore */ }
      pushToast({ kind: 'error', title: '本地数据保存失败', message });
    };
    window.addEventListener('tianji-storage-error', handler);
    return () => window.removeEventListener('tianji-storage-error', handler);
  }, [pushToast]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (!event.data || event.data.type !== 'XXIDLE_TIANJI_SNAPSHOT') return;
      const allowed = new Set(['https://xxidle.com', 'https://www.xxidle.com']);
      if (!allowed.has(event.origin)) return;
      try {
        const payload = parseSnapshot(event.data.payload);
        const importId = typeof payload.meta?.importId === 'string' ? payload.meta.importId : '';
        if (importId && seenImportIds.has(importId)) {
          (event.source as Window | null)?.postMessage({ type: 'XXIDLE_TIANJI_ACK', ok: true }, event.origin);
          return;
        }
        const result = useStore.getState().importSnapshot(payload);
        if (importId) seenImportIds.add(importId);
        pushToast({
          kind: 'success',
          title: '已从游戏同步',
          message: `${result.profileName}${result.marketCount ? ` · ${result.marketCount} 条行情` : ''}${result.snapshotAdded ? ' · 已记录价格快照' : ''}`,
        });
        (event.source as Window | null)?.postMessage({ type: 'XXIDLE_TIANJI_ACK', ok: true }, event.origin);
      } catch (error) {
        const message = error instanceof Error ? error.message : '导入失败';
        pushToast({ kind: 'error', title: '同步失败', message });
        (event.source as Window | null)?.postMessage({ type: 'XXIDLE_TIANJI_ACK', ok: false, message }, event.origin);
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [pushToast]);

  useEffect(() => {
    const handler = (event: Event) => {
      let detail: { snapshot?: unknown; at?: number | null } | null = null;
      try {
        detail = JSON.parse((event as CustomEvent<string>).detail);
      } catch {
        return;
      }
      if (!detail || detail.snapshot == null) return;
      try {
        const payload = parseSnapshot(detail.snapshot);
        const importId = typeof payload.meta?.importId === 'string' ? payload.meta.importId : '';
        if (importId && seenImportIds.has(importId)) return;
        const result = useStore.getState().importSnapshot(payload);
        if (importId) seenImportIds.add(importId);
        pushToast({
          kind: 'success',
          title: '已从游戏推送最新行情',
          message: `${result.profileName}${result.marketCount ? ` · ${result.marketCount} 条行情` : ''}${result.snapshotAdded ? ' · 已记录价格快照' : ''}`,
        });
      } catch (error) {
        pushToast({
          kind: 'error',
          title: '推送行情导入失败',
          message: error instanceof Error ? error.message : '导入失败',
        });
      }
    };
    document.addEventListener('tianji-market-push', handler);
    return () => document.removeEventListener('tianji-market-push', handler);
  }, [pushToast]);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? profiles[0],
    [profiles, activeProfileId],
  );

  const syncFromGame = async (auto = false) => {
    if (syncing) return false;
    setSyncing(true);
    try {
      const { snapshot, capturedAt } = await requestSiteBridge();
      const payload = parseSnapshot(snapshot);
      const result = useStore.getState().importSnapshot(payload);
      pushToast({
        kind: 'success',
        title: auto ? '已自动同步游戏数据' : '已从游戏同步',
        message: `${result.profileName}${result.marketCount ? ` · ${result.marketCount} 条行情` : ' · 未捕获行情，请在游戏里手动打开一次「坊市」'}${result.snapshotAdded ? ' · 已记录价格快照' : ''}${
          capturedAt ? ` · 快照于 ${new Date(capturedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''
        }`,
      });
      return true;
    } catch (error) {
      pushToast({
        kind: 'error',
        title: auto ? '自动同步失败' : '未读取到游戏数据',
        message: error instanceof Error ? error.message : '请确认已安装最新用户脚本。',
      });
      return false;
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    if (autoStatus !== 'idle') return;
    try {
      if (sessionStorage.getItem('tianji-auto-sync-tried') === '1') {
        setAutoStatus(hasProfile ? 'done' : 'failed');
        return;
      }
      sessionStorage.setItem('tianji-auto-sync-tried', '1');
    } catch {
      // sessionStorage 不可用时仍然尝试一次
    }
    setAutoStatus('trying');
    void syncFromGame(true).then((ok) => setAutoStatus(ok ? 'done' : 'failed'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasProfile, autoStatus]);

  return (
    <div className="app-shell">
      <aside className={clsx('sidebar', sidebarOpen && 'open')}>
        <div className="brand">
          <div className="brand-seal">机</div>
          <div className="min-w-0">
            <div className="text-[15px] font-semibold tracking-wide text-ink">天机阁</div>
            <div className="text-[9px] uppercase tracking-[0.18em] text-muted">XXIDLE COMPANION</div>
          </div>
          <button className="icon-btn ml-auto hidden max-[980px]:grid" onClick={() => setSidebarOpen(false)} aria-label="关闭菜单">
            <X size={14} />
          </button>
        </div>

        <div className="sidebar-scroll mt-3 flex-1 overflow-y-auto pb-3">
          <div className="px-4 pb-2 text-[9px] uppercase tracking-[0.2em] text-muted/60">计算台</div>
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) => clsx('nav-item', isActive && 'active')}
              onClick={() => setSidebarOpen(false)}
            >
              <span className="nav-icon"><item.icon size={14} /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px]">{item.label}</span>
                <span className="block truncate text-[9.5px] text-muted/75">{item.desc}</span>
              </span>
            </NavLink>
          ))}

          <div className="mx-3 mt-4 rounded-lg border border-line/70 bg-base/30 p-3">
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-muted">当前角色</span>
              <span className="chip chip-jade">{!activeProfile ? '未同步' : activeProfile.source === 'demo' ? '示例' : '已导入'}</span>
            </div>
            <div className="mt-1 truncate text-[12px] text-ink">{activeProfile?.name ?? '未选择'}</div>
            <div className="mt-0.5 text-[10px] text-muted">{activeProfile?.realmName ?? '—'}</div>
            <button className="mt-2 flex w-full items-center justify-center gap-1 rounded-md border border-line bg-panel2 px-2 py-1.5 text-[10.5px] text-muted hover:border-jade/30 hover:text-jade" onClick={() => void syncFromGame()} disabled={syncing}>
              <RefreshCw size={11} className={syncing ? 'animate-spin' : ''} /> {syncing ? '正在读取…' : '从游戏同步'}
            </button>
          </div>

          <div className="mx-3 mt-4 border-t border-line/70 pt-3">
            <div className="mb-1.5 flex items-center justify-between px-1">
              <span className="text-[9px] uppercase tracking-[0.2em] text-muted/60">百艺</span>
              <span className="num text-[9px] text-muted/60">
                {Object.values(activeProfile?.skills ?? {}).reduce((sum, value) => sum + (Number(value) || 0), 0)}
              </span>
            </div>
            {DAO_GROUPS.map((group) => (
              <details key={group.id} className="dao-group" open>
                <summary className="dao-summary">
                  <span className="dao-dot" style={{ background: group.color }} />
                  <span className="flex-1 text-[11px] text-muted">{group.name}</span>
                  <span className="num text-[9px] text-muted/60">
                    {group.skills.reduce((sum, id) => sum + (activeProfile?.skills[id] ?? 0), 0)}
                  </span>
                  <span className="dao-chevron">⌄</span>
                </summary>
                <div className="mb-1 space-y-0.5">
                  {group.skills.map((skillId) => {
                    const skill = SKILL_BY_ID[skillId];
                    if (!skill) return null;
                    const level = activeProfile?.skills[skillId] ?? 0;
                    const to = skill.group === 'craft' ? `/crafting?skill=${skillId}` : `/gathering?skill=${skillId}`;
                    return (
                      <Link
                        key={skillId}
                        to={to}
                        onClick={() => setSidebarOpen(false)}
                        className="group flex items-center gap-2 rounded-md px-2 py-[5px] text-[10.5px] text-muted transition-colors hover:bg-panel2 hover:text-ink"
                      >
                        <span className="h-1 w-1 rounded-full" style={{ background: skill.color }} />
                        <span className="flex-1 truncate">{skill.name}</span>
                        <span className="num text-[9px] text-muted/70 group-hover:text-jade">Lv.{level}</span>
                      </Link>
                    );
                  })}
                </div>
              </details>
            ))}
          </div>
        </div>

        <div className="border-t border-line px-4 py-3">
          <div className="flex items-center justify-between text-[9.5px] text-muted">
            <span>数据只在本机计算</span>
            <span className="num">v{SITE_VERSION}</span>
          </div>
          <div className="mt-1 text-[9px] text-muted/65">
            {lastImport ? `上次导入 ${new Date(lastImport.at).toLocaleString('zh-CN', { hour12: false })}` : '尚未同步数据'}
          </div>
          <div className={`mt-1 text-[9px] ${marketStale ? 'text-gold' : 'text-muted/65'}`}>
            {marketCapturedAt ? `行情快照 ${dateTime(marketCapturedAt)}${marketStale ? ' · 已过期' : ''}` : '尚无行情快照'}
          </div>
        </div>
      </aside>

      {sidebarOpen && <div className="mobile-scrim min-[981px]:hidden" onClick={() => setSidebarOpen(false)} />}

      <div className="main-area min-w-0">
        <header className="topbar">
          <button className="icon-btn min-[981px]:hidden" onClick={() => setSidebarOpen(true)} aria-label="打开菜单">
            <Menu size={16} />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[15px] font-medium text-ink">
                {meta.title}
                <span className="sr-only"> · 修仙世界辅助计算站</span>
              </h1>
              <span className="hidden text-[10px] text-muted sm:inline">/ 修仙世界 · 天机阁</span>
            </div>
            <div className="hidden text-[9.5px] text-muted sm:block">{meta.desc}</div>
          </div>

          <div className="ml-auto flex items-center gap-2">
            <select
              className="select hide-mobile h-8 w-[150px] text-[11px]"
              value={activeProfileId}
              onChange={(event) => setActiveProfile(event.target.value)}
              aria-label="切换角色配置"
            >
              {!profiles.length && <option value="">未同步</option>}
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <button className="btn btn-sm btn-primary" onClick={() => void syncFromGame()} disabled={syncing}>
              <RefreshCw size={12} className={syncing ? 'animate-spin' : ''} /> <span className="hide-mobile">{syncing ? '同步中' : '同步'}</span>
            </button>
            <a className="btn btn-sm" href="/xxidle-tianji.user.js" target="_blank" rel="noreferrer" title="安装天机阁油猴脚本">
              <Puzzle size={12} /> <span className="hide-mobile">安装插件</span>
            </a>
            <a className="btn btn-sm" href="https://github.com/YuXiaohuann/xxidle-tianji" target="_blank" rel="noreferrer" title="GitHub 开源仓库">
              <Github size={12} /> <span className="hide-mobile">GitHub</span>
            </a>
            <button className="btn btn-sm" onClick={openPriceSettings} title="价格设置">
              <SlidersHorizontal size={12} /> <span className="hide-mobile">价格</span>
            </button>
            <button
              className="icon-btn"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              aria-label="切换主题"
              title={theme === 'dark' ? '切换到浅色' : '切换到深色'}
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>
          </div>
        </header>

        {scriptUpdate ? (
          <div className="mx-3 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-gold/30 bg-gold/[0.06] px-3 py-2 text-[10px]">
            <Puzzle size={12} className="text-gold" />
            <span className="text-muted">
              脚本有更新：当前 <b className="text-ink">{scriptUpdate.installed}</b>，最新 <b className="text-gold">{scriptUpdate.latest}</b>
            </span>
            <a className="btn btn-sm border-gold/30 text-gold" href="/xxidle-tianji.user.js" target="_blank" rel="noreferrer">更新脚本</a>
            <button
              className="ml-auto text-[14px] leading-none text-muted hover:text-ink"
              onClick={() => {
                try {
                  localStorage.setItem(SCRIPT_UPDATE_DISMISS_KEY, scriptUpdate.latest);
                } catch { /* ignore */ }
                setScriptUpdate(null);
              }}
              aria-label="忽略本次脚本更新提醒"
              title="本次版本不再提醒"
            >
              ×
            </button>
          </div>
        ) : null}

        {marketStale ? (
          <div className="mx-3 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-gold/40 bg-gold/[0.08] px-3 py-2 text-[10px] leading-5" role="status">
            <AlertTriangle size={12} className="flex-none text-gold" />
            <span className="text-muted">
              行情快照已过期：上次获取于 <b className="text-ink">{dateTime(marketCapturedAt)}</b>，已超过 1 小时。当前计算已暂停使用过期坊市价；请手动打开一次游戏里的「坊市」，再点右上角「同步」获取最新行情。
            </span>
          </div>
        ) : null}

        {priceOpen && (
          <div className="fixed inset-0 z-40" onClick={closePriceSettings}>
            <div className="absolute right-3 top-[58px] z-50" onClick={(event) => event.stopPropagation()}>
              <PriceSettingsPanel rules={priceRules} onChange={setPriceRules} onClose={closePriceSettings} />
            </div>
          </div>
        )}

        <main className="page">
          {hasProfile ? (
            <Suspense fallback={<PageLoading />}>
              <Outlet />
            </Suspense>
          ) : <EmptyData syncing={syncing} autoStatus={autoStatus} onSync={() => void syncFromGame()} onImport={openImport} />}
          <footer className="mt-10 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-4 text-[9.5px] text-muted/70">
            <span>天机阁 · 非官方辅助计算站 · 数据与公式仅供参考</span>
            <span>修仙世界 / xxidle · 本地计算，无后端</span>
          </footer>
        </main>
      </div>

      <nav className="mobile-nav min-[981px]:hidden">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) => clsx('flex flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-[9px]', isActive ? 'text-jade' : 'text-muted')}
          >
            <item.icon size={16} />
            {item.label}
          </NavLink>
        ))}
      </nav>

      <Toasts />
      <ImportDialog />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter basename={BASENAME}>
      <ErrorBoundary>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<Overview />} />
            <Route path="market" element={<Market />} />
            <Route path="crafting" element={<Crafting />} />
            <Route path="gathering" element={<Gathering />} />
            <Route path="mastery" element={<Mastery />} />
            <Route path="loadout" element={<Loadout />} />
            <Route path="data" element={<DataPage />} />
          </Route>
        </Routes>
      </ErrorBoundary>
    </BrowserRouter>
  );
}
