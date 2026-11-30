// ==UserScript==
// @name         天机阁 · 修仙世界同步
// @namespace    xxidle-tianji
// @version      0.4.0
// @description  只读捕获 xxidle 角色存档、装备与坊市行情，支持天机阁站内同步
// @match        https://xxidle.com/*
// @match        https://www.xxidle.com/*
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
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const isGame = /(^|\.)xxidle\.com$/i.test(location.hostname);
  const SNAPSHOT_KEY = 'tianji-snapshot-v1';
  const REFRESH_KEY = 'tianji-refresh-request';
  const SCRIPT_VERSION = '0.4.0';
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


  const SITE_KEY = 'tianji.site.url';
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
  };
  let siteUrl = '';
  try {
    siteUrl = page.localStorage.getItem(SITE_KEY) || SITE_DEFAULT;
  } catch (e) {
    siteUrl = SITE_DEFAULT;
  }

  // ── WebSocket capture ───────────────────────────────────────
  const NativeWebSocket = page.WebSocket;
  function onFrame(raw) {
    let data;
    try {
      data = typeof raw === 'string' ? JSON.parse(raw) : null;
    } catch (e) {
      return;
    }
    if (!data || typeof data !== 'object') return;
    state.lastMessageAt = Date.now();
    state.types[data.t] = (state.types[data.t] || 0) + 1;

    if (data.t === 'welcome') {
      state.welcome = data;
      setTimeout(() => requestMarket(true), 2000);
    }
    if (data.t === 'game' && data.save) state.save = data.save;
    if (data.t === 'game_patch' && data.set) {
      state.save = mergeSave(state.save || {}, data.set);
    }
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
    if (['welcome', 'game', 'game_patch', 'market_summary', 'market_depth', 'market_result', 'monsters', 'drop_events', 'defeat', 'lost', 'boss_grounds'].includes(data.t)) {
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
    const ws = state.socket;
    if (!ws || ws.readyState !== 1) return false;
    if (!force && state.marketPending) return false;
    if (!force && Date.now() - state.marketAt < 15000) return false;
    try {
      // watch:'open' 才会让服务器下发 market_summary（含 recent.median / 7 日成交价）。
      ws.send(JSON.stringify({ t: 'market', req: state.reqId++, cmd: { c: 'view', watch: 'open' } }));
      const wsForDetail = ws;
      window.setTimeout(() => {
        try {
          if (wsForDetail.readyState === 1) {
            wsForDetail.send(JSON.stringify({ t: 'market', req: state.reqId++, cmd: { c: 'view', offset: 0 } }));
          }
        } catch (e) {}
      }, 250);
      state.marketAt = Date.now();
      state.marketPending = true;
      window.setTimeout(() => { state.marketPending = false; }, 10000);
      return true;
    } catch (e) {
      return false;
    }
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
          ws.addEventListener('close', () => {
            if (state.socket === ws) state.socket = null;
          });
          ws.addEventListener('message', (event) => {
            if (typeof event.data === 'string') onFrame(event.data);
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
    try {
      return localStorage.getItem(SITE_KEY) || siteUrl || SITE_DEFAULT;
    } catch (e) {
      return siteUrl || SITE_DEFAULT;
    }
  }

  function setSiteUrl(value) {
    siteUrl = value;
    try {
      localStorage.setItem(SITE_KEY, value);
    } catch (e) {}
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
    <div class="panel" id="panel">
      <div class="head">
        <div><div class="title">天机阁</div><div class="sub">xxidle · 只读同步</div></div>
        <button class="x" id="close">×</button>
      </div>
      <div class="status" id="status"></div>
      <div class="actions">
        <button class="primary" id="sync">同步到天机阁</button>
        <button id="fetch-market">拉取全量行情</button>
        <button id="copy">复制 JSON</button>
        <button id="download">下载 JSON</button>
      </div>
      <div class="field">
        <label>天机阁地址</label>
        <input id="site" value="${escapeHtml(getSiteUrl())}" spellcheck="false" />
      </div>
      <div class="msg" id="msg"></div>
      <div class="hint">行情需要先在游戏里打开「坊市」；角色存档在进入游戏后自动捕获。按 Alt+T 打开脚本面板。线上版默认使用 https://xxidle-tianji.pages.dev/；本地开发可在上方改成 5173（dev）或 4173（preview）。</div>
    </div>
    <button class="site-btn" id="open-site" title="打开天机阁">天机阁</button>
  `;

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const panel = shadow.getElementById('panel');
  const statusEl = shadow.getElementById('status');
  const msgEl = shadow.getElementById('msg');
  const siteInput = shadow.getElementById('site');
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

  shadow.getElementById('close').addEventListener('click', () => panel.classList.remove('open'));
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
  document.addEventListener('keydown', (event) => {
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 't') {
      event.preventDefault();
      panel.classList.toggle('open');
      updatePanel();
    }
  }, true);
  shadow.getElementById('sync').addEventListener('click', sync);
  shadow.getElementById('fetch-market').addEventListener('click', () => {
    if (requestMarket(true)) showStatus('已请求坊市全量行情，稍等几秒；返回后行情数会自动增加。');
    else showStatus('行情请求失败：请先进入游戏并确保连接已建立。', true);
  });
  shadow.getElementById('copy').addEventListener('click', () => {
    copyJson(buildPayload()).then((ok) => showStatus(ok ? 'JSON 已复制到剪贴板。' : '复制失败，请使用下载。', !ok));
  });
  shadow.getElementById('download').addEventListener('click', () => {
    downloadJson(buildPayload());
    showStatus('JSON 已下载。');
  });
  siteInput.addEventListener('change', () => {
    setSiteUrl(siteInput.value.trim());
    showStatus('站点地址已保存。');
  });

  function showStatus(text, error) {
    msgEl.textContent = text || '';
    msgEl.style.color = error ? '#f87171' : '#d6b06b';
  }

  function updatePanel() {
    const hasChar = !!state.save;
    const marketCount = state.marketItems.size;
    const bonus = state.bonuses;
    statusEl.innerHTML = `
      <div class="row"><span>角色存档</span><b style="color:${hasChar ? '#5eead4' : '#7f968b'}">${hasChar ? '已捕获' : '等待进入游戏'}</b></div>
      <div class="row"><span>坊市行情</span><b style="color:${marketCount ? '#5eead4' : '#7f968b'}">${marketCount ? marketCount + ' 条' : '未捕获'}${state.marketPending ? ' · 拉取中' : ''}</b></div>
      <div class="row"><span>游戏加成</span><b style="color:${bonus ? '#5eead4' : '#7f968b'}">${bonus ? `等级 +${bonus.levelSpeed ?? 0}% / 工具 +${bonus.toolSpeed ?? 0}% / 经验 +${bonus.xpPercent ?? 0}%` : '打开百艺道图后自动读取'}</b></div>
      <div class="row"><span>战斗调参</span><b style="color:${state.monsterTuning ? '#5eead4' : '#7f968b'}">${state.monsterTuning ? '已捕获' : '未捕获'}</b></div>
      <div class="row"><span>消息类型</span><b>${Object.keys(state.types).slice(0, 5).join(' / ') || '—'}</b></div>
      <div class="row"><span>最近消息</span><b>${state.lastMessageAt ? Math.max(0, Math.round((Date.now() - state.lastMessageAt) / 1000)) + ' 秒前' : '—'}</b></div>
    `;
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

  let panelTimer = 0;
  function schedulePanelUpdate() {
    if (panelTimer) return;
    panelTimer = window.setTimeout(() => {
      panelTimer = 0;
      updatePanel();
    }, 600);
  }

  function mount() {
    if (!document.documentElement.contains(host)) document.documentElement.appendChild(host);
    updatePanel();
  }

  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });

  // Keep status clock fresh while panel is open.
  setInterval(() => {
    if (panel.classList.contains('open')) updatePanel();
  }, 3000);
  setInterval(scanGameBonuses, 2500);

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
  };
  try {
    page.__TIANJI__ = window.__TIANJI__;
  } catch (e) {}
})();
