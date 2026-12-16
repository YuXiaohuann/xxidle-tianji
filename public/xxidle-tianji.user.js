// ==UserScript==
// @name         天机阁 · 修仙世界同步
// @namespace    xxidle-tianji
// @version      0.8.15
// @description  只读捕获 xxidle 角色存档、装备与坊市行情，并在动作栏/百艺面板显示预计完成时间（含仓库往返与移速），支持同屏玩家仅显示组队同猎队友与天机阁站内同步
// @match        https://xxidle.com/*
// @match        https://www.xxidle.com/*
// @match        https://cdn.xxidle.com/*
// @match        https://xxidle-tianji.pages.dev/*
// @match        http://127.0.0.1/*
// @match        http://localhost/*
// @homepageURL  https://github.com/YuXiaohuann/xxidle-tianji
// @supportURL   https://github.com/YuXiaohuann/xxidle-tianji/issues
// @source       https://github.com/YuXiaohuann/xxidle-tianji
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_notification
// @grant        GM_xmlhttpRequest
// @connect      xxidle-tianji.pages.dev
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const isGame = /(^|\.)xxidle\.com$/i.test(location.hostname);
  const SNAPSHOT_KEY = 'tianji-snapshot-v1';
  const REFRESH_KEY = 'tianji-refresh-request';
  const SCRIPT_VERSION = '0.8.15';
  const BRIDGE_PROTOCOL = 1;
  const SITE_DEFAULT = 'https://xxidle-tianji.pages.dev/';
  const gmGet = typeof GM_getValue === 'function' ? GM_getValue : null;
  const gmSet = typeof GM_setValue === 'function' ? GM_setValue : null;
  const gmWatch = typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : null;

  // 这个脚本同时注入游戏和天机阁：
  // 游戏侧把只读快照写进 GM 存储；天机阁侧监听页面事件，读同一份 GM 存储。
  if (!isGame) {
    initSiteBridge();
    return;
  }

  if (page.top !== page.self) return;

  function initSiteBridge() {
    document.addEventListener('tianji-refresh-request', async (event) => {
      const raw = event && typeof event.detail === 'string' ? event.detail : '';
      let request;
      try {
        request = JSON.parse(raw);
      } catch (error) {
        return;
      }
      if (!request || request.source !== 'tianji-site') return;
      try {
        if (gmSet) await gmSet(REFRESH_KEY, Date.now());
        document.dispatchEvent(new CustomEvent('tianji-refresh-response', {
          detail: JSON.stringify({ source: 'tianji-script', ok: !!gmSet, at: Date.now() }),
        }));
      } catch (error) {
        document.dispatchEvent(new CustomEvent('tianji-refresh-response', {
          detail: JSON.stringify({ source: 'tianji-script', ok: false, error: String(error.message || error) }),
        }));
      }
    });

    document.addEventListener('tianji-sync-request', async (event) => {
      const raw = event && typeof event.detail === 'string' ? event.detail : '';
      let request;
      try {
        request = JSON.parse(raw);
      } catch (error) {
        return;
      }
      if (!request || request.source !== 'tianji-site' || !['probe', 'read'].includes(request.action)) return;
      if (typeof request.id !== 'string' || request.id.length > 100) return;
      const reply = { source: 'tianji-script', version: SCRIPT_VERSION, protocol: BRIDGE_PROTOCOL, id: request.id };
      try {
        if (request.action === 'probe') {
          reply.ready = !!gmGet;
        } else {
          const stored = gmGet ? await gmGet(SNAPSHOT_KEY, null) : null;
          reply.ready = !!gmGet;
          reply.snapshot = stored && stored.payload ? stored.payload : null;
          reply.capturedAt = stored && stored.at ? stored.at : null;
          if (!reply.snapshot) reply.error = 'noSnapshot';
        }
      } catch (error) {
        reply.error = String((error && error.message) || error);
      }
      document.dispatchEvent(new CustomEvent('tianji-sync-response', { detail: JSON.stringify(reply) }));
    });
  }


  const SKILL_XP_TABLE = (() => {
    const table = Array.from({ length: 99 }, (_, i) => Math.round((100 * (1.12 ** i - 1)) / 0.12));
    let current = table[98];
    let step = current * 0.1;
    for (let level = 100; level <= 241; level += 1) {
      current += step;
      table.push(Math.round(current));
      step *= 1.145;
    }
    return table;
  })();
  function skillLevelFromXp(xp) {
    const value = Math.max(0, Number(xp) || 0);
    let low = 0;
    let high = SKILL_XP_TABLE.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (value >= SKILL_XP_TABLE[mid]) low = mid;
      else high = mid;
    }
    return low + 1;
  }
  const WORK_LABELS = {
    gather_spirit_grass: '采集灵草',
    cook_grilled_crucian: '烤鲫鱼',
    mine_tin: '开采锡矿',
    simmer_bronze_salve: '熬制青铜膏',
    sew_qiankun_pouch_1: '缝制乾坤袋',
  };
  function questTitle(entry, kind) {
    const work = entry.workId || '';
    const label = WORK_LABELS[work] || work.replace(/_/g, ' ') || '未命名工作';
    const type = entry.kind === 'combat' ? '斗法' : entry.kind === 'gather' ? '采集' : entry.kind === 'craft' ? '制作' : '任务';
    return `${type}任务 · ${label}`;
  }
  const state = {
    welcome: null,
    save: null,
    socket: null,
    reqId: 1000000000,
    marketPending: false,
    marketAt: 0,
    marketItems: new Map(),
    marketMessages: 0,
    marketTaxPercent: null,
    monsterTuning: null,
    bonuses: null,
    events: { drops: [], defeat: [], lost: [], bossGrounds: [] },
    types: Object.create(null),
    lastMessageAt: 0,
    sockets: 0,
    sect: null,
  };

  // ── 同屏玩家：组队同猎队友筛选 ─────────────────────────────
  // 游戏的「玩家显示」模式会发给服务器，服务器据此裁剪附近玩家；关系筛选项里
  // 没有「组队同猎」。这里让客户端用「全部玩家」接收，再在本地拦截 batch 中的
  // 其他玩家实体，只把队友交给游戏渲染。只要队友在附近就一定能收到；只影响
  // 画面，不影响玩法。
  const PLAYER_DISPLAY_KEY = 'xiuxian.playerDisplay';
  const TEAM_FILTER_KEY = 'xiuxian.playerDisplayTeam';
  const TEAM_PARTY_KEY = 'xiuxian.playerDisplayTeamParty';
  const TEAM_STREAM_MODE = 'all';
  const TEAM_OPTION_ATTR = 'data-tianji-team-option';
  const TEAM_HINT_ATTR = 'data-tianji-team-hint';
  const TEAM_STYLE_ID = 'tianji-player-display-style';
  let activeGameBridge = null;
  let teamInternalModeClick = false;
  let teamPendingSync = false;

  const teamDisplay = {
    active: false,
    accountId: null,
    selfId: null,
    selfName: '',
    party: null,
    partyLoaded: false,
    cacheAccountId: null,
    cacheNames: [],
    teammateNames: new Set(),
    entities: new Map(),
    hidden: new Set(),
  };

  function teamStorageGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function teamStorageSet(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (e) {}
  }
  // 必须在游戏脚本读取 localStorage 之前修正底层模式，否则刷新后会继续用
  // 好友/同宗/最近 N 人模式，服务器不会下发不在范围内的队友。
  function teamRestoreFilterOnLoad() {
    teamDisplay.active = teamStorageGet(TEAM_FILTER_KEY) === '1';
    try {
      const raw = teamStorageGet(TEAM_PARTY_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        teamDisplay.cacheAccountId = parsed.account == null ? null : Number(parsed.account);
        teamDisplay.cacheNames = Array.isArray(parsed.names)
          ? parsed.names.filter((name) => typeof name === 'string' && name)
          : [];
        teamDisplay.teammateNames = new Set(teamDisplay.cacheNames);
      }
    } catch (e) {}
    if (!teamDisplay.active) return;
    if (teamStorageGet(PLAYER_DISPLAY_KEY) !== TEAM_STREAM_MODE) {
      teamStorageSet(PLAYER_DISPLAY_KEY, TEAM_STREAM_MODE);
    }
  }
  teamRestoreFilterOnLoad();

  function teamStorePartyCache() {
    if (!teamDisplay.active) return;
    const account = teamDisplay.accountId != null ? teamDisplay.accountId : teamDisplay.cacheAccountId;
    if (account == null) return;
    teamDisplay.cacheAccountId = account;
    teamDisplay.cacheNames = Array.from(teamDisplay.teammateNames);
    try {
      localStorage.setItem(TEAM_PARTY_KEY, JSON.stringify({ account, names: teamDisplay.cacheNames, at: Date.now() }));
    } catch (e) {}
  }

  function teamRecomputeTeammates() {
    if (!teamDisplay.partyLoaded) {
      teamDisplay.teammateNames = new Set(teamDisplay.cacheNames);
      return;
    }
    const next = new Set();
    const members = teamDisplay.party && Array.isArray(teamDisplay.party.members) ? teamDisplay.party.members : [];
    for (const member of members) {
      if (!member || typeof member.name !== 'string' || !member.name) continue;
      if (teamDisplay.accountId != null && member.account === teamDisplay.accountId) continue;
      if (teamDisplay.accountId == null && teamDisplay.selfName && member.name === teamDisplay.selfName) continue;
      next.add(member.name);
    }
    teamDisplay.teammateNames = next;
  }

  function teamHandleParty(party) {
    teamDisplay.party = party || null;
    teamDisplay.partyLoaded = true;
    teamRecomputeTeammates();
    teamStorePartyCache();
    teamPendingSync = true;
  }

  function teamHandleWelcome(data) {
    teamDisplay.entities.clear();
    teamDisplay.hidden.clear();
    teamDisplay.party = null;
    teamDisplay.partyLoaded = false;
    teamDisplay.selfId = Number.isFinite(data.selfId) ? data.selfId : null;
    teamDisplay.selfName = (data.self && typeof data.self.name === 'string' && data.self.name)
      || (data.account && typeof data.account.name === 'string' && data.account.name)
      || '';
    const accountId = data.account && data.account.id;
    teamDisplay.accountId = Number.isFinite(accountId) ? accountId : null;
    if (teamDisplay.cacheAccountId != null && teamDisplay.accountId != null && teamDisplay.cacheAccountId !== teamDisplay.accountId) {
      teamDisplay.cacheNames = [];
      teamDisplay.cacheAccountId = null;
    }
    teamRecomputeTeammates();
    if (teamDisplay.active) teamStorePartyCache();
    teamPendingSync = false;
  }

  function teamNewerMotion(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    const aAt = Number(a.startAt);
    const bAt = Number(b.startAt);
    if (!Number.isFinite(aAt)) return b;
    if (!Number.isFinite(bAt)) return a;
    return bAt >= aAt ? b : a;
  }

  function teamRecordEnter(entity) {
    if (!entity || !Number.isFinite(entity.id)) return;
    const previous = teamDisplay.entities.get(entity.id);
    const motion = teamNewerMotion(previous && previous.motion, entity.motion);
    teamDisplay.entities.set(entity.id, {
      id: entity.id,
      name: typeof entity.name === 'string' && entity.name ? entity.name : ((previous && previous.name) || ''),
      enter: entity,
      motion: motion || (previous && previous.motion) || entity.motion || null,
    });
  }

  function teamRecordMove(event) {
    if (!event || !Number.isFinite(event.id) || !event.m) return;
    const entry = teamDisplay.entities.get(event.id);
    if (!entry) return;
    const motion = teamNewerMotion(entry.motion, event.m);
    if (motion) entry.motion = motion;
  }

  function teamShouldHideId(id) {
    if (!teamDisplay.active) return false;
    if (teamDisplay.selfId == null || !Number.isFinite(id)) return false;
    if (id === teamDisplay.selfId) return false;
    const entry = teamDisplay.entities.get(id);
    if (!entry) return false;
    return !teamDisplay.teammateNames.has(entry.name);
  }

  function teamBuildEnterPayload(entry) {
    const entity = entry && entry.enter && typeof entry.enter === 'object' ? entry.enter : {};
    const payload = { ...entity };
    if (!payload.name && entry.name) payload.name = entry.name;
    if (entry.motion) payload.motion = entry.motion;
    return payload;
  }

  function teamEventEntityIds(event) {
    const kind = event && event.k;
    if (!kind) return [];
    // 只按录制到的字段取玩家实体 id；怪物、掉落等事件不能误判成玩家。
    if (kind === 'stance' || kind === 'fell' || kind === 'dodge' || kind === 'call') {
      return Number.isFinite(event.e) ? [event.e] : [];
    }
    if (kind === 'afflict') {
      const id = event.to && event.to.e;
      return Number.isFinite(id) ? [id] : [];
    }
    if (kind === 'swing' || kind === 'cast' || kind === 'skill' || kind === 'hit') {
      const ids = [];
      const add = (value) => {
        if (Number.isFinite(value) && !ids.includes(value)) ids.push(value);
      };
      if (event.from && typeof event.from === 'object') add(event.from.e);
      if (event.to && typeof event.to === 'object') add(event.to.e);
      if (event.target && typeof event.target === 'object') add(event.target.e);
      return ids;
    }
    if (kind === 'chat' || kind === 'hold_up' || kind === 'tribulation' || kind === 'activity') {
      return Number.isFinite(event.id) ? [event.id] : [];
    }
    return [];
  }

  function teamProcessBatch(data) {
    if (!data || !Array.isArray(data.ev)) return data;
    let changed = false;
    const kept = [];
    const extra = [];
    for (const event of data.ev) {
      if (!event || typeof event !== 'object') {
        kept.push(event);
        continue;
      }
      const kind = event.k;
      if (kind === 'enter') {
        const entity = event.e;
        const id = entity && entity.id;
        const existed = teamDisplay.entities.has(id);
        teamRecordEnter(entity);
        if (teamShouldHideId(id)) {
          if (existed && !teamDisplay.hidden.has(id)) extra.push({ k: 'leave', id });
          teamDisplay.hidden.add(id);
          changed = true;
          continue;
        }
        const wasHidden = teamDisplay.hidden.delete(id);
        if (wasHidden) {
          kept.push({ ...event, e: teamBuildEnterPayload(teamDisplay.entities.get(id)) });
          changed = true;
        } else {
          kept.push(event);
        }
        continue;
      }
      if (kind === 'move') {
        teamRecordMove(event);
        if (teamShouldHideId(event.id)) {
          if (!teamDisplay.hidden.has(event.id)) {
            teamDisplay.hidden.add(event.id);
            extra.push({ k: 'leave', id: event.id });
          }
          changed = true;
          continue;
        }
        kept.push(event);
        continue;
      }
      if (kind === 'leave') {
        const id = event.id;
        const shouldHide = teamShouldHideId(id);
        const wasHidden = teamDisplay.hidden.has(id);
        teamDisplay.entities.delete(id);
        teamDisplay.hidden.delete(id);
        if (shouldHide && wasHidden) {
          changed = true;
          continue;
        }
        if (!shouldHide && wasHidden) {
          changed = true;
          continue;
        }
        kept.push(event);
        continue;
      }
      const hiddenIds = teamEventEntityIds(event).filter((id) => teamShouldHideId(id));
      if (hiddenIds.length) {
        for (const id of hiddenIds) {
          if (!teamDisplay.hidden.has(id)) {
            teamDisplay.hidden.add(id);
            extra.push({ k: 'leave', id });
          }
        }
        changed = true;
        continue;
      }
      kept.push(event);
    }
    if (extra.length) {
      kept.push(...extra);
      changed = true;
    }
    return changed ? { ...data, ev: kept } : data;
  }

  function teamSyncVisibility() {
    const events = [];
    const nextHidden = new Set();
    for (const [id, entry] of teamDisplay.entities) {
      const shouldHide = teamShouldHideId(id);
      const wasHidden = teamDisplay.hidden.has(id);
      if (shouldHide) {
        nextHidden.add(id);
        if (!wasHidden) events.push({ k: 'leave', id });
      } else if (wasHidden) {
        events.push({ k: 'enter', e: teamBuildEnterPayload(entry) });
      }
    }
    teamDisplay.hidden = nextHidden;
    if (events.length && activeGameBridge) {
      activeGameBridge.deliver({ t: 'batch', ev: events });
    }
  }

  function teamFlushPendingSync() {
    if (!teamPendingSync || !activeGameBridge) return;
    teamPendingSync = false;
    teamSyncVisibility();
  }

  function teamTransformFrame(data, raw) {
    if (!data || typeof data !== 'object') return raw;
    if (data.t === 'welcome') {
      teamHandleWelcome(data);
      return raw;
    }
    if (data.t === 'batch') {
      const filtered = teamProcessBatch(data);
      return filtered === data ? raw : filtered;
    }
    if ((data.t === 'realm_party' || data.t === 'realm_party_result') && data.party !== undefined) {
      teamHandleParty(data.party);
      return raw;
    }
    return raw;
  }

  function teamInjectStyle() {
    if (!document.head || document.getElementById(TEAM_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = TEAM_STYLE_ID;
    style.textContent = `
      .player-display-popover[data-tianji-team="1"] .player-display-option:not([${TEAM_OPTION_ATTR}]).is-active {
        border-color: var(--line-dim, #8d735061);
        background: var(--panel-sunken, #00000047);
        color: var(--text, #f3ead8);
      }
      .player-display-popover[data-tianji-team="1"] .player-display-option:not([${TEAM_OPTION_ATTR}]).is-active:hover {
        border-color: var(--gold, #d8b46c);
      }
      .player-display-popover .player-display-option[${TEAM_OPTION_ATTR}].is-active {
        border-color: var(--gold, #d8b46c);
        background: color-mix(in srgb, var(--gold, #d8b46c) 16%, var(--panel-sunken, #00000047));
        color: var(--gold, #d8b46c);
      }
      .player-display-popover[data-tianji-team="1"] .player-display-current { display: none; }
      .player-display-popover[data-tianji-team="1"] .player-display-title-row::after {
        content: "同猎队友";
        color: var(--gold, #d8b46c);
        font-size: 11px;
      }
      .player-display-popover[data-tianji-team="1"] > .player-display-hint:not([${TEAM_HINT_ATTR}]) { display: none; }
      .player-display-popover:not([data-tianji-team="1"]) > .player-display-hint[${TEAM_HINT_ATTR}] { display: none; }
      .player-display-trigger[data-tianji-team="1"] .player-display-badge { display: none; }
      .player-display-trigger[data-tianji-team="1"]::after {
        content: "同猎";
        color: var(--gold, #d8b46c);
        font-size: 11px;
        line-height: 1.2;
        padding: 0 3px;
        border: 1px solid color-mix(in srgb, var(--gold, #d8b46c) 40%, transparent);
        border-radius: 2px;
        white-space: nowrap;
      }
    `;
    document.head.appendChild(style);
  }

  function teamEnsureUI() {
    teamInjectStyle();
    const active = teamDisplay.active;
    document.querySelectorAll('.player-display-trigger').forEach((trigger) => {
      if (active) trigger.setAttribute('data-tianji-team', '1');
      else trigger.removeAttribute('data-tianji-team');
    });
    document.querySelectorAll('.player-display-popover').forEach((popover) => {
      if (active) popover.setAttribute('data-tianji-team', '1');
      else popover.removeAttribute('data-tianji-team');
      const groups = popover.querySelectorAll('.player-display-group');
      let relationGroup = null;
      for (const group of groups) {
        const label = group.querySelector('.player-display-group-label');
        if (label && /关系/.test(label.textContent || '')) {
          relationGroup = group;
          break;
        }
      }
      if (!relationGroup && groups.length > 1) relationGroup = groups[groups.length - 1];
      const grid = relationGroup && relationGroup.querySelector('.player-display-grid');
      if (!grid) return;
      let button = grid.querySelector(`[${TEAM_OPTION_ATTR}]`);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'player-display-option';
        button.setAttribute(TEAM_OPTION_ATTR, '');
        const title = document.createElement('span');
        title.className = 'player-display-option-title';
        title.textContent = '仅同猎队友';
        button.appendChild(title);
        button.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          teamActivateFromUI();
        });
        grid.appendChild(button);
      } else if (grid.lastElementChild !== button) {
        grid.appendChild(button);
      }
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      let hint = popover.querySelector(`[${TEAM_HINT_ATTR}]`);
      if (!hint) {
        hint = document.createElement('p');
        hint.className = 'player-display-hint small';
        hint.setAttribute(TEAM_HINT_ATTR, '');
        hint.textContent = '只显示当前组队同猎的队友（未组队时只显示自己）；只影响画面，不影响玩法。';
      }
      const nativeHint = popover.querySelector(`.player-display-hint:not([${TEAM_HINT_ATTR}])`);
      if (nativeHint) {
        if (hint.previousElementSibling !== nativeHint) nativeHint.after(hint);
      } else if (hint.parentNode !== popover) {
        popover.appendChild(hint);
      }
    });
  }

  function teamClickNativeOption(mode) {
    const popover = document.querySelector('.player-display-popover');
    if (!popover) return false;
    const groups = popover.querySelectorAll('.player-display-group');
    const distanceGrid = groups.length ? groups[0].querySelector('.player-display-grid') : null;
    if (!distanceGrid) return false;
    const buttons = Array.from(distanceGrid.querySelectorAll('.player-display-option'))
      .filter((button) => !button.hasAttribute(TEAM_OPTION_ATTR));
    const matchers = {
      near_30: /(?:^|\D)30(?:\D|$)/,
      near_50: /(?:^|\D)50(?:\D|$)/,
      near_100: /(?:^|\D)100(?:\D|$)/,
      all: /全部|all/i,
    };
    let button = buttons.find((item) => matchers[mode] && matchers[mode].test(item.textContent || ''));
    if (!button) {
      const indexes = { near_30: 0, near_50: 1, near_100: 2, all: 3 };
      button = buttons[indexes[mode]];
    }
    if (!button) return false;
    teamInternalModeClick = true;
    try {
      button.click();
    } finally {
      teamInternalModeClick = false;
    }
    return true;
  }

  function teamClosePopover() {
    // 等 React 把这次点击的状态提交完，再判断面板是否还开着。
    window.setTimeout(() => {
      const openTrigger = document.querySelector('.player-display-trigger[aria-expanded="true"]');
      if (openTrigger) openTrigger.click();
    }, 0);
  }

  function teamActivateFromUI() {
    if (teamDisplay.active) {
      teamClosePopover();
      return;
    }
    const mode = teamStorageGet(PLAYER_DISPLAY_KEY);
    if (mode !== TEAM_STREAM_MODE) {
      teamClickNativeOption(TEAM_STREAM_MODE);
      const after = teamStorageGet(PLAYER_DISPLAY_KEY);
      if (after !== TEAM_STREAM_MODE) return;
    }
    teamDisplay.active = true;
    teamStorageSet(TEAM_FILTER_KEY, '1');
    teamStorePartyCache();
    teamSyncVisibility();
    teamEnsureUI();
    // 与游戏自己的玩家显示选项一致：选完就收起面板。
    teamClosePopover();
  }

  function teamDeactivate() {
    if (!teamDisplay.active) return;
    teamDisplay.active = false;
    teamStorageSet(TEAM_FILTER_KEY, null);
    teamSyncVisibility();
    teamEnsureUI();
  }

  // ── WebSocket capture ───────────────────────────────────────
  const NativeWebSocket = page.WebSocket;
  function onFrame(raw, parsed) {
    let data;
    if (parsed !== undefined) {
      data = parsed;
    } else {
      try {
        data = typeof raw === 'string' ? JSON.parse(raw) : null;
      } catch (e) {
        return;
      }
    }
    if (!data || typeof data !== 'object') return;
    state.lastMessageAt = Date.now();
    state.types[data.t] = (state.types[data.t] || 0) + 1;

    if (data.t === 'welcome') {
      state.welcome = data;
    }
    if (data.t === 'game' && data.save) state.save = data.save;
    if (data.t === 'game_patch' && data.set) {
      state.save = mergeSave(state.save || {}, data.set);
    }
    if (data.t === 'game' || data.t === 'game_patch') noteTaskFrame();
    if (data.t === 'sect_state' && data.state) state.sect = data.state;
    if (data.t === 'notice') {
      if (data.text) updateGuardFromText(data.text);
      if (data.celebration) scheduleCelebrationCheck();
    }
    if (data.t === 'chat_message' && data.message) handleIncomingChat(data.message);
    if (data.t === 'market_summary') {
      ingestMarketRows(data.rows, data.full === true);
    }
    if (data.t === 'market_depth' && data.itemId) {
      const book = data.book || {};
      ingestMarketSide(data.itemId, 'buy', book.ask ?? book.asks?.[0] ?? data.ask);
      ingestMarketSide(data.itemId, 'sell', book.bid ?? book.bids?.[0] ?? data.bid);
    }
    if (data.t === 'market_result' && data.view) {
      ingestMarketView(data.view);
      state.marketPending = false;
    }
    if (data.t === 'monsters') {
      state.monsterTuning = data.tuning || (data.monsters && data.monsters.tuning) || null;
    }
    if (data.t === 'drop_events') {
      const list = data.events || data.drops || data.list || [];
      if (Array.isArray(list)) state.events.drops = state.events.drops.concat(list).slice(-80);
    }
    if (data.t === 'defeat' || data.t === 'lost') {
      state.events[data.t] = state.events[data.t].concat([data]).slice(-20);
    }
    if (data.t === 'boss_grounds') {
      const last = data.last;
      if (last) state.events.bossGrounds = state.events.bossGrounds.concat([last]).slice(-20);
    }

    // 坊市消息通常不是 batch（batch 是世界帧），跳过以降低开销。
    if (data.t !== 'batch' && data.t !== 'market_result') {
      scanMarket(data);
    }
    schedulePanelUpdate();
    if (['welcome', 'game', 'game_patch', 'sect_state', 'market_summary', 'market_depth', 'market_result', 'monsters', 'drop_events', 'defeat', 'lost', 'boss_grounds'].includes(data.t)) {
      scheduleSnapshotSave();
    }
  }

  let snapshotTimer = 0;
  let snapshotSaving = false;
  let snapshotDirty = false;
  function scheduleSnapshotSave() {
    if (!gmSet || snapshotTimer) return;
    snapshotTimer = window.setTimeout(() => {
      snapshotTimer = 0;
      void saveSnapshot();
    }, 180);
  }
  async function saveSnapshot() {
    if (!gmSet) return;
    if (snapshotSaving) {
      snapshotDirty = true;
      return;
    }
    snapshotSaving = true;
    try {
      const payload = buildPayload();
      await gmSet(SNAPSHOT_KEY, { at: Date.now(), payload });
    } catch (error) {
      // GM 存储不可用时，游戏内推送仍然可用。
    } finally {
      snapshotSaving = false;
      if (snapshotDirty) {
        snapshotDirty = false;
        scheduleSnapshotSave();
      }
    }
  }

  // 天机阁点「同步」时会在 GM 里放一个刷新请求；游戏页主动补一次 market view，
  // 避免站点读到旧快照里的示例价格。
  let lastRefreshRequest = 0;
  async function pollRefreshRequest() {
    if (!gmGet) return;
    try {
      const at = Number(await gmGet(REFRESH_KEY, 0)) || 0;
      if (at > lastRefreshRequest) {
        lastRefreshRequest = at;
        requestMarket(true);
        window.setTimeout(() => { void saveSnapshot(); }, 1600);
      }
    } catch (error) {
      // GM 读取失败时不影响游戏内同步。
    }
  }
  if (gmGet) window.setInterval(pollRefreshRequest, 1500);
  if (gmWatch) {
    gmWatch(REFRESH_KEY, (_name, _oldValue, newValue, remote) => {
      if (!remote) return;
      const at = Number(newValue) || 0;
      if (at <= lastRefreshRequest) return;
      lastRefreshRequest = at;
      requestMarket(true);
      window.setTimeout(() => { void saveSnapshot(); }, 1600);
    });
  }

  function mergeSave(target, patch) {
    const out = { ...target };
    Object.keys(patch || {}).forEach((key) => {
      const value = patch[key];
      if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
        out[key] = mergeSave(out[key], value);
      } else {
        out[key] = value;
      }
    });
    return out;
  }

  function requestMarket(force) {
    // 不要直接发 market 包：新版服务器会把这种非 UI 请求当成异常并断开 WebSocket。
    // 改为打开游戏自己的「坊市」，让游戏客户端发送合法的 market view，脚本只负责捕获。
    const open = document.querySelector('.market-window, .market-vault-window, [aria-label="坊市"]');
    if (open) return true;
    const button = Array.from(document.querySelectorAll('button')).find((item) => {
      const title = item.getAttribute('title') || item.getAttribute('aria-label') || '';
      return title === '坊市';
    });
    if (!button) return false;
    button.click();
    return true;
  }

  function marketGroups(input) {
    if (Array.isArray(input)) return input;
    if (input && typeof input === 'object') {
      return Object.entries(input).map(([itemId, value]) => (
        Array.isArray(value)
          ? { itemId, offers: value }
          : value && typeof value === 'object' ? { itemId, ...value } : { itemId, value }
      ));
    }
    return [];
  }

  function offerPrice(offer, side) {
    const nestedAsk = offer.ask && typeof offer.ask === 'object' ? offer.ask : null;
    const nestedBid = offer.bid && typeof offer.bid === 'object' ? offer.bid : null;
    return firstNumber(
      offer.unitPrice,
      offer.price,
      offer.unit,
      side === 'sell' ? offer.sellPrice : offer.buyPrice,
      side === 'sell' ? offer.sell : offer.buy,
      side === 'sell' ? offer.ask : offer.bid,
      side === 'sell' ? offer.lowestPrice : offer.highestPrice,
      side === 'sell' ? offer.lowestSell : offer.highestBuy,
      side === 'sell' ? nestedAsk?.unitPrice : nestedBid?.unitPrice,
    );
  }

  function offerQuantity(offer) {
    const nested = offer.ask && typeof offer.ask === 'object' ? offer.ask : offer.bid && typeof offer.bid === 'object' ? offer.bid : null;
    return firstNumber(offer.quantity, offer.remaining, offer.qty, offer.count, nested?.quantity);
  }

  function ingestMarketSide(itemId, side, value) {
    if (!itemId || value == null) return;
    const row = state.marketItems.get(itemId) || { id: itemId, name: itemId, buy: undefined, sell: undefined, buyQty: undefined, sellQty: undefined, trade: undefined };
    const price = typeof value === 'object' ? offerPrice(value, side) : firstNumber(value);
    const qty = typeof value === 'object' ? offerQuantity(value) : null;
    if (price == null) return;
    if (side === 'sell') {
      row.sell = price;
      if (qty != null) row.sellQty = qty;
    } else {
      row.buy = price;
      if (qty != null) row.buyQty = qty;
    }
    state.marketItems.set(itemId, row);
  }

  function ingestMarketTrade(itemId, value, reliable, trades) {
    if (!itemId) return;
    const trade = firstNumber(value);
    if (trade == null) return;
    const row = state.marketItems.get(itemId) || { id: itemId, name: itemId, buy: undefined, sell: undefined, buyQty: undefined, sellQty: undefined, trade: undefined };
    row.trade = trade;
    row.tradeTrades = typeof trades === 'number' ? trades : undefined;
    row.tradeReliable = typeof reliable === 'boolean' ? reliable : undefined;
    state.marketItems.set(itemId, row);
  }

  function ingestMarketRows(rows, clear) {
    if (clear) state.marketItems.clear();
    const list = Array.isArray(rows)
      ? rows
      : rows && typeof rows === 'object'
        ? Object.entries(rows).map(([itemId, row]) => ({ itemId, ...(row || {}) }))
        : [];
    list.forEach((row) => {
      if (!row || !row.itemId) return;
      // 游戏里的 ask/买入价是你买入要付的价；bid/卖出价是你卖出能拿到的价。
      ingestMarketSide(row.itemId, 'buy', row.ask ?? row.buy ?? row.offers);
      ingestMarketSide(row.itemId, 'sell', row.bid ?? row.sell ?? row.bidOffers);
      if (row.recent?.median != null) ingestMarketTrade(row.itemId, row.recent.median, row.recent.reliable, row.recent.trades);
    });
  }

  function ingestMarketView(view) {
    if (!view || typeof view !== 'object') return;
    const offers = marketGroups(view.offers);
    const bids = marketGroups(view.bidOffers);
    offers.forEach((group) => {
      if (!group || !group.itemId) return;
      const list = Array.isArray(group.offers)
        ? group.offers
        : group.offers && typeof group.offers === 'object'
          ? Object.values(group.offers)
          : [group];
      const best = list
        .map((offer) => offerPrice(offer, 'sell'))
        .filter((value) => value != null)
        .sort((a, b) => a - b)[0];
      if (best == null) return;
      const qty = list.reduce((sum, offer) => sum + (offerQuantity(offer) || 0), 0);
      ingestMarketSide(group.itemId, 'buy', { unitPrice: best, quantity: qty || undefined });
    });
    bids.forEach((group) => {
      if (!group || !group.itemId) return;
      const list = Array.isArray(group.offers)
        ? group.offers
        : group.offers && typeof group.offers === 'object'
          ? Object.values(group.offers)
          : [group];
      const best = list
        .map((offer) => offerPrice(offer, 'buy'))
        .filter((value) => value != null)
        .sort((a, b) => b - a)[0];
      if (best == null) return;
      const qty = list.reduce((sum, offer) => sum + (offerQuantity(offer) || 0), 0);
      ingestMarketSide(group.itemId, 'sell', { unitPrice: best, quantity: qty || undefined });
    });
    // view.prices.last 是最近一笔成交价，不能当作当前买价/卖价；7 日成交价只取
    // market_summary 的 recent.median（可靠时），避免把 1 灵石成交当成盘口。
    state.marketMessages += 1;
    state.marketAt = Date.now();
    const tax = Number(view.taxPercent);
    if (Number.isFinite(tax) && tax >= 0 && tax <= 50) state.marketTaxPercent = tax;
  }

  if (NativeWebSocket) {
    try {
      page.WebSocket = new Proxy(NativeWebSocket, {
        construct(target, args) {
          const ws = new target(...args);
          state.sockets += 1;
          state.socket = ws;
          let gameHandler = null;
          let onmessagePatched = false;
          try {
            // 游戏用 ws.onmessage 接收帧。接管这个赋值，把本地筛选后的帧再交给它，
            // 这样不用向服务器发任何额外数据，也不影响其他监听器。
            Object.defineProperty(ws, 'onmessage', {
              configurable: true,
              enumerable: true,
              get() { return gameHandler; },
              set(handler) { gameHandler = typeof handler === 'function' ? handler : null; },
            });
            onmessagePatched = true;
          } catch (error) {
            onmessagePatched = false;
          }
          const bridge = {
            deliver(message) {
              if (!gameHandler) return false;
              const raw = typeof message === 'string' ? message : JSON.stringify(message);
              try {
                gameHandler.call(ws, { data: raw, type: 'message', target: ws, currentTarget: ws });
                return true;
              } catch (error) {
                console.error('[天机阁] 同屏玩家消息处理失败', error);
                return false;
              }
            },
          };
          ws.addEventListener('close', () => {
            if (state.socket === ws) state.socket = null;
          });
          ws.addEventListener('message', (event) => {
            if (typeof event.data !== 'string') return;
            let parsed = null;
            try {
              parsed = JSON.parse(event.data);
            } catch (error) {}
            onFrame(event.data, parsed);
            if (parsed && parsed.t === 'welcome') activeGameBridge = bridge;
            const out = teamTransformFrame(parsed, event.data);
            if (!onmessagePatched) return;
            const delivered = bridge.deliver(out);
            if (delivered) teamFlushPendingSync();
          });
          schedulePanelUpdate();
          return ws;
        },
      });
    } catch (e) {
      // 如果 Proxy 被限制，退回原型监听。
      const origAdd = NativeWebSocket.prototype.addEventListener;
      NativeWebSocket.prototype.addEventListener = function (type, listener, options) {
        if (type === 'message') {
          const wrapped = function (event) {
            state.socket = this;
            if (typeof event.data === 'string') onFrame(event.data);
            return listener.call(this, event);
          };
          return origAdd.call(this, type, wrapped, options);
        }
        return origAdd.call(this, type, listener, options);
      };
    }
  }

  // 在疑似坊市对象里递归寻找 itemId + price 的组合。
  function scanMarket(root) {
    if (!root || typeof root !== 'object') return;
    const keyHint = Object.keys(root).some((k) => /market|offer|listing|order|shop|trade|stall/i.test(k));
    let found = 0;

    function walk(value, path, depth) {
      if (!value || typeof value !== 'object' || depth > 8) return;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length && i < 400; i += 1) walk(value[i], path + '[]', depth + 1);
        return;
      }
      const keys = Object.keys(value);
      const hasItem = keys.some((k) => /^(itemId|item_id|itemName|item)$/.test(k));
      const hasPrice = keys.some((k) => /^(price|unitPrice|buyPrice|sellPrice|buy|sell|cost|bid|ask)$/.test(k));
      const pathLooksMarket = /market|offer|listing|order|shop|trade|stall|buy|sell|ask|bid/i.test(path);
      if (hasItem && hasPrice && (pathLooksMarket || keyHint || value.unitPrice != null)) {
        const item = value.item && typeof value.item === 'object' ? value.item : null;
        const id = value.itemId || value.item_id || (typeof value.item === 'string' ? value.item : item && (item.id || item.itemId));
        const name = value.itemName || value.name || (item && (item.name || item.itemName));
        if (!name && !id) return;
        const buy = firstNumber(value.buyPrice, value.ask, value.buy);
        const sell = firstNumber(value.sellPrice, value.bid, value.sell);
        const single = firstNumber(value.unitPrice, value.price, value.cost);
        if (buy == null && sell == null && single == null) return;
        const side = String(value.side || value.kind || value.type || '').toLowerCase();
        const qty = firstNumber(value.quantity, value.remaining, value.qty, value.count);
        const key = id || name;
        const row = state.marketItems.get(key) || { id, name: name || id, buy: undefined, sell: undefined, buyQty: undefined, sellQty: undefined };
        if (buy != null) {
          row.buy = buy;
          const q = firstNumber(value.buyQty, value.bidQty);
          if (q != null) row.buyQty = q;
        }
        if (sell != null) {
          row.sell = sell;
          const q = firstNumber(value.sellQty, value.askQty);
          if (q != null) row.sellQty = q;
        }
        if (buy == null && sell == null) {
          if (/buy|bid|purchase/.test(side)) {
            row.buy = single;
            if (qty != null) row.buyQty = qty;
          } else if (/sell|ask|offer/.test(side)) {
            row.sell = single;
            if (qty != null) row.sellQty = qty;
          } else {
            // 没有方向时，先按卖价处理（坊市最常见的展示方式）。
            if (row.sell == null) row.sell = single;
            if (row.buy == null) row.buy = single;
            if (qty != null) row.sellQty = qty;
          }
        }
        state.marketItems.set(key, row);
        found += 1;
        return;
      }
      for (const key of keys) {
        if (keys.length > 80) break;
        const child = value[key];
        if (child && typeof child === 'object') walk(child, path + '.' + key, depth + 1);
      }
    }

    walk(root, 'root', 0);
    if (found) {
      state.marketAt = Date.now();
      state.marketMessages += 1;
    }
  }

  function firstNumber(...args) {
    for (const value of args) {
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim())) return Number(value);
    }
    return null;
  }

  function readSectBlessing() {
    const root = document.querySelector('.sect-window');
    if (!root) return null;
    const cards = Array.from(root.querySelectorAll('article.quest-order'));
    for (const card of cards) {
      const text = (card.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || !text.includes('生效至') || text.includes('未点亮')) continue;
      const match = /(制作经验|采集高品质|猎妖额外掉落|山门灵气)\s*\+?\s*([\d.]+)/.exec(text);
      if (!match) continue;
      const type = match[1] === '制作经验'
        ? 'qiaogong'
        : match[1] === '采集高品质'
          ? 'fengnian'
          : match[1] === '猎妖额外掉落'
            ? 'zhanhuo'
            : 'juling';
      return { type, value: Number(match[2]) || 0, at: Date.now() };
    }
    return null;
  }

  function readRealmLabel() {
    const pattern = /^(?:炼气|筑基|金丹|元婴|化神|炼虚|合体|大乘|渡劫|飞升)(?:初期|中期|后期|圆满)?\s*[·・]?\s*[一二三四五六七八九十]+层/;
    const seal = document.querySelector('.realm-seal');
    const sealText = seal && seal.textContent ? seal.textContent.replace(/\s+/g, ' ').trim() : '';
    const sealMatch = pattern.exec(sealText);
    if (sealMatch) return sealMatch[0];
    const found = Array.from(document.querySelectorAll('span, div')).find((element) => {
      const value = (element.textContent || '').replace(/\s+/g, ' ').trim();
      return value.length <= 24 && pattern.test(value);
    });
    const foundMatch = found ? pattern.exec((found.textContent || '').replace(/\s+/g, ' ').trim()) : null;
    return foundMatch ? foundMatch[0] : '';
  }

  // ── Build snapshot ──────────────────────────────────────────
  function buildPayload(importId) {
    const save = state.save || {};
    const welcome = state.welcome || {};
    const role = welcome.account || welcome.self || {};
    const skills = {};
    const skillXp = {};
    if (save.skills && typeof save.skills === 'object') {
      Object.keys(save.skills).forEach((key) => {
        const value = save.skills[key];
        if (typeof value === 'number') {
          skillXp[key] = value;
          skills[key] = skillLevelFromXp(value);
        }
      });
    }
    const inventory = {};
    if (save.inventory && typeof save.inventory === 'object') {
      Object.keys(save.inventory).forEach((key) => {
        const value = save.inventory[key];
        if (typeof value === 'number') inventory[key] = value;
      });
    }
    const quests = [];
    const q = save.quests || {};
    ['daily', 'weekly'].forEach((kind) => {
      const group = q[kind];
      if (!group || !Array.isArray(group.entries)) return;
      group.entries.forEach((entry, index) => {
        quests.push({
          id: entry.id || `${kind}-${index}`,
          kind,
          title: entry.title || questTitle(entry, kind),
          progress: entry.progress || 0,
          target: entry.target || 1,
          reward: `${entry.stones || 0} 灵石 · ${entry.xp || 0} 经验`,
        });
      });
    });
    const marketItems = Array.from(state.marketItems.values()).filter((item) => item.name || item.id);
    return {
      kind: 'xxidle-tianji',
      version: 1,
      exportedAt: Date.now(),
      character:
        state.save || state.welcome
          ? {
              gameId: String(role.id || welcome.self?.id || save.id || '') || undefined,
              name: role.name || welcome.self?.name || '无名修士',
              realmId: save.realm?.id || 'ningqi',
              stage: save.realm?.stage || 1,
              cultivation: save.realm?.cultivation || 0,
              realmName: readRealmLabel() || undefined,
              skills,
              skillXp,
              skillMode: 'xp',
              stones: save.currency?.spiritStones || 0,
              inventory,
              carried: save.carried || {},
              storage: save.storage || {},
              gear: save.gearInstances || save.gear || null,
              gearWear: save.gearWear || null,
              equipment: save.equipment || null,
              meals: save.meals || (save.foodEffect ? [save.foodEffect] : null),
              feast: save.feast || null,
              tea: save.tea || null,
              celebrationBuff: save.celebrationBuff || null,
              collection: save.collection || null,
              membership: save.membership || null,
              skillXpRemainders: save.skillXpRemainders || null,
              activeTask: save.task || null,
              world: welcome.world || welcome.worldBuffs || welcome.effects || welcome.activeBuffs || welcome.buffs || null,
              insightLevel: save.insightLevel ?? welcome.account?.insightLevel ?? welcome.insightLevel ?? null,
              fortuneIncense: save.fortuneIncense || null,
              worldAltar: welcome.worldAltar || welcome.world?.worldAltar || null,
              bestiary: save.bestiary || null,
              sect: state.sect || null,
              sectBlessing: readSectBlessing() || undefined,
              vitals: { health: save.vitals?.health || 0, mana: save.vitals?.mana || 0 },
              quests,
              source: 'userscript',
            }
          : undefined,
      market: marketItems.length ? { at: state.marketAt || Date.now(), items: marketItems } : undefined,
      meta: {
        importId: importId || `sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        bridgeProtocol: BRIDGE_PROTOCOL,
        scriptVersion: SCRIPT_VERSION,
        socketCount: state.sockets,
        messageTypes: state.types,
        marketMessages: state.marketMessages,
        marketTaxPercent: state.marketTaxPercent,
        bonuses: state.bonuses,
        monsterTuning: state.monsterTuning,
        combatEvents: state.events,
        marketView: state.marketMessages > 0,
        capturedAt: new Date().toISOString(),
      },
    };
  }

  function getSiteUrl() {
    return SITE_DEFAULT;
  }

  function copyJson(payload) {
    const text = JSON.stringify(payload);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        () => true,
        () => false,
      );
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (e) {}
    area.remove();
    return Promise.resolve(ok);
  }

  function downloadJson(payload) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xxidle-tianji-${new Date().toISOString().slice(0, 10)}.json`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function sync() {
    const payload = buildPayload();
    if (!payload.character && !payload.market) {
      showStatus('还没有捕获到数据。请先进入游戏；如要行情，请打开坊市。', true);
      return;
    }
    const url = getSiteUrl();
    let origin;
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error('bad protocol');
      origin = parsed.origin;
    } catch (e) {
      showStatus('天机阁地址无效，请填写完整网址（如 https://example.com/）。', true);
      return;
    }
    const win = page.open(url, '_blank');
    if (!win) {
      copyJson(payload).then((ok) => showStatus(ok ? '弹窗被拦截，已复制 JSON，请到天机阁粘贴导入。' : '弹窗被拦截，复制失败，请手动下载 JSON。', !ok));
      return;
    }
    let attempts = 0;
    let done = false;
    showStatus('已打开天机阁，正在发送数据…');
    const timer = setInterval(() => {
      if (done) return;
      try {
        win.postMessage({ type: 'XXIDLE_TIANJI_SNAPSHOT', payload }, origin);
      } catch (e) {}
      attempts += 1;
      if (attempts >= 12) {
        clearInterval(timer);
        showStatus('已发送。若天机阁没有提示导入，请用「复制 JSON」手动导入。');
      }
    }, 500);

    const onAck = (event) => {
      if (event.origin !== origin) return;
      if (!event.data || event.data.type !== 'XXIDLE_TIANJI_ACK') return;
      done = true;
      clearInterval(timer);
      if (event.data.ok) showStatus('同步成功：角色与行情已写入天机阁。');
      else showStatus('天机阁返回错误：' + (event.data.message || '导入失败'), true);
      page.removeEventListener('message', onAck);
    };
    page.addEventListener('message', onAck);
  }

  // ── UI (shadow DOM) ─────────────────────────────────────────
  const host = document.createElement('div');
  host.id = 'tianji-host';
  host.style.cssText = 'position:fixed;right:16px;bottom:92px;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Microsoft YaHei", "PingFang SC", sans-serif; }
      .site-btn {
        position: fixed; top: 180px; right: 14px; z-index: 2147483000;
        height: 32px; padding: 0 13px; border-radius: 10px;
        border: 1px solid rgba(94,234,212,.45);
        background: linear-gradient(180deg, rgba(18,34,30,.96), rgba(9,16,14,.98));
        color: #7ff0dc; font-size: 12px; letter-spacing: .08em; cursor: grab;
        display: flex; align-items: center; justify-content: center;
        box-shadow: 0 8px 26px rgba(0,0,0,.4), 0 0 22px rgba(94,234,212,.08);
        touch-action: none; user-select: none;
      }
      .site-btn:active { cursor: grabbing; }
      .site-btn:hover { border-color: #5eead4; color: #d9fff8; }
      .panel {
        display: none; width: 310px; margin-bottom: 8px; padding: 12px;
        border-radius: 14px; border: 1px solid rgba(94,234,212,.3);
        background: rgba(8,14,12,.97); color: #dce9e2; box-shadow: 0 18px 60px rgba(0,0,0,.5);
        backdrop-filter: blur(12px);
      }
      .panel.open { display: block; }
      .head { display:flex; align-items:center; justify-content:space-between; gap: 8px; }
      .title { font-size: 15px; color:#e8f5ef; letter-spacing:.08em; }
      .sub { font-size: 10px; color:#7f968b; margin-top:2px; }
      .x { background:none; border:0; color:#7f968b; font-size:16px; cursor:pointer; padding:2px 4px; }
      .status { margin-top:10px; padding:8px; border-radius:8px; background:rgba(94,234,212,.05); border:1px solid rgba(94,234,212,.12); font-size:10.5px; line-height:1.7; }
      .row { display:flex; justify-content:space-between; gap:8px; color:#8da69b; }
      .row b { color:#dce9e2; font-weight:500; text-align:right; }
      .actions { display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-top:10px; }
      .actions button, .actions a {
        height:28px; border-radius:7px; border:1px solid rgba(255,255,255,.12); background:rgba(255,255,255,.03);
        color:#c9d8d1; font-size:10.5px; cursor:pointer; display:flex; align-items:center; justify-content:center; text-decoration:none;
      }
      .actions button:hover, .actions a:hover { border-color:rgba(94,234,212,.45); color:#5eead4; }
      .actions .primary { grid-column:1/-1; height:34px; background:linear-gradient(180deg,#5eead4,#3fc9b6); color:#07110e; border:0; font-weight:600; font-size:12px; }
      .field { margin-top:8px; }
      .field label { display:block; font-size:9.5px; color:#7f968b; margin-bottom:3px; }
      .field input { width:100%; height:26px; border-radius:6px; border:1px solid rgba(255,255,255,.12); background:rgba(0,0,0,.3); color:#dce9e2; padding:0 7px; font-size:10.5px; outline:none; }
      .msg { margin-top:8px; font-size:10px; line-height:1.6; color:#d6b06b; min-height:16px; }
      .hint { margin-top:6px; font-size:9px; color:#6d8278; line-height:1.6; }
    </style>
    <button class="site-btn" id="open-site" title="打开天机阁">天机阁</button>
  `;

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const siteBtn = shadow.getElementById('open-site');

  const BUTTON_POS_KEY = 'tianji-site-button-pos-v1';
  function clampButtonPosition(left, top) {
    const rect = siteBtn.getBoundingClientRect();
    const maxLeft = Math.max(4, window.innerWidth - rect.width - 4);
    const maxTop = Math.max(4, window.innerHeight - rect.height - 4);
    return {
      left: Math.min(Math.max(4, left), maxLeft),
      top: Math.min(Math.max(4, top), maxTop),
    };
  }
  function placeButton(left, top) {
    const pos = clampButtonPosition(left, top);
    siteBtn.style.left = `${pos.left}px`;
    siteBtn.style.top = `${pos.top}px`;
    siteBtn.style.right = 'auto';
  }
  try {
    const saved = JSON.parse(localStorage.getItem(BUTTON_POS_KEY) || 'null');
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) placeButton(saved.left, saved.top);
  } catch (e) {}

  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;
  let suppressClick = false;
  siteBtn.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const rect = siteBtn.getBoundingClientRect();
    dragging = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    startLeft = rect.left;
    startTop = rect.top;
    siteBtn.style.cursor = 'grabbing';
    try { siteBtn.setPointerCapture(event.pointerId); } catch (e) {}
  });
  siteBtn.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    moved = true;
    placeButton(startLeft + dx, startTop + dy);
  });
  function finishDrag(event) {
    if (!dragging) return;
    dragging = false;
    siteBtn.style.cursor = 'grab';
    try { siteBtn.releasePointerCapture(event.pointerId); } catch (e) {}
    if (moved) {
      const rect = siteBtn.getBoundingClientRect();
      try { localStorage.setItem(BUTTON_POS_KEY, JSON.stringify({ left: rect.left, top: rect.top })); } catch (e) {}
      suppressClick = true;
      window.setTimeout(() => { suppressClick = false; }, 250);
    }
  }
  siteBtn.addEventListener('pointerup', finishDrag);
  siteBtn.addEventListener('pointercancel', finishDrag);
  window.addEventListener('resize', () => {
    if (!siteBtn.style.left) return;
    const rect = siteBtn.getBoundingClientRect();
    placeButton(rect.left, rect.top);
  });

  siteBtn.addEventListener('click', (event) => {
    if (suppressClick) {
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const opened = window.open(getSiteUrl(), '_blank');
    if (opened) opened.opener = null;
  });

  function showStatus() {
    // 面板已移除；保留空实现给兼容旧内部调用。
  }

  function schedulePanelUpdate() {
    // 面板已移除。
  }

  // 百艺道图是普通 DOM。打开并选中工作后，从可见文本读取面板已经算好的加成；
  // 不依赖存档字段，避免不同账号/道具/食物来源差异。
  function scanGameBonuses() {
    if (!document.body) return;
    const text = document.body.innerText || '';
    if (!text.includes('等级加快') && !text.includes('工具加快')) return;
    const level = /等级加快\s*\+?\s*([\d.]+)\s*%/.exec(text);
    const tool = /工具加快\s*\+?\s*([\d.]+)\s*%/.exec(text);
    const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
    const xpLine =
      lines.find((line) => /当前经验(?:增益|加成)/.test(line)) ??
      lines.find((line) => /经验(?:增益|加成)\s*\+?\s*[\d.]+%/.test(line)) ??
      lines.find((line) => /经验\s*\+?\s*[\d.]+%/.test(line) && !/灵膳|食物|钓鱼经验|采矿经验|制作经验|技能经验/.test(line));
    const xp = xpLine ? /经验(?:增益|加成)?\s*\+?\s*([\d.]+)\s*%/.exec(xpLine) : null;
    if (!level && !tool && !xp) return;
    const next = {
      levelSpeed: level ? Number(level[1]) : 0,
      toolSpeed: tool ? Number(tool[1]) : 0,
      xpPercent: xp ? Number(xp[1]) : 0,
      capturedAt: Date.now(),
    };
    const old = state.bonuses;
    if (old && old.levelSpeed === next.levelSpeed && old.toolSpeed === next.toolSpeed && old.xpPercent === next.xpPercent) return;
    state.bonuses = next;
    schedulePanelUpdate();
    scheduleSnapshotSave();
  }

  // ── 动作剩余时间（仓库往返 / 资源点距离 / 飞剑速度）──────────
  const ETA_LINE_ID = 'tianji-eta-line';
  const ETA_REALMS = ['ningqi', 'zhuji', 'jindan', 'yuanying', 'huashen', 'lianxu', 'heti', 'dacheng', 'dujie'];
  const ETA_FLY_SPEED = 6;
  const ETA_GROUND_SPEED = 4;
  const ETA_SPEED_CAP = 0.1;
  const ETA_POUCH_SLOTS = {
    qiankun_pouch_1: 2,
    qiankun_pouch_2: 4,
    qiankun_pouch_3: 6,
    qiankun_pouch_4: 9,
    qiankun_pouch_5: 12,
  };
  const eta = {
    el: null,
    row: null,
    observer: null,
    key: '',
    snapshotAt: 0,
    settledAt: 0,
    settledAtAt: 0,
    workId: '',
    generation: 0,
    completed: -1,
    completedAt: 0,
    domCompleted: -1,
    nextFindAt: 0,
    text: '',
    speed: null,
    mismatch: '',
    journey: null,
    phase: '',
    phaseAt: 0,
    tripStartAt: 0,
    tripStartDone: 0,
    tripNodeId: '',
    lastTripDone: 0,
    depAt: 0,
    retAt: 0,
    tripSamples: [],
    itemSamples: [],
    learnedTripMs: 0,
    learnedItemsPerTrip: 0,
  };
  const etaSkill = {
    el: null,
    anchor: null,
    text: '',
  };

  function etaPad(value) {
    return String(value).padStart(2, '0');
  }

  function etaDuration(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return hours > 0 ? `${hours}:${etaPad(minutes)}:${etaPad(seconds)}` : `${etaPad(minutes)}:${etaPad(seconds)}`;
  }

  function etaClock(ts) {
    const date = new Date(ts);
    const now = new Date();
    const time = `${etaPad(date.getHours())}:${etaPad(date.getMinutes())}:${etaPad(date.getSeconds())}`;
    return date.toDateString() === now.toDateString() ? time : `${date.getMonth() + 1}-${date.getDate()} ${time}`;
  }

  function etaRealmRank(id) {
    return ETA_REALMS.indexOf(String(id || '').toLowerCase());
  }

  function etaCanFlyRealm(save) {
    const realm = save && save.realm;
    if (!realm || typeof realm !== 'object') return false;
    const rank = etaRealmRank(realm.id);
    const target = etaRealmRank('zhuji');
    if (rank < 0 || target < 0) return false;
    return rank > target || (rank === target && (Number(realm.stage) || 0) >= 1);
  }

  function etaSwordInfo(save) {
    const sword = save && save.sword;
    const raw = typeof sword === 'string'
      ? sword
      : sword && typeof sword === 'object'
        ? String(sword.id || sword.instanceId || '')
        : '';
    const match = /~d(\d+)/.exec(raw);
    return {
      id: raw,
      present: !!raw,
      durability: match ? Number(match[1]) : raw ? 100 : 0,
    };
  }

  function etaSwordBonus(save) {
    let bonus = Number(save && save.swordBonus) || 0;
    const gear = save && save.gearInstances;
    if (gear && typeof gear === 'object') {
      for (const instance of Object.values(gear)) {
        const affixes = instance && instance.affixes;
        if (!Array.isArray(affixes)) continue;
        for (const affix of affixes) {
          if (!affix || !/speed|move/i.test(String(affix.id || ''))) continue;
          const value = Number(affix.value) || 0;
          bonus += value > 1 ? value / 100 : value;
        }
      }
    }
    return Math.max(0, Math.min(ETA_SPEED_CAP, bonus));
  }

  function etaMovementRank(save) {
    const collection = save && save.collection;
    const ranks = collection && collection.ranks;
    return Number(ranks && ranks.movement) || 0;
  }

  function etaMembershipActive(save) {
    const raw = save && save.membership;
    const at = Number(save && save.settledAt) || Date.now();
    if (Array.isArray(raw)) return raw.some((row) => etaActiveAt(row, at));
    if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.list)) return raw.list.some((row) => etaActiveAt(row, at));
      return etaActiveAt(raw, at);
    }
    return false;
  }

  function etaBagInfo(save) {
    const pouch = String((save && save.pouch) || '').split('~')[0];
    const slots = ETA_POUCH_SLOTS[pouch] || 0;
    const membership = etaMembershipActive(save) ? 10 : 0;
    const capacity = 28 + slots + membership;
    const inventory = (save && save.inventory) || {};
    const carried = (save && save.carried) || {};
    let foodSlots = 0;
    for (const qty of Object.values(carried)) {
      const value = Math.max(0, Number(qty) || 0);
      if (value > 0) foodSlots += Math.ceil(value / 10);
    }
    let used = foodSlots;
    for (const qty of Object.values(inventory)) used += Math.max(0, Number(qty) || 0);
    return {
      capacity,
      used,
      free: Math.max(0, capacity - used),
      foodSlots,
      slots,
      membership,
    };
  }

  function etaActiveAt(value, at) {
    if (!value || typeof value !== 'object') return false;
    if (typeof value.startsAt === 'number' && value.startsAt > at) return false;
    if (typeof value.expiresAt === 'number' && value.expiresAt <= at) return false;
    return true;
  }

  function etaSpeedBuff(save, at) {
    if (!save) return 0;
    const sources = [];
    if (Array.isArray(save.meals)) sources.push(...save.meals);
    for (const key of ['tea', 'celebrationBuff', 'feast']) {
      if (save[key] && typeof save[key] === 'object') sources.push(save[key]);
    }
    const world = save.world;
    if (Array.isArray(world)) sources.push(...world);
    else if (world && typeof world === 'object') {
      if (Array.isArray(world.effects)) sources.push(...world.effects);
      if (Array.isArray(world.buffs)) sources.push(...world.buffs);
    }
    let buff = 0;
    for (const row of sources) {
      if (!etaActiveAt(row, at)) continue;
      const kind = String(row.id || row.kind || row.source || '');
      for (const key of ['moveSpeed', 'movementSpeed', 'speed']) {
        if (!(key in row)) continue;
        if (key === 'speed' && !/move|travel|speed/i.test(kind)) continue;
        const value = Number(row[key]);
        if (Number.isFinite(value) && value !== 0) buff += value > 1 ? value / 100 : value;
      }
    }
    return buff;
  }

  function etaDeriveSpeed(save) {
    const sword = etaSwordInfo(save);
    const canFly = sword.present && sword.durability > 1 && etaCanFlyRealm(save) && (!save || save.swordFlight !== false);
    const bonus = etaSwordBonus(save);
    const flying = ETA_FLY_SPEED * (1 + bonus);
    const movement = etaMovementRank(save);
    const buff = etaSpeedBuff(save, Number(save && save.settledAt) || Date.now());
    const ground = ETA_GROUND_SPEED * (1 + movement / 100 + buff);
    return {
      canFly,
      fly: canFly,
      speed: canFly ? flying : ground,
      flying,
      ground,
      bonus,
      movement,
      buff,
      durability: sword.durability,
      sword: sword.id,
      source: canFly ? 'sword' : 'ground',
    };
  }

  function etaPathLength(waypoints) {
    if (!Array.isArray(waypoints) || waypoints.length < 4) return 0;
    let total = 0;
    for (let index = 2; index < waypoints.length; index += 2) {
      const dx = Number(waypoints[index]) - Number(waypoints[index - 2]);
      const dy = Number(waypoints[index + 1]) - Number(waypoints[index - 1]);
      if (Number.isFinite(dx) && Number.isFinite(dy)) total += Math.hypot(dx, dy);
    }
    return total;
  }

  function etaMotion(motion, derived) {
    if (!motion || typeof motion !== 'object') return null;
    const length = etaPathLength(motion.waypoints);
    const pathSpeed = Number(motion.speed) || 0;
    const pathFly = motion.fly === true;
    let speed = pathSpeed || (derived ? derived.speed : ETA_FLY_SPEED);
    let fly = pathSpeed > 0 ? pathFly : !!(derived && derived.fly);
    let mismatch = '';
    if (derived) {
      if (!pathSpeed) {
        speed = derived.speed;
        fly = derived.fly;
      } else if (pathFly !== derived.fly) {
        speed = derived.speed;
        fly = derived.fly;
        mismatch = 'fly';
      } else if (Math.abs(pathSpeed - derived.speed) > Math.max(0.15, derived.speed * 0.1)) {
        // 同一套飞行/地面状态但速度对不上：路径是客户端实际算出来的，先信路径，
        // 只把差异记下来，避免反推公式漏掉 buff 时把 ETA 改坏。
        mismatch = 'speed';
      }
    }
    return {
      length,
      speed,
      fly,
      ms: speed > 0 ? (length / speed) * 1000 : 0,
      mismatch,
    };
  }

  function etaJourney(task, derived) {
    const journey = task && (task.journey || task.crafting);
    if (!journey || typeof journey !== 'object') return null;
    const transfer = Number(journey.transferMs || journey.depositMs) || 2000;
    const finish = journey.finishAfterTransfer === true;
    const spots = Array.isArray(journey.spots) ? journey.spots : [];
    const list = [];
    for (const spot of spots) {
      if (!spot || typeof spot !== 'object') continue;
      const to = etaMotion(spot.toWarehouse, derived);
      const from = etaMotion(spot.fromWarehouse, derived);
      if (!to || !from) continue;
      list.push({
        nodeId: spot.nodeId || '',
        weight: Number(spot.weight) || 1,
        to,
        from,
        tripMs: to.ms + transfer + from.ms,
      });
    }
    if (!list.length) {
      const to = etaMotion(journey.toWarehouse, derived);
      const from = etaMotion(journey.fromWarehouse, derived);
      if (to && from) {
        list.push({
          nodeId: task.nodeId || '',
          weight: 1,
          to,
          from,
          tripMs: to.ms + transfer + from.ms,
        });
      }
    }
    if (!list.length) return null;
    const weightSum = list.reduce((sum, spot) => sum + spot.weight, 0) || 1;
    for (const spot of list) spot.share = spot.weight / weightSum;
    const current = list.find((spot) => spot.nodeId && spot.nodeId === task.nodeId)
      || list.find((spot) => spot.nodeId && spot.nodeId === journey.nodeId)
      || list[0];
    return {
      list,
      current,
      expected: list.reduce((sum, spot) => sum + spot.share * spot.tripMs, 0),
      transfer,
      finish,
      phase: journey.phase || '',
      endsAt: Number(journey.endsAt) || 0,
      nodeId: journey.nodeId || task.nodeId || '',
    };
  }

  function etaObservePhase(previous, current, journey, now) {
    const completed = Number(state.save && state.save.task && state.save.task.completed) || 0;
    if (current === 'to_warehouse' && previous !== 'to_warehouse') {
      const items = completed - (eta.lastTripDone || 0);
      if (items >= 20) {
        eta.itemSamples.push(items);
        if (eta.itemSamples.length > 5) eta.itemSamples.shift();
        const sortedItems = eta.itemSamples.slice().sort((a, b) => a - b);
        eta.learnedItemsPerTrip = sortedItems[Math.floor(sortedItems.length / 2)] || 0;
      }
      eta.lastTripDone = completed;
      eta.tripStartAt = now;
      eta.tripStartDone = completed;
      eta.tripNodeId = journey && journey.current ? journey.current.nodeId : '';
    }
    if (current === 'depositing' && previous !== 'depositing') eta.depAt = now;
    if (current === 'returning' && previous !== 'returning') eta.retAt = now;
    if (current === 'gathering' && ['to_warehouse', 'depositing', 'returning'].includes(previous) && eta.tripStartAt) {
      const tripMs = now - eta.tripStartAt;
      if (tripMs > 1000 && tripMs < 10 * 60 * 1000) {
        eta.tripSamples.push(tripMs);
        if (eta.tripSamples.length > 5) eta.tripSamples.shift();
        const sortedTrips = eta.tripSamples.slice().sort((a, b) => a - b);
        eta.learnedTripMs = sortedTrips[Math.floor(sortedTrips.length / 2)] || 0;
      }
      eta.tripStartAt = 0;
      eta.tripStartDone = 0;
    }
  }

  function etaUpdateContext(now) {
    const save = state.save;
    const task = save && save.task;
    if (!task || typeof task !== 'object') {
      eta.journey = null;
      eta.phase = '';
      return;
    }
    const derived = etaDeriveSpeed(save);
    eta.speed = derived;
    const journey = etaJourney(task, derived);
    eta.journey = journey;
    if (!journey) {
      eta.mismatch = '';
      eta.phase = '';
      return;
    }
    eta.mismatch = [
      journey.current && journey.current.to.mismatch,
      journey.current && journey.current.from.mismatch,
    ].filter(Boolean).join(',');
    const phase = journey.phase || '';
    if (phase !== eta.phase) {
      const previous = eta.phase;
      eta.phase = phase;
      eta.phaseAt = now;
      etaObservePhase(previous, phase, journey, now);
    }
  }

  function noteTaskFrame() {
    const save = state.save;
    const task = save && save.task;
    if (!task || typeof task !== 'object') return;
    const now = Date.now();
    const completed = Number(task.completed) || 0;
    const generation = Number(task.generation) || 0;
    if (generation !== eta.generation) {
      eta.generation = generation;
      eta.lastTripDone = 0;
      eta.tripStartAt = 0;
    }
    if (task.workId !== eta.workId) {
      eta.workId = task.workId || '';
      eta.completed = completed;
      eta.completedAt = now;
      eta.domCompleted = -1;
      eta.phase = '';
      eta.tripStartAt = 0;
      eta.tripStartDone = 0;
      eta.lastTripDone = 0;
      eta.tripSamples = [];
      eta.itemSamples = [];
      eta.learnedTripMs = 0;
      eta.learnedItemsPerTrip = 0;
    } else if (completed > eta.completed) {
      eta.completed = completed;
      eta.completedAt = now;
    }
    const key = [task.workId || '', task.cycleStartedAt || 0, task.cycleMs || 0, completed, save.settledAt || 0].join('|');
    if (key !== eta.key) {
      eta.key = key;
      eta.snapshotAt = now;
    }
    const settledAt = Number(save.settledAt) || 0;
    if (settledAt && settledAt !== eta.settledAt) {
      eta.settledAt = settledAt;
      eta.settledAtAt = now;
    }
    etaUpdateContext(now);
  }

  function etaCycleMs(task) {
    const base = Number(task && task.cycleMs) || 0;
    if (!base) return 0;
    const activity = state.save && state.save.activityCurrent;
    if (activity && activity.workId === task.workId) {
      const cycles = Number(activity.cycles) || 0;
      const worked = Number(activity.workedMs) || 0;
      if (cycles >= 3 && worked > 0) {
        const avg = worked / cycles;
        if (Number.isFinite(avg) && avg > 0) return Math.min(base * 3, Math.max(base * 0.5, avg));
      }
    }
    return base;
  }

  function etaNextAt(task, now) {
    const cycleMs = Number(task.cycleMs) || 0;
    const startedAt = Number(task.cycleStartedAt) || 0;
    const settledAt = Number(state.save && state.save.settledAt) || 0;
    if (cycleMs > 0 && startedAt > 0 && settledAt > 0 && eta.settledAtAt > 0 && now - eta.settledAtAt < 2000) {
      const delta = startedAt + cycleMs - settledAt;
      if (delta > -cycleMs * 2 && delta < cycleMs * 4) {
        let next = eta.snapshotAt + delta;
        const period = Number(task.cycleMs) || etaCycleMs(task) || cycleMs;
        if (next < now - cycleMs && period > 0) {
          next += Math.ceil((now - next) / period) * period;
        }
        return next;
      }
    }
    const period = Number(task.cycleMs) || etaCycleMs(task) || cycleMs;
    if (!period) return 0;
    return (eta.completedAt || eta.snapshotAt || now) + period;
  }

  function etaLocalTime(ts) {
    const settled = Number(state.save && state.save.settledAt) || 0;
    if (ts && settled && eta.settledAtAt) return eta.settledAtAt + (ts - settled);
    return ts;
  }

  function etaPhaseInfo(task, journey, cycleMs, now) {
    if (!journey || !journey.phase) return { working: true, phase: '', label: '' };
    const phase = journey.phase;
    const endsAt = etaLocalTime(journey.endsAt);
    const current = journey.current;
    const toMs = current ? current.to.ms : 0;
    const fromMs = current ? current.from.ms : 0;
    const transfer = journey.transfer;
    const finish = journey.finish;
    let label = '';
    let nextAt = 0;
    switch (phase) {
      case 'gathering':
      case 'crafting':
        return { working: true, phase, label: '' };
      case 'to_warehouse':
        label = '前往仓库';
        nextAt = (endsAt || now + toMs) + transfer + (finish ? 0 : fromMs) + cycleMs;
        break;
      case 'depositing':
        label = '存仓中';
        nextAt = (endsAt || now + transfer) + (finish ? 0 : fromMs) + cycleMs;
        break;
      case 'returning':
        label = '返回采集点';
        nextAt = (endsAt || now + fromMs) + cycleMs;
        break;
      case 'outbound':
        label = '前往采集点';
        nextAt = (endsAt || now + fromMs) + cycleMs;
        break;
      case 'withdrawing':
        label = '仓库取料';
        nextAt = (endsAt || now) + cycleMs;
        break;
      case 'to_workbench':
        label = '前往工作台';
        nextAt = (endsAt || now + fromMs) + cycleMs;
        break;
      case 'homeward':
        label = '回仓库';
        nextAt = (endsAt || now) + cycleMs;
        break;
      default:
        label = '动作切换中';
        nextAt = (endsAt || now) + cycleMs;
    }
    if (!nextAt || nextAt < now - cycleMs * 3) nextAt = now + cycleMs;
    return { working: false, phase, label, nextAt, endsAt };
  }

  function etaFindRow() {
    if (!document.body) return null;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || node.nodeValue.indexOf('已做') < 0) continue;
      let cursor = node.parentElement;
      let best = null;
      while (cursor && cursor !== document.body) {
        const text = cursor.textContent || '';
        if (text.length > 120) break;
        const rect = cursor.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && /已做\s*[\d,]+\s*\/\s*(?:∞|\d+)\s*份/.test(text)) {
          best = cursor;
          break;
        }
        cursor = cursor.parentElement;
      }
      if (!best) continue;
      // 直接用“已做…”所在的元素做锚点；它的父级通常是纵向 flex 列，
      // 在它后面插入就是同一列里的下一行（不要再往上爬到 taskcard-head 横排）。
      return best;
    }
    return null;
  }

  function etaReadDomProgress() {
    if (!eta.row || !eta.row.isConnected) return null;
    const match = /已做\s*([\d,]+)\s*\/\s*(∞|\d+)\s*份/.exec(eta.row.textContent || '');
    if (!match) return null;
    const completed = Number(match[1].replace(/,/g, ''));
    if (!Number.isFinite(completed)) return null;
    return { completed, quantity: match[2] === '∞' ? null : Number(match[2]) };
  }

  function etaEnsureLine(now) {
    if (eta.el && eta.el.isConnected && eta.row && eta.row.isConnected) return true;
    if (now < eta.nextFindAt) return false;
    const row = etaFindRow();
    if (!row) {
      eta.row = null;
      eta.nextFindAt = now + 1500;
      return false;
    }
    eta.nextFindAt = 0;
    if (!eta.el) {
      eta.el = document.createElement('div');
      eta.el.id = ETA_LINE_ID;
      eta.el.style.cssText = [
        'display:block',
        'box-sizing:border-box',
        'width:100%',
        'align-self:stretch',
        'margin:3px 0 0',
        'padding:0',
        'font-family:inherit',
        'font-size:11px',
        'font-weight:400',
        'line-height:15px',
        'letter-spacing:.02em',
        'color:#a89880',
        'text-align:left',
        'white-space:nowrap',
        'pointer-events:none',
        'user-select:none',
        'text-shadow:0 1px 2px rgba(0,0,0,.55)',
      ].join(';');
    }
    const parent = row.parentElement;
    let target = row;
    if (parent) {
      const style = getComputedStyle(parent);
      if (style.display.indexOf('flex') >= 0 && style.flexDirection.indexOf('row') === 0) target = parent;
    }
    target.insertAdjacentElement('afterend', eta.el);
    eta.row = row;
    eta.el.style.display = '';
    if (eta.observer) eta.observer.disconnect();
    if (target.parentElement) {
      eta.observer = new MutationObserver(() => {
        if (eta.el && !eta.el.isConnected) {
          eta.row = null;
          etaEnsureLine(Date.now());
        }
      });
      eta.observer.observe(target.parentElement, { childList: true });
    }
    return true;
  }

  function etaRender() {
    const save = state.save;
    const task = save && save.task;
    const now = Date.now();
    const taskQuantity = Number(task && task.quantity);
    const finite = Number.isFinite(taskQuantity) && taskQuantity > 0;
    if (!task || typeof task !== 'object' || !Number(task.cycleMs) || !finite || /^(?:hunt|fight)/i.test(String(task.workId || ''))) {
      if (eta.el) eta.el.style.display = 'none';
      return;
    }
    if (!etaEnsureLine(now)) {
      if (eta.el) eta.el.style.display = 'none';
      return;
    }
    const dom = etaReadDomProgress();
    if (dom && dom.completed !== eta.domCompleted) {
      if (eta.domCompleted >= 0) eta.completedAt = now;
      eta.domCompleted = dom.completed;
    }
    const derived = eta.speed || etaDeriveSpeed(save);
    const journey = eta.journey || etaJourney(task, derived);
    const baseCycle = Number(task.cycleMs) || etaCycleMs(task);
    const phase = etaPhaseInfo(task, journey, baseCycle, now);
    const completed = dom ? dom.completed : Number(task.completed) || 0;
    const left = taskQuantity - completed;
    const bag = etaBagInfo(save);
    const perTrip = eta.learnedItemsPerTrip >= 20
      ? eta.learnedItemsPerTrip
      : bag.capacity > 0
        ? Math.max(1, bag.capacity - bag.foodSlots)
        : 0;
    const tripMs = eta.learnedTripMs > 1000
      ? eta.learnedTripMs
      : journey && journey.current
        ? journey.current.tripMs
        : journey
          ? journey.expected
          : 0;
    let nextAt;
    let moving = false;
    let stale = false;
    if (phase.working) {
      const gap = now - (eta.completedAt || eta.snapshotAt || now);
      const tripEstimate = eta.learnedTripMs
        || (journey && journey.current ? journey.current.tripMs : journey ? journey.expected : baseCycle * 4);
      if (gap > baseCycle * 1.8 && gap < tripEstimate * 1.8 + baseCycle * 2) {
        moving = true;
        nextAt = (eta.completedAt || now) + tripEstimate + baseCycle;
      } else {
        nextAt = etaNextAt(task, now);
        stale = gap > baseCycle * 3 + 3000;
      }
    } else {
      nextAt = phase.nextAt;
    }
    const finishAtWarehouse = !phase.working && journey && journey.finish && (phase.phase === 'to_warehouse' || phase.phase === 'depositing');
    let futureTrips = 0;
    if (!finishAtWarehouse && perTrip > 0 && tripMs > 0 && left > 0) {
      if (phase.working && !moving) {
        const since = eta.lastTripDone > 0
          ? Math.max(0, completed - eta.lastTripDone)
          : completed % perTrip;
        let until = Math.max(0, perTrip - since);
        if (eta.lastTripDone === 0 && completed === 0 && bag.free > 0) until = Math.min(until, bag.free);
        if (left > until) futureTrips = Math.ceil((left - until) / perTrip);
      } else {
        futureTrips = Math.max(0, Math.ceil(left / perTrip) - 1);
      }
    }
    let remain = Math.max(0, (left - 1) * baseCycle + (nextAt - now) + futureTrips * tripMs);
    let text;
    if (left <= 0) {
      text = `本批已完成 · 共 ${completed} 份`;
    } else if (finishAtWarehouse) {
      const endAt = phase.phase === 'to_warehouse'
        ? (phase.endsAt || now) + journey.transfer
        : phase.endsAt || now;
      remain = Math.max(0, endAt - now);
      text = `到仓完成 · ${etaClock(endAt)}`;
    } else if (!phase.working) {
      const leg = Math.max(0, (phase.endsAt || now) - now);
      text = `${phase.label} ${etaDuration(leg)} · ${etaClock(now + remain)} 完成`;
    } else if (moving) {
      text = `仓库往返中 · ${etaClock(now + remain)} 完成`;
    } else if (stale) {
      text = '等待游戏同步…';
    } else {
      text = `剩余 ${etaDuration(remain)} · ${etaClock(now + remain)} 完成`;
    }
    eta.el.style.display = '';
    if (text !== eta.text) {
      eta.text = text;
      eta.el.textContent = text;
    }
  }

  function etaSkillEnsure(anchor) {
    if (!etaSkill.el) {
      etaSkill.el = document.createElement('p');
      etaSkill.el.id = 'tianji-skill-eta';
      etaSkill.el.style.cssText = [
        'margin:2px 0 0',
        'padding:0',
        'font-family:inherit',
        'font-size:11px',
        'font-weight:400',
        'line-height:15px',
        'letter-spacing:.02em',
        'color:#a89880',
        'text-align:left',
        'white-space:nowrap',
        'pointer-events:none',
        'user-select:none',
      ].join(';');
    }
    if (etaSkill.anchor !== anchor || etaSkill.el.previousElementSibling !== anchor || !etaSkill.el.isConnected) {
      anchor.insertAdjacentElement('afterend', etaSkill.el);
      etaSkill.anchor = anchor;
    }
    etaSkill.el.style.display = '';
  }

  function etaSkillRender() {
    const plan = document.querySelector('.ledger-plan');
    const mode = document.querySelector('#work-mode-quantity');
    const chosen = !!(mode && mode.classList.contains('chosen'));
    if (!plan || !chosen || plan.getBoundingClientRect().width <= 0) {
      if (etaSkill.el) etaSkill.el.style.display = 'none';
      return;
    }
    const anchor = [...plan.querySelectorAll('p')].find((node) => /采满\s*[\d,]+\s*份/.test(node.textContent || ''));
    if (!anchor) {
      if (etaSkill.el) etaSkill.el.style.display = 'none';
      return;
    }
    const input = plan.querySelector('.quantity-row input');
    const quantityText = /采满\s*([\d,]+)\s*份/.exec(anchor.textContent || '');
    const quantity = input && input.value !== ''
      ? Number(input.value) || 0
      : quantityText
        ? Number(quantityText[1].replace(/,/g, '')) || 0
        : 0;
    if (!(quantity > 0)) {
      if (etaSkill.el) etaSkill.el.style.display = 'none';
      return;
    }
    const info = document.querySelector('.ledger-info');
    const row = document.querySelector('.ledger-row.running.selected');
    const cycleMatch = /每份\s*([\d.]+)\s*秒/.exec((info && info.textContent) || '')
      || /每份\s*([\d.]+)\s*秒/.exec((row && row.textContent) || '');
    let cycle = cycleMatch ? Number(cycleMatch[1]) * 1000 : 0;
    if (!(cycle > 0)) cycle = Number(state.save && state.save.task && state.save.task.cycleMs) || 0;
    if (!(cycle > 0)) {
      if (etaSkill.el) etaSkill.el.style.display = 'none';
      return;
    }
    const save = state.save;
    const bag = etaBagInfo(save);
    const perTrip = eta.learnedItemsPerTrip >= 20
      ? eta.learnedItemsPerTrip
      : bag.capacity > 0
        ? Math.max(1, bag.capacity - bag.foodSlots)
        : 0;
    const tripMs = eta.learnedTripMs > 1000
      ? eta.learnedTripMs
      : eta.journey && eta.journey.current
        ? eta.journey.current.tripMs
        : 0;
    const trips = perTrip > 0 && tripMs > 0 && quantity > perTrip
      ? Math.ceil((quantity - perTrip) / perTrip)
      : 0;
    const total = quantity * cycle + trips * tripMs;
    const text = `预计 ${etaDuration(total)} · ${etaClock(Date.now() + total)} 完成`;
    etaSkillEnsure(anchor);
    if (text !== etaSkill.text) {
      etaSkill.text = text;
      etaSkill.el.textContent = text;
    }
  }

  // ── Notification settings ───────────────────────────────────
  const NOTIFY_SETTINGS_KEY = 'tianji-notify-settings-v1';
  const FARM_SEEN_KEY = 'tianji-farm-seen-v1';
  const CELEBRATION_SEEN_KEY = 'tianji-celebration-seen-v1';
  const CELEBRATION_TIERS = { 1: '同喜喜帖', 2: '九州礼花', 3: '万仙天灯' };
  const GUARD_REMAINING_KEY = 'tianji-guard-remaining-v1';
  const GUARD_DAILY_LIMIT = 3;
  const NOTIFY_DEFAULTS = { idle: true, idleSeconds: 60, farm: true, farmThreshold: 1, celebration: true, tribulation: true };
  let notifySettings = notifyReadSettings();
  let notifyStyleReady = false;
  let idleSince = 0;
  let idleNotified = false;
  let farmSeen = loadFarmSeen();
  let celebrationBusy = false;
  let celebrationTimer = 0;
  let guardDay = '';
  let guardRemaining = loadGuardRemaining();
  const chatSeen = new Set();
  let chatInitialized = false;

  function gameDayKey() {
    const serverTime = state.welcome && Number(state.welcome.serverTime)
      ? Number(state.welcome.serverTime)
      : Date.now();
    const day = new Date(serverTime - 5 * 3600 * 1000);
    return `${day.getUTCFullYear()}-${day.getUTCMonth() + 1}-${day.getUTCDate()}`;
  }

  function loadGuardRemaining() {
    guardDay = gameDayKey();
    try {
      const raw = JSON.parse(localStorage.getItem(GUARD_REMAINING_KEY) || '{}');
      if (raw.day !== guardDay) return GUARD_DAILY_LIMIT;
      const value = Number(raw.remaining);
      return Number.isFinite(value) ? Math.max(0, Math.min(GUARD_DAILY_LIMIT, value)) : GUARD_DAILY_LIMIT;
    } catch (e) {
      return GUARD_DAILY_LIMIT;
    }
  }

  function saveGuardRemaining() {
    try {
      localStorage.setItem(GUARD_REMAINING_KEY, JSON.stringify({ day: guardDay, remaining: guardRemaining }));
    } catch (e) { /* ignore */ }
  }

  function ensureGuardDay() {
    const day = gameDayKey();
    if (day === guardDay) return;
    guardDay = day;
    guardRemaining = GUARD_DAILY_LIMIT;
    saveGuardRemaining();
    updateNotifyTribulationPanel();
  }

  function updateGuardRemaining(value) {
    const next = Math.max(0, Math.min(GUARD_DAILY_LIMIT, Math.floor(Number(value) || 0)));
    if (next === guardRemaining) return;
    guardRemaining = next;
    saveGuardRemaining();
    updateNotifyTribulationPanel();
  }

  function updateGuardFromText(text) {
    const match = String(text || '').match(/今日剩\s*(\d+)\s*次/);
    if (match) updateGuardRemaining(Number(match[1]));
  }

  function loadFarmSeen() {
    try {
      const raw = JSON.parse(localStorage.getItem(FARM_SEEN_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((key) => typeof key === 'string') : [];
    } catch (e) {
      return [];
    }
  }

  function saveFarmSeen() {
    try {
      localStorage.setItem(FARM_SEEN_KEY, JSON.stringify(farmSeen));
    } catch (e) { /* ignore */ }
  }

  function loadCelebrationSeen() {
    try {
      const raw = JSON.parse(localStorage.getItem(CELEBRATION_SEEN_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((key) => typeof key === 'string') : [];
    } catch (e) {
      return [];
    }
  }

  function saveCelebrationSeen(seen) {
    try {
      localStorage.setItem(CELEBRATION_SEEN_KEY, JSON.stringify(seen));
    } catch (e) { /* ignore */ }
  }

  function notifyReadSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem(NOTIFY_SETTINGS_KEY) || '{}');
      return {
        idle: raw.idle !== false,
        idleSeconds: Math.max(5, Math.min(600, Math.floor(Number(raw.idleSeconds) || 60))),
        farm: raw.farm !== false,
        farmThreshold: Math.max(1, Math.min(99, Math.floor(Number(raw.farmThreshold) || 1))),
        celebration: raw.celebration !== false,
        tribulation: raw.tribulation !== false,
      };
    } catch (e) {
      return { ...NOTIFY_DEFAULTS };
    }
  }

  function notifySaveSettings() {
    try {
      localStorage.setItem(NOTIFY_SETTINGS_KEY, JSON.stringify(notifySettings));
    } catch (e) { /* ignore */ }
  }

  function notifyHasGm() {
    return typeof GM_notification === 'function';
  }

  function notifyPermission() {
    if ('Notification' in page) {
      try {
        return page.Notification.permission;
      } catch (e) {
        return 'unsupported';
      }
    }
    if (notifyHasGm()) return 'gm';
    return 'unsupported';
  }

  function notifySend(title, body, tag) {
    if ('Notification' in page) {
      if (page.Notification.permission !== 'granted') return false;
      try {
        const notification = new page.Notification(title, {
          body,
          tag: tag ? `tianji-${tag}` : undefined,
          silent: true,
          icon: `${SITE_DEFAULT}icon-192.png`,
        });
        notification.onclick = () => {
          try { page.focus(); } catch (e) { /* ignore */ }
          try { notification.close(); } catch (e) { /* ignore */ }
        };
        setTimeout(() => {
          try { notification.close(); } catch (e) { /* ignore */ }
        }, 8000);
        return true;
      } catch (e) {
        return false;
      }
    }
    if (notifyHasGm()) {
      try {
        GM_notification({
          title,
          text: body,
          image: `${SITE_DEFAULT}icon-192.png`,
          timeout: 8000,
          silent: true,
        });
        return true;
      } catch (e) {
        return false;
      }
    }
    return false;
  }

  async function notifyTest(statusEl) {
    if ('Notification' in page) {
      let permission = page.Notification.permission;
      if (permission !== 'granted') {
        try {
          permission = await page.Notification.requestPermission();
        } catch (e) {
          permission = 'denied';
        }
      }
      if (statusEl) statusEl.textContent = `浏览器通知：${permission === 'granted' ? '已允许' : permission === 'denied' ? '已拒绝' : '未授权'}`;
      if (permission === 'granted') {
        notifySend('天机阁 · 测试通知', '通知功能正常，静候、灵田成熟、喜帖和道友渡劫会按设置提醒。', 'test');
      }
      return;
    }
    if (notifyHasGm()) {
      const sent = notifySend('天机阁 · 测试通知', '通知功能正常，静候、灵田成熟、喜帖和道友渡劫会按设置提醒。', 'test');
      if (statusEl) statusEl.textContent = sent ? '已通过脚本管理器发送' : '通知发送失败';
      return;
    }
    if (statusEl) statusEl.textContent = '当前浏览器不支持通知';
  }

  function notifyEnsureStyle() {
    if (notifyStyleReady) return;
    const style = document.createElement('style');
    style.id = 'tianji-notify-style';
    style.textContent = [
      '.settings-window .tianji-notify-panel{display:none}',
      '.settings-window.tianji-notify-active .settings-content:not(.tianji-notify-panel){display:none}',
      '.settings-window.tianji-notify-active .tianji-notify-panel{display:block}',
      '.tianji-notify-title{margin:0 0 4px;font-size:15px}',
      '.tianji-notify-desc{margin:0 0 14px;font-size:12px;line-height:1.7;color:var(--muted,#a89880)}',
      '.tianji-notify-list{display:grid;gap:10px;margin-bottom:16px}',
      '.tianji-notify-list label{display:flex;align-items:flex-start;gap:9px;cursor:pointer;font-size:13px}',
      '.tianji-notify-list label span{display:flex;flex-direction:column;gap:2px}',
      '.tianji-notify-list label small{font-size:11px;line-height:1.5;color:var(--muted,#a89880)}',
      '.tianji-notify-list input{width:15px;height:15px;margin-top:2px;accent-color:var(--jade,#5eead4)}',
      '.tianji-notify-threshold{display:flex;align-items:center;gap:6px;margin:-4px 0 0 24px;font-size:12px;color:var(--muted,#a89880)}',
      '.tianji-notify-threshold input{width:58px;height:28px;padding:0 6px;text-align:right;border:1px solid var(--line,#3a352a);border-radius:5px;background:var(--panel2,#1b1811);color:var(--ink,#eedfbf)}',
      '.tianji-notify-guard{margin:-4px 0 4px;font-size:12px;color:var(--muted,#a89880)}',
      '.tianji-notify-guard input{width:44px;height:26px;margin:0 4px;padding:0 4px;text-align:center;border:1px solid var(--line,#3a352a);border-radius:5px;background:var(--panel2,#1b1811);color:var(--ink,#eedfbf)}',
      '.tianji-notify-guard-note{margin:0 0 10px;font-size:11px;line-height:1.5;color:var(--muted,#a89880)}',
      '.tianji-notify-tribulation-list{display:grid;gap:4px;margin-bottom:12px;font-size:12px}',
      '.tianji-notify-tribulation-item{line-height:1.6;color:var(--ink,#eedfbf)}',
      '.tianji-notify-tribulation-item b{color:var(--jade,#5eead4);font-weight:500}',
      '.tianji-notify-tribulation-empty{font-size:12px;color:var(--muted,#a89880)}',
      '.tianji-notify-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}',
      '.tianji-notify-actions [data-notify-status]{font-size:11px;color:var(--muted,#a89880)}',
      '.settings-tabs #tianji-notify-tab.on{color:var(--gold,#d6b06b);background:rgba(214,176,107,.12)}',
      '.settings-window.tianji-notify-ready .settings-tabs{gap:2px}',
      '.settings-window.tianji-notify-ready .settings-tabs button{padding-left:8px;padding-right:8px}',
      '.settings-window.tianji-notify-ready .window-close{flex:0 0 auto}',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
    notifyStyleReady = true;
  }

  function notifyBindPanel(panel) {
    if (!panel || panel.dataset.tianjiBound === '1') return;
    panel.dataset.tianjiBound = '1';
    const status = panel.querySelector('[data-notify-status]');
    const refresh = () => {
      if (!status) return;
      const permission = notifyPermission();
      status.textContent = permission === 'gm'
        ? '通知方式：脚本管理器（浏览器不支持网页通知）'
        : permission === 'unsupported'
          ? '当前浏览器不支持通知'
          : `浏览器通知：${permission === 'granted' ? '已允许' : permission === 'denied' ? '已拒绝' : '未授权'}`;
    };
    refresh();
    panel.querySelectorAll('[data-notify]').forEach((input) => {
      const key = input.getAttribute('data-notify');
      input.checked = !!notifySettings[key];
      input.addEventListener('change', () => {
        notifySettings = { ...notifySettings, [key]: !!input.checked };
        notifySaveSettings();
      });
    });
    const testButton = panel.querySelector('[data-notify-test]');
    if (testButton) testButton.addEventListener('click', () => void notifyTest(status));
    const thresholdInput = panel.querySelector('[data-notify-threshold]');
    if (thresholdInput) {
      thresholdInput.value = String(notifySettings.farmThreshold);
      thresholdInput.addEventListener('change', () => {
        const value = Math.max(1, Math.min(99, Math.floor(Number(thresholdInput.value) || 1)));
        thresholdInput.value = String(value);
        notifySettings = { ...notifySettings, farmThreshold: value };
        notifySaveSettings();
      });
    }
    const idleInput = panel.querySelector('[data-idle-threshold]');
    if (idleInput) {
      idleInput.value = String(notifySettings.idleSeconds);
      idleInput.addEventListener('change', () => {
        const value = Math.max(5, Math.min(600, Math.floor(Number(idleInput.value) || 60)));
        idleInput.value = String(value);
        notifySettings = { ...notifySettings, idleSeconds: value };
        notifySaveSettings();
      });
    }
    updateNotifyTribulationPanel();
    const guardInput = panel.querySelector('[data-guard-input]');
    if (guardInput) {
      guardInput.addEventListener('change', () => {
        const value = Math.max(0, Math.min(GUARD_DAILY_LIMIT, Math.floor(Number(guardInput.value) || 0)));
        guardInput.value = String(value);
        guardRemaining = value;
        saveGuardRemaining();
        updateNotifyTribulationPanel();
      });
    }
    const permissionButton = panel.querySelector('[data-notify-permission]');
    if (permissionButton) {
      if (!('Notification' in page)) {
        permissionButton.style.display = 'none';
      } else {
        permissionButton.addEventListener('click', async () => {
          if (!('Notification' in page)) {
            if (status) status.textContent = '当前浏览器不支持通知';
            return;
          }
          const permission = await page.Notification.requestPermission();
          if (status) status.textContent = `浏览器通知：${permission === 'granted' ? '已允许' : permission === 'denied' ? '已拒绝' : '未授权'}`;
        });
      }
    }
  }

  function notifyActivate(win, tab, tabs) {
    if (!win || !tab || !tabs) return;
    win.classList.add('tianji-notify-active');
    tabs.querySelectorAll('button').forEach((button) => {
      const on = button === tab;
      button.classList.toggle('on', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const rect = tab.getBoundingClientRect();
    const bar = tabs.getBoundingClientRect();
    tabs.style.setProperty('--ink-x', `${rect.left - bar.left}px`);
    tabs.style.setProperty('--ink-w', `${rect.width}px`);
  }

  function notifyEnsureTab() {
    const win = document.querySelector('.settings-window');
    if (!win) return;
    const tabs = win.querySelector('.settings-tabs');
    const content = win.querySelector('.settings-content:not(.tianji-notify-panel)');
    if (!tabs || !content) return;
    notifyEnsureStyle();
    win.classList.add('tianji-notify-ready');
    let tab = win.querySelector('#tianji-notify-tab');
    let panel = win.querySelector('#tianji-notify-panel');
    if (!tab) {
      tab = document.createElement('button');
      tab.id = 'tianji-notify-tab';
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.textContent = '通知';
      tabs.appendChild(tab);
    }
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'tianji-notify-panel';
      panel.className = 'settings-content tianji-notify-panel';
      panel.innerHTML = [
        '<h3 class="tianji-notify-title">通知设置</h3>',
        '<p class="tianji-notify-desc">通知由浏览器以 Windows 系统通知显示（和普通网页通知同一种样式）；游戏页面保持打开时，切到后台也能收到提醒。设置只保存在本机。</p>',
        '<div class="tianji-notify-list">',
        '  <label><input type="checkbox" data-notify="idle"><span><b>角色静候</b><small>没有安排工作时提醒</small></span></label>',
        '  <label class="tianji-notify-threshold">静候 <input type="number" min="5" max="600" step="5" data-idle-threshold> 秒后提醒</label>',
        '  <label><input type="checkbox" data-notify="farm"><span><b>灵田成熟</b><small>成熟灵田达到设定块数时提醒</small></span></label>',
        '  <label class="tianji-notify-threshold">成熟 <input type="number" min="1" max="99" step="1" data-notify-threshold> 块时提醒</label>',
        '  <label><input type="checkbox" data-notify="celebration"><span><b>喜帖 / 礼花</b><small>道友发放新喜帖、礼花或天灯时提醒</small></span></label>',
        '  <label><input type="checkbox" data-notify="tribulation"><span><b>道友渡劫</b><small>聊天含坐标和「渡劫」，且今日护法次数未用完时提醒</small></span></label>',
        '</div>',
        '<div class="tianji-notify-guard">今日护法剩余：<input type="number" min="0" max="3" step="1" data-guard-input> 次</div>',
        '<div class="tianji-notify-guard-note">游戏只在护法结算时给出剩余次数；初始值可能不准，可手动修正，之后结算会自动同步。</div>',
        '<div class="tianji-notify-tribulation-list" data-tribulation-list></div>',
        '<div class="tianji-notify-actions">',
        '  <button type="button" class="btn" data-notify-test>发送测试通知</button>',
        '  <button type="button" class="btn" data-notify-permission>允许通知</button>',
        '  <span data-notify-status></span>',
        '</div>',
      ].join('');
      content.after(panel);
      notifyBindPanel(panel);
    }
    if (win.classList.contains('tianji-notify-active') && !tab.classList.contains('on')) {
      notifyActivate(win, tab, tabs);
    }
  }

  function notifyCheckEvents() {
    const now = Date.now();
    const save = state.save;
    if (!save) return;
    const task = save.task;
    if (task && task.workId) {
      idleSince = 0;
      idleNotified = false;
    } else {
      if (!idleSince) idleSince = now;
      if (!idleNotified && now - idleSince >= notifySettings.idleSeconds * 1000 && notifySettings.idle) {
        idleNotified = true;
        notifySend('天机阁 · 角色静候', `角色已经静候超过 ${notifySettings.idleSeconds} 秒，记得安排工作。`, 'idle');
      }
    }
    if (notifySettings.farm && save.abode && Array.isArray(save.abode.plots)) {
      const active = [];
      save.abode.plots.forEach((plot, index) => {
        if (!plot || !plot.crop || !(Number(plot.readyAt) > 0)) return;
        active.push({
          key: `${index}:${plot.crop}:${plot.plantedAt}`,
          readyAt: Number(plot.readyAt),
        });
      });
      const allKeys = new Set(active.map((plot) => plot.key));
      farmSeen = farmSeen.filter((key) => allKeys.has(key));
      const mature = active.filter((plot) => now >= plot.readyAt);
      const fresh = mature.filter((plot) => !farmSeen.includes(plot.key));
      if (mature.length >= notifySettings.farmThreshold && fresh.length > 0) {
        const sent = notifySend('天机阁 · 灵田成熟', `${mature.length} 块灵田可以收获`, 'farm');
        if (sent) {
          farmSeen = [...new Set([...farmSeen, ...mature.map((plot) => plot.key)])];
          saveFarmSeen();
        }
      }
    }
  }

  function scheduleCelebrationCheck() {
    if (celebrationTimer) return;
    celebrationTimer = setTimeout(() => {
      celebrationTimer = 0;
      void checkCelebrations();
    }, 800);
  }

  async function checkCelebrations() {
    if (!notifySettings.celebration || celebrationBusy) return;
    celebrationBusy = true;
    try {
      const token = (page.localStorage && page.localStorage.getItem('xiuxian.token'))
        || localStorage.getItem('xiuxian.token')
        || '';
      if (!token) return;
      const response = await fetch('/api/jade/celebrations', {
        headers: { authorization: `Bearer ${token}` },
        credentials: 'include',
      });
      if (!response.ok) return;
      const data = await response.json();
      const active = Array.isArray(data.active) ? data.active : [];
      const selfId = state.welcome && state.welcome.selfId != null ? String(state.welcome.selfId) : '';
      const claimable = active.filter((item) => item && !item.claimed && String(item.senderId) !== selfId);
      const seen = loadCelebrationSeen();
      const fresh = claimable.filter((item) => !seen.includes(String(item.id)));
      if (!fresh.length) return;
      const first = fresh[0];
      const tier = CELEBRATION_TIERS[first.tier] || '喜帖';
      const sender = first.senderName || '道友';
      const extra = fresh.length > 1 ? `，另有 ${fresh.length - 1} 个` : '';
      const sent = notifySend('天机阁 · 喜帖', `${sender} 发放了${tier}${extra}，去灵玉阁沾喜气`, 'celebration');
      if (sent) {
        saveCelebrationSeen([...new Set([...seen, ...claimable.map((item) => String(item.id))])]);
      }
    } catch (e) {
      /* 接口失败时静默；下一轮再试 */
    } finally {
      celebrationBusy = false;
    }
  }

  function updateNotifyTribulationPanel() {
    const panel = document.querySelector('#tianji-notify-panel');
    if (!panel) return;
    const guard = panel.querySelector('[data-guard-input]');
    if (guard && document.activeElement !== guard) guard.value = String(guardRemaining);
    const list = panel.querySelector('[data-tribulation-list]');
    if (!list) return;
    list.textContent = '';
    const items = (state.tribulationMessages || []).slice(-5).reverse();
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'tianji-notify-tribulation-empty';
      empty.textContent = '暂无匹配的渡劫消息';
      list.appendChild(empty);
      return;
    }
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'tianji-notify-tribulation-item';
      const from = document.createElement('b');
      from.textContent = item.from || '道友';
      row.appendChild(from);
      row.appendChild(document.createTextNode(`：${item.text}`));
      list.appendChild(row);
    }
  }

  function checkTribulation(from, text) {
    if (!notifySettings.tribulation || guardRemaining <= 0) return;
    if (!from || from === '系统') return;
    if (!text.includes('渡劫')) return;
    if (!/\d{1,3}\s*[,，]\s*\d{1,3}/.test(text)) return;
    const self = state.welcome && state.welcome.account && state.welcome.account.name;
    if (self && from === self) return;
    const message = { from, text, at: Date.now() };
    state.tribulationMessages = [...(state.tribulationMessages || []), message].slice(-10);
    notifySend('天机阁 · 道友渡劫', `${from}：${text}（护法剩 ${guardRemaining} 次）`, 'tribulation');
    updateNotifyTribulationPanel();
  }

  function handleIncomingChat(message) {
    if (!message || typeof message !== 'object') return;
    const from = String(message.from || message.name || message.senderName || '');
    const text = String(message.text || '');
    const id = message.id != null ? String(message.id) : '';
    updateGuardFromText(text);
    if (id) {
      if (chatSeen.has(id)) return;
      chatSeen.add(id);
    }
    checkTribulation(from, text);
  }

  function scanChat() {
    ensureGuardDay();
    const lines = document.querySelectorAll('.chat-log .chat-line');
    if (!lines.length) return;
    const first = !chatInitialized;
    for (const line of lines) {
      const id = line.getAttribute('data-chat-message');
      if (!id || chatSeen.has(id)) continue;
      const textEl = line.querySelector('.chat-text');
      const fromEl = line.querySelector('.chat-from');
      const text = textEl ? textEl.textContent || '' : '';
      const from = fromEl ? fromEl.textContent || '' : '';
      updateGuardFromText(line.textContent || text);
      chatSeen.add(id);
      if (!first) checkTribulation(from, text);
    }
    chatInitialized = true;
  }

  // ── Warehouse price sort ─────────────────────────────────────
  const VAULT_QUALITY_RANK = { ordinary: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 };
  const VAULT_ITEM_PRICES = {"crucian_whisk":23,"carp_whisk":52,"trout_whisk":107,"inkscale_whisk":220,"cloud_scale_whisk":480,"dragon_fish_whisk":1050,"grass_fan":23,"cloud_fan":52,"reishi_fan":107,"ginseng_fan":220,"snow_lotus_fan":480,"lingzhi_fan":1050,"copper_seal":23,"iron_seal":52,"darkiron_seal":107,"purple_gold_seal":220,"geng_gold_seal":480,"xuanming_seal":1050,"bronze_crown":27,"iron_crown":53,"darkiron_crown":108,"purple_gold_crown":212,"geng_gold_crown":511,"xuanming_crown":1120,"bronze_greaves":25,"iron_greaves":55,"darkiron_greaves":110,"purple_gold_greaves":225,"geng_gold_greaves":500,"xuanming_greaves":1100,"beast_hide_boots":20,"hard_hide_boots":45,"spirit_hide_boots":90,"ancient_hide_boots":180,"cloud_hide_boots":400,"primal_hide_boots":880,"metal_essence":12,"wood_essence":12,"water_essence":12,"fire_essence":12,"earth_essence":12,"beast_hide":1,"hard_beast_hide":2,"spirit_beast_hide":3,"ancient_beast_hide":5,"cloud_beast_hide":8,"primal_beast_hide":12,"jade_slip_shard":8,"talisman_paper":2,"earth_talisman":7,"wood_talisman":7,"metal_talisman":7,"water_talisman":7,"fire_talisman":7,"heartwood_marrow":300,"magma_crystal":300,"frost_pearl":300,"xuan_technique_page":1,"stele_shard":150,"stele_core":1,"golden_plume":150,"roc_heart":1,"stele_guard":942,"stele_greaves":829,"stele_pendant":632,"plume_crown":707,"plume_boots":572,"wood_spirit_heart":1,"toad_fire_pellet":1,"imp_king_soul":1,"xuan_beast_core":1,"ancient_crown":1532,"heartwood_pendant":1457,"toadscale_guard":1602,"magma_greaves":1489,"frost_soul_boots":1397,"imp_king_cloak":1602,"xuan_beast_sword":1600,"xuan_beast_staff":1500,"xuan_beast_whisk":1450,"xuan_beast_fan":1450,"xuan_beast_seal":1500,"cloud_thunder_horn":450,"thunder_qilin_soul":1,"qilin_horn_crown":2482,"thunder_qilin_pendant":2288,"abyss_scale":450,"jiao_pearl":1,"jiao_scale_guard":2680,"tide_step_boots":2380,"thunder_ward_bead":1964,"realm_shard":20,"realm_pass_beiling":200,"boss_shard":15,"boss_pass_1":60,"boss_pass_2":100,"boss_pass_3":150,"cave_crystal":400,"unid_gear_0":15,"unid_gear_1":35,"unid_gear_2":80,"unid_gear_3":180,"unid_gear_4":400,"unid_gear_5":900,"appraisal_talisman":30,"jade_bag":1,"card_voucher_basic":1,"fortune_incense":1,"star_lock_talisman":1,"nascent_essence":1,"yangying_pill":209,"yangying_pill_degraded":105,"yuanying_advancement_pill":522,"yuanying_advancement_pill_degraded":261,"nascent_soul_pill":1420,"return_talisman":12,"swift_talisman_1":20,"blink_talisman":32,"swift_talisman_2":40,"light_step_dish_1":26,"light_step_dish_2":115,"qi_nurture_custard":22,"qi_nurture_congee":42,"qi_nurture_broth":85,"shanjun_claw":45,"shanjun_core":1,"jade_fang":50,"python_core":1,"crimson_fur":60,"ape_core":1,"fusang_twig":450,"fusang_heart":1,"flame_dragon_scale":450,"flame_dragon_core":1,"kunyue_slab":450,"kunyue_core":1,"chuxuan_core":1,"beiling_core":1,"jiuxiao_core":1,"cangyuan_core":1,"shanjun_guard":218,"shanjun_greaves":196,"jade_python_crown":230,"jade_python_boots":198,"crimson_ape_pendant":278,"chuxuan_sword":350,"chuxuan_staff":300,"chuxuan_whisk":270,"chuxuan_fan":270,"chuxuan_seal":300,"beiling_sword":940,"beiling_staff":840,"beiling_whisk":790,"beiling_fan":790,"beiling_seal":840,"yunlei_greaves":2450,"fusang_guard":2780,"fusang_boots":2320,"jiuxiao_sword":2680,"jiuxiao_staff":2400,"jiuxiao_whisk":2260,"jiuxiao_fan":2260,"jiuxiao_seal":2400,"flame_dragon_crown":2520,"flame_dragon_greaves":2450,"kunyue_pendant":2340,"kunyue_guard":2700,"cangyuan_sword":2700,"cangyuan_staff":2420,"cangyuan_whisk":2280,"cangyuan_fan":2280,"cangyuan_seal":2420,"unid_boss_shanjun":55,"unid_boss_python":55,"unid_boss_ape":110,"unid_boss_stele":240,"unid_boss_roc":240,"unid_boss_heartwood":280,"unid_boss_toad":280,"unid_boss_impking":280,"unid_boss_qilin":520,"unid_boss_fusang":520,"unid_boss_jiao":580,"unid_boss_flame_dragon":580,"unid_boss_kunyue":580,"ice_lord_crystal":650,"ice_lord_heart":1,"inscription_remnant":1,"ice_lord_guard":5800,"ice_lord_greaves":5200,"ice_lord_pendant":5000,"unid_boss_ice_lord":780,"jianmu_king_pith":650,"jianmu_king_heart":1,"xuanjian_core":1,"jianmu_king_crown":5200,"jianmu_king_boots":4400,"xuanjian_sword":5400,"xuanjian_staff":4700,"xuanjian_whisk":4400,"xuanjian_fan":4400,"xuanjian_seal":4700,"unid_boss_jianmu_king":780,"golden_peng_plume":700,"golden_peng_heart":1,"stone_ancestor_marrow":700,"stone_ancestor_heart":1,"xianyue_core":1,"golden_peng_crown":5600,"golden_peng_boots":4750,"stone_ancestor_guard":6260,"stone_ancestor_greaves":5620,"stone_ancestor_pendant":5400,"xianyue_sword":5830,"xianyue_staff":5080,"xianyue_whisk":4750,"xianyue_fan":4750,"xianyue_seal":5080,"unid_boss_golden_peng":840,"unid_boss_stone_ancestor":840,"flame_phoenix_plume":750,"flame_phoenix_heart":1,"taixu_jiao_scale":750,"taixu_jiao_heart":1,"lixu_core":1,"flame_phoenix_crown":6030,"flame_phoenix_boots":5100,"taixu_jiao_guard":6730,"taixu_jiao_greaves":6030,"taixu_jiao_pendant":5800,"lixu_sword":6260,"lixu_staff":5450,"lixu_whisk":5100,"lixu_fan":5100,"lixu_seal":5450,"unid_boss_flame_phoenix":900,"unid_boss_taixu_jiao":900,"ward_talisman":1,"pest_talisman":62,"rain_talisman":62,"frost_talisman":62,"quench_sand":28,"steel_sand":39,"dark_crystal_sand":63,"purple_gold_sand":110,"geng_gold_sand":200,"bronze_salve":18,"iron_salve":31,"darkiron_salve":62,"purple_gold_salve":130,"geng_gold_salve":288,"spirit_beast_bone":3,"purple_gold_ore":20,"ancient_sandalwood":20,"nineleaf_ginseng":20,"inkscale_fish":20,"purple_gold_ingot":64,"geng_gold_ore":45,"thunderstruck_wood":45,"snow_lotus":45,"cloud_scale_fish":45,"geng_gold_ingot":171,"geng_gold_pickaxe":426,"geng_gold_axe":426,"geng_gold_sickle":426,"geng_gold_rod":426,"geng_gold_spell_sword":667,"thunder_wood_staff":400,"geng_gold_guard":753,"cloud_bone_charm":308,"xuanming_ore":95,"jianmu_wood":95,"taixu_lingzhi":95,"xuanming_dragon_fish":95,"xuanming_ingot":365,"xuanming_sand":420,"xuanming_salve":612,"xuanming_pickaxe":910,"xuanming_axe":910,"xuanming_sickle":910,"xuanming_rod":910,"xuanming_spell_sword":1460,"jianmu_staff":880,"xuanming_guard":1650,"primal_bone_charm":680,"primal_beast_bone":12,"purple_gold_pickaxe":163,"purple_gold_axe":163,"purple_gold_sickle":163,"purple_gold_rod":163,"purple_gold_spell_sword":273,"sandalwood_spirit_staff":176,"purple_gold_guard":282,"ancient_bone_charm":137,"red_reishi_health_pill":53,"red_reishi_health_pill_degraded":27,"red_reishi_mana_pill":53,"red_reishi_mana_pill_degraded":27,"foundation_health_pill":33,"foundation_health_pill_degraded":17,"spirit_gathering_pill":31,"spirit_gathering_pill_degraded":16,"golden_core_health_pill":73,"golden_core_health_pill_degraded":37,"golden_core_mana_pill":70,"golden_core_mana_pill_degraded":35,"ginseng_inkscale_soup":55,"cloud_fish_lotus_soup":120,"cloud_beast_bone":8,"ancient_beast_bone":5,"darkiron_spell_sword":142,"bamboo_spirit_staff":92,"darkiron_guard":141,"spirit_bone_charm":72,"hard_beast_bone":2,"iron_spell_sword":69,"birch_spirit_staff":47,"iron_guard":66,"hard_bone_charm":36,"beast_bone":1,"beast_bone_charm":18,"health_pill":10,"health_pill_degraded":5,"mana_pill":10,"mana_pill_degraded":5,"bronze_spell_sword":36,"wood_spirit_staff":19,"bronze_guard":33,"wood_charm":16,"darkiron_ore":9,"bamboo":9,"red_reishi":9,"silver_trout":9,"darkiron_ingot":32,"darkiron_pickaxe":82,"darkiron_axe":82,"darkiron_sickle":82,"darkiron_rod":82,"reishi_trout_soup":35,"copper_ore":2,"tin_ore":3,"iron_ore":5,"cinnabar":12,"grass_silk":6,"cloud_silk":15,"reishi_silk":27,"ginseng_silk":60,"lotus_silk":135,"lingzhi_silk":285,"sword_whetstone":100,"qiankun_pouch_1":116,"qiankun_pouch_2":214,"qiankun_pouch_3":342,"qiankun_pouch_4":688,"qiankun_pouch_5":1462,"qiankun_pouch_6":2994,"stump_stool":24,"potted_pine":28,"cloud_flower_planter":90,"silk_screen":140,"bamboo_lantern":153,"sandalwood_desk":380,"snow_lotus_vat":540,"bronze_lamp":60,"iron_censer":120,"darkiron_cauldron":256,"purple_gold_crane":384,"geng_gold_chimes":864,"bronze_ingot":10,"bronze_pickaxe":25,"pine_log":2,"birch_log":5,"bronze_axe":27,"iron_ingot":15,"sect_token":300,"iron_pickaxe":40,"iron_axe":43,"spirit_grass":2,"cloud_flower":5,"spirit_grass_seed":5,"cloud_flower_seed":10,"red_reishi_spore":15,"nineleaf_ginseng_seed":30,"snow_lotus_seed":75,"spirit_grain_seed":6,"spirit_greens_seed":14,"spirit_mushroom_spore":25,"spirit_grain":2,"spirit_greens":7,"spirit_mushroom":16,"quick_fertilizer":3,"rich_fertilizer":12,"pest_powder":45,"chicken_egg":1,"chicken_meat":1,"goose_egg":2,"goose_meat":2,"silkie_egg":3,"silkie_meat":3,"pheasant_egg":5,"pheasant_meat":5,"snowcock_egg":8,"snowcock_meat":8,"sheep_milk":1,"sheep_meat":1,"cow_milk":2,"cow_meat":2,"camel_milk":3,"camel_meat":3,"deer_milk":5,"deer_meat":5,"yak_milk":8,"yak_meat":8,"manure":1,"crucian":2,"spirit_carp":5,"white_minnow":2,"green_shrimp":2,"mandarin_fish":5,"yellow_catfish":5,"moon_catfish":9,"jade_eel":9,"pool_turtle":20,"wood_loach":20,"thunder_eel":45,"snow_newt":45,"rain_perch":5,"fog_catfish":20,"snow_salmon":45,"moon_koi":130,"ancient_sturgeon":400,"kun_fry":1350,"golden_toad":130,"hidden_jiao":400,"dragon_carp":1350,"creek_barbel":5,"redfin_chub":5,"stone_crab":5,"flood_barb":5,"reed_bream":9,"snakehead":9,"paddy_eel":9,"mudskipper":9,"lenok":20,"taimen":20,"rock_catfish":20,"thaw_icefish":20,"peach_jellyfish":100,"mossback_turtle":180,"frost_dragonfish":400,"bran_bait":1,"shrimp_bait":1,"meat_bait":1,"fish_fry":1,"beast_meat":1,"hard_beast_meat":2,"spirit_beast_meat":3,"ancient_beast_meat":5,"cloud_beast_meat":8,"primal_beast_meat":12,"bronze_sickle":27,"bronze_rod":27,"iron_sickle":43,"iron_rod":43,"grilled_crucian":6,"spirit_carp_soup":21,"bone_crucian_broth":6,"hardbone_carp_soup":18,"spiritbone_trout_stew":30,"ancientbone_inkscale_stew":50,"grass_carp_congee":18,"cloud_trout_congee":32,"reishi_inkscale_congee":52,"cloudbone_cloudscale_stew":95,"lotus_cloudscale_congee":175,"grass_braised_meat":6,"cloud_hard_meat_soup":15,"reishi_spirit_meat_pot":23,"ginseng_ancient_meat_stew":34,"lotus_cloud_meat_soup":70,"taixu_primal_meat_soup":140,"crispy_white_minnow":12,"salt_pepper_shrimp":12,"beggars_chicken":12,"hand_pulled_mutton":12,"squirrel_mandarin_fish":42,"sour_soup_catfish":36,"steamed_rain_perch":36,"greens_beef_broth":36,"roast_goose":30,"braised_moon_catfish":60,"charcoal_jade_eel":70,"camel_mushroom_broth":64,"silkie_mushroom_stew":46,"turtle_and_chicken":104,"fog_catfish_pot":100,"loach_in_mushroom":110,"pheasant_egg_custard":68,"seared_venison":100,"thunderfire_eel":190,"lotus_salmon_congee":350,"snow_newt_broth":240,"lotus_snowcock_stew":350,"yak_hotpot":140,"koi_scale_broth":171,"golden_toad_feast":171,"ancient_pool_sashimi":260,"jiao_dragon_broth":260,"kunpeng_feast":439,"dragon_rise_feast":439,"meridian_pill":300,"marrow_pill":2500,"pill_residue":4,"qi_pill":10,"qi_advancement_pill":20,"qi_advancement_pill_degraded":10,"qi_pill_degraded":5,"essence_pill":27,"zhuji_advancement_pill":60,"zhuji_advancement_pill_degraded":30,"foundation_pill":400,"essence_pill_degraded":13,"ningyuan_pill":93,"ningyuan_pill_degraded":47,"jindan_advancement_pill":232,"jindan_advancement_pill_degraded":116,"golden_core_pill":1200};
  let vaultSortMode = 'none';
  let vaultPrices = VAULT_ITEM_PRICES;
  let vaultPricesFetched = false;
  let vaultPricesLoading = false;
  let vaultStyleReady = false;

  function vaultEnsureStyle() {
    if (vaultStyleReady) return;
    const style = document.createElement('style');
    style.id = 'tianji-vault-style';
    style.textContent = [
      '.tianji-vault-sort{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:7px 12px;border-bottom:1px solid var(--line,#3a352a);font-size:12px;color:var(--muted,#a89880)}',
      '.tianji-vault-sort .tianji-vault-label{margin-right:4px;color:var(--ink,#eedfbf)}',
      '.tianji-vault-sort .btn.is-on{color:var(--gold,#d6b06b);border-color:var(--gold,#d6b06b);background:rgba(214,176,107,.12)}',
      '.warehouse-window .vault-item{position:relative}',
      '.tianji-vault-price{position:absolute;left:2px;top:2px;z-index:3;padding:0 3px;border-radius:3px;background:rgba(15,12,8,.8);color:var(--gold,#d6b06b);font-size:10px;line-height:14px;pointer-events:none;font-variant-numeric:tabular-nums}',
      '.tianji-vault-price.is-merchant-better{color:#ffd98a}',
      '.vault-item.tianji-vault-merchant-better{outline:1px solid rgba(214,176,107,.55);outline-offset:-1px}',
      '.tianji-vault-merchant-badge{position:absolute;right:2px;top:2px;z-index:4;width:14px;height:14px;line-height:14px;text-align:center;border-radius:3px;background:var(--gold,#d6b06b);color:#1a140c;font-size:10px;pointer-events:none}',
      '.vault-shelf-head .tianji-vault-reminder{margin-left:6px;padding:1px 6px;border:1px solid rgba(214,176,107,.45);border-radius:4px;color:var(--gold,#d6b06b);font-size:11px;line-height:16px;white-space:nowrap}',
      '.tianji-tooltip-market{margin-top:2px;color:var(--gold,#d6b06b);font-size:12px;line-height:1.5;white-space:pre-line}',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
    vaultStyleReady = true;
  }

  function vaultLoadPrices() {
    if (vaultPricesFetched || vaultPricesLoading) return;
    vaultPricesLoading = true;
    const url = `${SITE_DEFAULT}item-prices.json`;
    const apply = (text) => {
      try {
        const data = JSON.parse(text);
        const fetched = data && data.items ? data.items : data;
        if (fetched && typeof fetched === 'object') {
          vaultPrices = { ...VAULT_ITEM_PRICES, ...fetched };
        }
      } catch (e) { /* ignore */ }
      vaultPricesFetched = true;
      vaultPricesLoading = false;
    };
    if (typeof GM_xmlhttpRequest === 'function') {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        onload: (response) => {
          if (response.status === 200) apply(response.responseText);
          else { vaultPricesLoading = false; vaultPricesFetched = true; }
        },
        onerror: () => { vaultPricesLoading = false; vaultPricesFetched = true; },
      });
    } else {
      fetch(url).then((res) => (res.ok ? res.text() : '')).then(apply).catch(() => { vaultPricesLoading = false; vaultPricesFetched = true; });
    }
  }

  function vaultBaseItemId(id) {
    return id.split('~')[0].replace(/_q_[a-z]+$/, '');
  }

  function vaultQuantity(slot) {
    const label = slot.getAttribute('aria-label') || '';
    const match = label.match(/×\s*(\d+)/);
    return match ? Math.max(1, Number(match[1]) || 1) : 1;
  }

  function vaultItemUnitPrice(slot, mode) {
    const id = slot.getAttribute('data-item-id') || '';
    if (!id) return 0;
    const base = vaultBaseItemId(id);
    if (mode === 'buyer' || mode === 'seller') {
      const map = state.marketItems;
      const row = map && (map.get(id) || map.get(base));
      if (!row) return 0;
      // buy = 卖方最低价（买入价）；sell = 买方最高价（卖出价）。
      const value = mode === 'buyer' ? row.sell : row.buy;
      return Number(value) || 0;
    }
    if (mode === 'merchant') {
      const entry = vaultPrices && (vaultPrices[id] || vaultPrices[base]);
      const sale = entry && typeof entry === 'object' ? Number(entry.salePrice) : Number(entry);
      const quality = slot.getAttribute('data-item-quality') || 'ordinary';
      const rank = VAULT_QUALITY_RANK[quality] || 0;
      return (Number(sale) || 0) * (1 + rank * 0.1);
    }
    return 0;
  }

  function vaultItemTotal(slot, mode) {
    return vaultItemUnitPrice(slot, mode) * vaultQuantity(slot);
  }

  function vaultFormatPrice(value) {
    const number = Number(value) || 0;
    if (number >= 100000000) return `${(number / 100000000).toFixed(1)}亿`;
    if (number >= 10000) return `${(number / 10000).toFixed(1)}万`;
    if (number >= 1000) return `${(number / 1000).toFixed(1)}k`;
    return String(Math.round(number));
  }

  function vaultMarketTax() {
    const tax = state.marketTaxPercent;
    if (typeof tax !== 'number' || !Number.isFinite(tax)) return 5;
    return Math.max(0, Math.min(50, tax));
  }

  let vaultHoverItemId = '';
  document.addEventListener('mouseover', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const slot = target && target.closest('[data-item-id]');
    if (slot) vaultHoverItemId = slot.getAttribute('data-item-id') || '';
  }, true);

  function vaultMarketLine(itemId) {
    if (!itemId) return '暂无行情';
    const base = vaultBaseItemId(itemId);
    const map = state.marketItems;
    const row = map && (map.get(itemId) || map.get(base));
    if (!row) return '暂无行情';
    const tax = vaultMarketTax();
    const parts = [];
    if (Number(row.sell) > 0) {
      const net = Number(row.sell) * (1 - tax / 100);
      parts.push(`买方最高 ${vaultFormatPrice(row.sell)}${tax > 0 ? `（税后 ${vaultFormatPrice(net)}）` : ''}`);
    }
    if (Number(row.buy) > 0) parts.push(`卖方最低 ${vaultFormatPrice(row.buy)}`);
    return parts.length ? parts.join('\n') : '暂无行情';
  }

  function vaultTooltipTick() {
    if (!vaultHoverItemId) return;
    const candidates = Array.from(document.querySelectorAll('p,div,span,li,dt,dd')).filter((el) => {
      const text = el.textContent || '';
      return /商人收购/.test(text) && /灵石/.test(text) && text.length < 300;
    });
    if (!candidates.length) return;
    candidates.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
    const line = candidates[0];
    const host = line.parentElement;
    if (!host) return;
    let market = host.querySelector('.tianji-tooltip-market');
    if (!market) {
      market = document.createElement('div');
      market.className = 'tianji-tooltip-market';
      line.after(market);
    }
    const text = vaultMarketLine(vaultHoverItemId);
    if (market.textContent !== text) market.textContent = text;
  }

  function vaultMerchantCompare(slot, tax) {
    const id = slot.getAttribute('data-item-id') || '';
    if (!id) return null;
    const base = vaultBaseItemId(id);
    const map = state.marketItems;
    const row = map && (map.get(id) || map.get(base));
    const bid = row ? Number(row.sell) || 0 : 0;
    const merchant = vaultItemUnitPrice(slot, 'merchant');
    const qty = vaultQuantity(slot);
    const net = bid * (1 - tax / 100);
    const better = bid > 0 && merchant > 0 && net <= merchant;
    return {
      bid,
      net,
      merchant,
      qty,
      better,
      gain: better ? (merchant - net) * qty : 0,
    };
  }

  function vaultSetMerchantBadge(slot, compare) {
    let badge = slot.querySelector('.tianji-vault-merchant-badge');
    const label = slot.querySelector('.tianji-vault-price');
    const better = !!(compare && compare.better);
    slot.classList.toggle('tianji-vault-merchant-better', better);
    if (label) label.classList.toggle('is-merchant-better', better);
    if (!better) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'tianji-vault-merchant-badge';
      badge.textContent = '商';
      slot.appendChild(badge);
    }
    badge.title = `商人 ${vaultFormatPrice(compare.merchant)} / 市场净 ${vaultFormatPrice(compare.net)}`;
  }

  function vaultUpdateSectionReminder(shelf, mode, count, gain) {
    let chip = shelf.querySelector('.tianji-vault-reminder');
    if (mode !== 'buyer' || !count) {
      if (chip) chip.remove();
      return;
    }
    if (!chip) {
      chip = document.createElement('span');
      chip.className = 'tianji-vault-reminder';
      const countEl = shelf.querySelector('.vault-shelf-count');
      const head = shelf.querySelector('.vault-shelf-head');
      if (countEl) countEl.after(chip);
      else if (head) head.appendChild(chip);
    }
    chip.textContent = `${count} 件商人更优 · 多赚 ${vaultFormatPrice(gain)}`;
    chip.title = '市场净价按税率折算后不高于商人收购价';
  }

  function vaultSetPriceLabel(slot, value, mode) {
    let label = slot.querySelector('.tianji-vault-price');
    if (mode === 'none') {
      if (label) label.remove();
      return;
    }
    if (!label) {
      label = document.createElement('span');
      label.className = 'tianji-vault-price';
      slot.appendChild(label);
    }
    label.textContent = Number(value) > 0 ? vaultFormatPrice(value) : '—';
  }

  function vaultApplySort() {
    const win = document.querySelector('.warehouse-window');
    if (!win) return;
    const mode = vaultSortMode;
    const tax = vaultMarketTax();
    win.querySelectorAll('.vault-shelf').forEach((shelf) => {
      const slots = Array.from(shelf.querySelectorAll('[data-item-id]'));
      if (mode === 'none') {
        slots.forEach((slot) => {
          slot.style.order = '';
          vaultSetPriceLabel(slot, 0, 'none');
          vaultSetMerchantBadge(slot, null);
        });
        vaultUpdateSectionReminder(shelf, 'none', 0, 0);
        return;
      }
      const entries = slots.map((slot, index) => ({ slot, index, price: vaultItemTotal(slot, mode) }));
      entries.forEach((entry) => vaultSetPriceLabel(entry.slot, entry.price, mode));
      entries.sort((a, b) => (b.price - a.price) || (a.index - b.index));
      entries.forEach((entry, rank) => { entry.slot.style.order = String(rank); });
      if (mode === 'buyer') {
        let count = 0;
        let gain = 0;
        slots.forEach((slot) => {
          const compare = vaultMerchantCompare(slot, tax);
          if (compare && compare.better) {
            count += 1;
            gain += compare.gain;
          }
          vaultSetMerchantBadge(slot, compare);
        });
        vaultUpdateSectionReminder(shelf, mode, count, gain);
      } else {
        slots.forEach((slot) => vaultSetMerchantBadge(slot, null));
        vaultUpdateSectionReminder(shelf, mode, 0, 0);
      }
    });
  }

  function vaultUpdateBar(bar) {
    bar.querySelectorAll('[data-vault-sort]').forEach((button) => {
      const active = button.getAttribute('data-vault-sort') === vaultSortMode;
      button.classList.toggle('is-on', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function vaultEnsureBar(win) {
    if (!win) return;
    const shelves = win.querySelector('.vault-shelves');
    if (!shelves) return;
    vaultEnsureStyle();
    let bar = win.querySelector('.tianji-vault-sort');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'tianji-vault-sort';
      const label = document.createElement('span');
      label.className = 'tianji-vault-label';
      label.textContent = '仓库排序（按总价）：';
      bar.appendChild(label);
      [
        ['buyer', '买方最高价'],
        ['seller', '卖方最低价'],
        ['merchant', '商人收购价'],
        ['none', '无'],
      ].forEach(([mode, text]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-small';
        button.setAttribute('data-vault-sort', mode);
        button.textContent = text;
        button.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          vaultSortMode = mode;
          vaultUpdateBar(bar);
          vaultApplySort();
        });
        bar.appendChild(button);
      });
      bar.addEventListener('click', (event) => event.stopPropagation());
      shelves.prepend(bar);
    }
    vaultUpdateBar(bar);
    if (vaultSortMode !== 'none') vaultApplySort();
  }

  function vaultTick() {
    const win = document.querySelector('.warehouse-window');
    if (!win) return;
    vaultLoadPrices();
    vaultEnsureBar(win);
    if (vaultSortMode !== 'none') vaultApplySort();
  }

  function mount() {
    if (!document.documentElement.contains(host)) document.documentElement.appendChild(host);
  }

  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const win = target && target.closest('.settings-window');
    if (!win) return;
    const tab = win.querySelector('#tianji-notify-tab');
    if (!tab) return;
    if (target.closest('#tianji-notify-tab')) {
      event.preventDefault();
      event.stopPropagation();
      notifyActivate(win, tab, win.querySelector('.settings-tabs'));
      return;
    }
    if (target.closest('.settings-tabs button')) {
      win.classList.remove('tianji-notify-active');
      tab.classList.remove('on');
      tab.setAttribute('aria-selected', 'false');
    }
  }, true);

  // 同屏玩家筛选：游戏自己的关系按钮或设置里的玩家显示下拉框一旦切换，就退出同猎筛选。
  document.addEventListener('click', (event) => {
    if (teamInternalModeClick) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const option = target.closest('.player-display-popover .player-display-option');
    if (option && !option.hasAttribute(TEAM_OPTION_ATTR)) teamDeactivate();
    if (target.closest('.player-display-trigger')) window.setTimeout(teamEnsureUI, 0);
  }, true);
  document.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    const values = Array.from(target.options).map((option) => option.value);
    if (!values.includes('near_30') || !values.includes('all') || !values.includes('friends')) return;
    teamDeactivate();
  }, true);
  setInterval(teamEnsureUI, 500);

  // 动作栏剩余时间：250ms 刷新一次；标签页切回来时立即补算。
  setInterval(scanGameBonuses, 2500);
  setInterval(etaRender, 250);
  setInterval(etaSkillRender, 300);
  setInterval(notifyEnsureTab, 800);
  setInterval(notifyCheckEvents, 2000);
  setInterval(checkCelebrations, 30000);
  setInterval(scanChat, 1000);
  setInterval(vaultTick, 800);
  setInterval(vaultTooltipTick, 400);
  vaultLoadPrices();
  setTimeout(() => void checkCelebrations(), 4000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) etaRender();
  });

  // Debug API.
  window.__TIANJI__ = {
    state,
    buildPayload,
    sync,
    ingest: onFrame,
    requestMarket,
    ingestMarketView,
    scanGameBonuses,
    get market() {
      return Array.from(state.marketItems.values());
    },
    get timer() {
      return {
        text: eta.text,
        row: !!eta.row,
        workId: eta.workId,
        snapshotAt: eta.snapshotAt,
        speed: eta.speed,
        phase: eta.phase,
        mismatch: eta.mismatch,
        tripMs: eta.learnedTripMs,
        itemsPerTrip: eta.learnedItemsPerTrip,
      };
    },
    get playerTeam() {
      return {
        active: teamDisplay.active,
        teammates: Array.from(teamDisplay.teammateNames),
        party: teamDisplay.party,
        partyLoaded: teamDisplay.partyLoaded,
        hidden: Array.from(teamDisplay.hidden),
        entities: teamDisplay.entities.size,
        known: Array.from(teamDisplay.entities.values()).map((entry) => ({
          id: entry.id,
          name: entry.name,
          hidden: teamDisplay.hidden.has(entry.id),
        })),
        activate: teamActivateFromUI,
        deactivate: teamDeactivate,
        refresh: teamEnsureUI,
        sync: teamSyncVisibility,
      };
    },
  };
  try {
    page.__TIANJI__ = window.__TIANJI__;
  } catch (e) {}
})();
