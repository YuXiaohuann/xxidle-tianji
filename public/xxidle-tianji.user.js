// ==UserScript==
// @name         天机阁 · 修仙世界同步
// @namespace    xxidle-tianji
// @version      0.8.48
// @description  只读捕获 xxidle 角色存档、装备与坊市行情，并在动作栏/百艺面板显示预计完成时间（含仓库往返与移速），自动读取游戏物品/商人价/配方等静态数据，支持仓库悬停时以原生样式展示佩戴中装备、坊市价格排序与丹药性价比、收获记录坊市对比与利润（打开时按需刷新行情）、队伍近1小时战斗统计、舆图队友坐标、队友离线与区域首领出现提醒、天机阁站内同步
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
// @connect      xxidle.com
// @connect      www.xxidle.com
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const isGame = /(^|\.)xxidle\.com$/i.test(location.hostname);
  const SNAPSHOT_KEY = 'tianji-snapshot-v1';
  const REFRESH_KEY = 'tianji-refresh-request';
  const SCRIPT_VERSION = '0.8.48';
  const BRIDGE_PROTOCOL = 1;
  const SITE_DEFAULT = 'https://xxidle-tianji.pages.dev/';
  const GAME_DATA_KEY = 'tianji-game-data-v1';
  const GAME_DATA_REQUEST_KEY = 'tianji-game-data-request';
  const MARKET_PUSH_KEY = 'tianji-market-push-v1';
  const GAME_HTML_URL = 'https://xxidle.com/';
  const gmGet = typeof GM_getValue === 'function' ? GM_getValue : null;
  const gmSet = typeof GM_setValue === 'function' ? GM_setValue : null;
  const gmWatch = typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : null;
  // 游戏页提取到的商人价（基础物品 + 全部品质/五行变体），供仓库与收获记录按当前客户端价格计算。
  const dynamicGameMerchant = { items: null, variantPrices: null };
  // 妖兽志增强用的只读静态数据：怪物定义与含基础战斗数值的工作表。
  const dynamicBestiaryData = { monstersById: null, worksById: null };
  // 首领提醒用的只读静态数据：区域首领、怪物名与出现周期。
  const dynamicBossData = { grounds: [] };
  // 站点分支会在顶层 return，因此站点侧会用到的可变状态必须在这里先初始化。
  let siteGameDataSyncStarted = false;

  function gameFetchText(url) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({
          method: 'GET',
          url,
          nocache: true,
          timeout: 15000,
          onload: (response) => {
            if (response.status >= 200 && response.status < 300) resolve(response.responseText || '');
            else reject(new Error('HTTP ' + response.status));
          },
          onerror: () => reject(new Error('network error')),
          ontimeout: () => reject(new Error('timeout')),
        });
        return;
      }
      fetch(url, { cache: 'no-store' }).then((response) => {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      }).then(resolve, reject);
    });
  }

  function parseGameFingerprintFromHtml(html) {
    if (typeof html !== 'string') return null;
    const assets = [...new Set(html.match(/\/assets\/[A-Za-z0-9_.-]+\.js/g) || [])].sort();
    const index = assets.find((path) => /\/assets\/index-[^/]+\.js$/.test(path)) || '';
    const islandChores = assets.find((path) => /\/assets\/island-chores-[^/]+\.js$/.test(path)) || '';
    // 2026-12-24 游戏更新把物品/工作/妖兽等数据移到了共享 src chunk；
    // 旧版本没有 src-*.js 时继续读取 island-chores。指纹只取实际读取的数据模块。
    const dataChunk = assets.find((path) => /\/assets\/src-[^/]+\.js$/.test(path)) || islandChores;
    if (!index || !dataChunk) return null;
    return { fingerprint: `${index}|${dataChunk}`, index, dataChunk };
  }

  async function fetchGameFingerprintViaHtml() {
    const html = await gameFetchText(`${GAME_HTML_URL}?_=${Date.now()}`);
    const info = parseGameFingerprintFromHtml(html);
    if (!info) throw new Error('游戏页面未找到入口脚本');
    return info;
  }

  function applyDynamicMerchantData(data) {
    if (!data || typeof data !== 'object') return;
    const items = Object.create(null);
    if (Array.isArray(data.items)) {
      for (const item of data.items) {
        if (item && typeof item.id === 'string') items[item.id] = item;
      }
    }
    dynamicGameMerchant.items = items;
    dynamicGameMerchant.variantPrices = data.variantPrices && typeof data.variantPrices === 'object'
      ? data.variantPrices
      : null;
    const monstersById = Object.create(null);
    if (Array.isArray(data.monsters)) {
      for (const monster of data.monsters) {
        if (monster && typeof monster.id === 'string') monstersById[monster.id] = monster;
      }
    }
    dynamicBestiaryData.monstersById = monstersById;
    const bossGrounds = [];
    if (Array.isArray(data.bossGrounds)) {
      for (const ground of data.bossGrounds) {
        if (!ground || typeof ground.id !== 'string' || !ground.boss || !ground.boss.schedule) continue;
        const kindEntry = Array.isArray(ground.kinds) ? ground.kinds[0] : null;
        const kind = kindEntry && typeof kindEntry.kind === 'string' ? kindEntry.kind : '';
        const schedule = ground.boss.schedule;
        const everyMs = Number(schedule.everyMs) || 0;
        const hours = Array.isArray(schedule.hours)
          ? schedule.hours.map((value) => Number(value)).filter((value) => Number.isFinite(value))
          : [];
        if (!(everyMs > 0) && !hours.length) continue;
        const monster = monstersById[kind];
        bossGrounds.push({
          id: ground.id,
          groundName: typeof ground.name === 'string' ? ground.name : ground.id,
          kind,
          bossName: monster && typeof monster.name === 'string' ? monster.name : (kind || ground.name || ground.id),
          band: Number(ground.band) || 0,
          offsetMs: Number(ground.boss.offsetMs) || 0,
          schedule: {
            everyMs,
            windowMs: Number(schedule.windowMs) || 0,
            noticeMs: Number(schedule.noticeMs) || 0,
            utcOffsetMs: Number(schedule.utcOffsetMs) || 0,
            hours,
          },
        });
      }
    }
    dynamicBossData.grounds = bossGrounds;
    const worksById = Object.create(null);
    if (Array.isArray(data.works)) {
      for (const work of data.works) {
        if (work && typeof work.id === 'string' && work.enemy && work.enemy.stats) worksById[work.id] = work;
      }
    }
    dynamicBestiaryData.worksById = worksById;
  }

  function dynamicMerchantPriceForId(rawId) {
    if (!rawId) return undefined;
    const id = String(rawId).split('~')[0];
    const variantPrices = dynamicGameMerchant.variantPrices;
    if (variantPrices && typeof variantPrices[id] === 'number') return variantPrices[id];
    const base = id.replace(/(?:_q_[a-z]+)?(?:_e_[a-z]+)?$/i, '');
    if (variantPrices && typeof variantPrices[base] === 'number') return variantPrices[base];
    const items = dynamicGameMerchant.items;
    if (items) {
      if (items[base] && typeof items[base].salePrice === 'number') return items[base].salePrice;
      if (items[id] && typeof items[id].salePrice === 'number') return items[id].salePrice;
    }
    return undefined;
  }

  // 这个脚本同时注入游戏和天机阁：
  // 游戏侧把只读快照写进 GM 存储；天机阁侧监听页面事件，读同一份 GM 存储。
  if (!isGame) {
    initSiteBridge();
    return;
  }

  if (page.top !== page.self) return;

  function initSiteBridge() {
    try { page.__TIANJI_SITE__ = { version: SCRIPT_VERSION, protocol: BRIDGE_PROTOCOL }; } catch (error) {}
    document.addEventListener('tianji-game-data-get', async (event) => {
      const raw = event && typeof event.detail === 'string' ? event.detail : '';
      let request;
      try {
        request = JSON.parse(raw);
      } catch (error) {
        return;
      }
      if (!request || request.source !== 'tianji-site' || typeof request.id !== 'string') return;
      let gameData = null;
      try {
        gameData = gmGet ? await gmGet(GAME_DATA_KEY, null) : null;
      } catch (error) {}
      document.dispatchEvent(new CustomEvent('tianji-game-data-get-response', {
        detail: JSON.stringify({ source: 'tianji-script', id: request.id, gameData: gameData || null }),
      }));
    });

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
    if (gmWatch) {
      gmWatch(MARKET_PUSH_KEY, (_name, _oldValue, newValue, remote) => {
        if (!remote || !newValue || typeof newValue !== 'object' || !newValue.payload) return;
        document.dispatchEvent(new CustomEvent('tianji-market-push', {
          detail: JSON.stringify({ snapshot: newValue.payload, at: newValue.at || null }),
        }));
      });
    }
    initSiteGameDataSync();
  }

  function ensureGameDataBanner(text) {
    let node = document.getElementById('tianji-game-data-banner');
    if (!node) {
      node = document.createElement('div');
      node.id = 'tianji-game-data-banner';
      node.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483646;max-width:440px;padding:10px 12px;border:1px solid rgba(214,176,107,.45);border-radius:8px;background:rgba(12,18,16,.96);color:#f3ead8;font-size:12px;line-height:1.5;box-shadow:0 8px 24px rgba(0,0,0,.35);font-family:"Microsoft YaHei","PingFang SC",sans-serif;';
      (document.body || document.documentElement).appendChild(node);
    }
    node.textContent = text;
    return node;
  }

  function initSiteGameDataSync() {
    if (siteGameDataSyncStarted) return;
    siteGameDataSyncStarted = true;
    if (gmWatch) {
      gmWatch(GAME_DATA_KEY, (_name, _oldValue, newValue, remote) => {
        if (!remote) return;
        if (!newValue || typeof newValue !== 'object' || typeof newValue.fingerprint !== 'string') return;
        let current = null;
        try { current = JSON.parse(localStorage.getItem(GAME_DATA_KEY) || 'null'); } catch (error) {}
        if (current && current.fingerprint === newValue.fingerprint) return;
        try { localStorage.setItem(GAME_DATA_KEY, JSON.stringify(newValue)); } catch (error) {}
        location.reload();
      });
    }
    window.setTimeout(() => { void checkSiteGameDataVersion(); }, 50);
  }

  async function checkSiteGameDataVersion() {
    let info;
    try {
      info = await fetchGameFingerprintViaHtml();
    } catch (error) {
      return;
    }
    if (!info) return;
    let local = null;
    try { local = JSON.parse(localStorage.getItem(GAME_DATA_KEY) || 'null'); } catch (error) {}
    let stored = null;
    try { stored = gmGet ? await gmGet(GAME_DATA_KEY, null) : null; } catch (error) {}
    const localFp = local && typeof local.fingerprint === 'string' ? local.fingerprint : '';
    const storedFp = stored && typeof stored.fingerprint === 'string' ? stored.fingerprint : '';
    const currentFp = storedFp || localFp;
    if (currentFp === info.fingerprint) {
      // GM 里已是最新数据、但本站页面缓存还没同步时，补写缓存并刷新一次让 App 启动时读取。
      if (storedFp === info.fingerprint && localFp !== info.fingerprint) {
        try { localStorage.setItem(GAME_DATA_KEY, JSON.stringify(stored)); } catch (error) {}
        location.reload();
      }
      return;
    }
    // 游戏版本变化（或本机还没有动态数据）：先删除旧缓存，再请求游戏页重新提取。
    try { localStorage.removeItem(GAME_DATA_KEY); } catch (error) {}
    if (storedFp && storedFp !== info.fingerprint) {
      try { if (gmSet) await gmSet(GAME_DATA_KEY, null); } catch (error) {}
    }
    const wasMissing = !storedFp && !localFp;
    ensureGameDataBanner(wasMissing
      ? '天机阁正在等待游戏页提供最新的物品、商人价格与配方数据…'
      : '检测到游戏数据版本更新，正在等待游戏页重新读取…');
    let requested = false;
    try {
      if (gmSet) {
        await gmSet(GAME_DATA_REQUEST_KEY, Date.now());
        requested = true;
      }
    } catch (error) {}
    window.setTimeout(() => {
      const node = document.getElementById('tianji-game-data-banner');
      if (!node) return;
      node.textContent = requested
        ? '游戏版本已更新：请打开一次游戏页（xxidle.com），天机阁会自动读取最新的物品、商人价格与配方。'
        : '请打开一次游戏页（xxidle.com），天机阁会自动读取最新的物品、商人价格与配方。';
    }, 2500);
  }

  // 在游戏页主世界执行：从数据模块（新版本 src-*.js，旧版本 island-chores）导出里按结构识别静态数据。
  // 导出变量名是构建时压缩的短名，不能依赖名字。
  function tianjiExtractGameExports(mod) {
    var isObject = function (value) { return !!value && typeof value === 'object' && !Array.isArray(value); };
    var exported = Object.values(mod);
    var values = [];
    for (var i = 0; i < exported.length; i += 1) {
      var item = exported[i];
      if (item && (typeof item === 'object' || typeof item === 'function')) values.push(item);
    }

    var baseItems = null;
    var baseItemsCount = 0;
    var richItems = null;
    var richItemsCount = 0;
    for (var vi = 0; vi < values.length; vi += 1) {
      var value = values[vi];
      if (!isObject(value)) continue;
      var keys = Object.keys(value);
      if (keys.length < 100 || keys.length > 6000) continue;
      var sample = value[keys[0]];
      if (!isObject(sample) || typeof sample.name !== 'string' || typeof sample.salePrice !== 'number' || typeof sample.category !== 'string') continue;
      var nonBase = 0;
      for (var ki = 0; ki < keys.length; ki += 1) {
        var key = keys[ki];
        var entry = value[key];
        if (/_q_|_e_|~/.test(key) || (isObject(entry) && typeof entry.baseId === 'string')) nonBase += 1;
      }
      if (nonBase <= keys.length * 0.05) {
        if (keys.length > baseItemsCount) {
          baseItemsCount = keys.length;
          baseItems = value;
        }
      } else if (keys.length > richItemsCount) {
        richItemsCount = keys.length;
        richItems = value;
      }
    }
    if (!baseItems && richItems) {
      var fallback = {};
      for (var rk = 0; rk < Object.keys(richItems).length; rk += 1) {
        var richKey = Object.keys(richItems)[rk];
        var richEntry = richItems[richKey];
        if (!/_q_|_e_|~/.test(richKey) && isObject(richEntry) && typeof richEntry.baseId !== 'string') fallback[richKey] = richEntry;
      }
      baseItems = fallback;
    }
    if (!baseItems) throw new Error('未找到游戏物品表');
    var items = [];
    var itemKeys = Object.keys(baseItems);
    for (var ik = 0; ik < itemKeys.length; ik += 1) {
      var itemId = itemKeys[ik];
      var baseItem = baseItems[itemId];
      if (!isObject(baseItem)) continue;
      var rich = richItems && isObject(richItems[itemId]) ? richItems[itemId] : null;
      var merged = Object.assign({}, rich || {}, baseItem);
      merged.id = itemId;
      items.push(merged);
    }
    if (items.length < 10) throw new Error('游戏物品表为空');

    var variantPrices = null;
    var variantPriceCount = 0;
    for (var pi = 0; pi < values.length; pi += 1) {
      var priceMap = values[pi];
      if (!isObject(priceMap)) continue;
      var priceKeys = Object.keys(priceMap);
      if (priceKeys.length < 100 || priceKeys.length > 10000) continue;
      var numericCount = 0;
      var qualityKeyCount = 0;
      for (var pk = 0; pk < priceKeys.length; pk += 1) {
        var priceKey = priceKeys[pk];
        if (typeof priceMap[priceKey] === 'number') numericCount += 1;
        if (/_q_/.test(priceKey)) qualityKeyCount += 1;
      }
      if (numericCount === priceKeys.length && qualityKeyCount > 0 && priceKeys.length > variantPriceCount) {
        variantPriceCount = priceKeys.length;
        variantPrices = priceMap;
      }
    }
    if (!variantPrices && richItems) {
      variantPrices = {};
      var richKeys = Object.keys(richItems);
      for (var rp = 0; rp < richKeys.length; rp += 1) {
        var richPriceEntry = richItems[richKeys[rp]];
        if (isObject(richPriceEntry) && typeof richPriceEntry.salePrice === 'number') variantPrices[richKeys[rp]] = richPriceEntry.salePrice;
      }
    }

    var works = null;
    var monsters = null;
    var farms = null;
    var skills = null;
    var xpTable = null;
    var bossGrounds = null;
    for (var ai = 0; ai < values.length; ai += 1) {
      var arr = values[ai];
      if (!Array.isArray(arr) || arr.length === 0) continue;
      var first = arr[0];
      if (arr.length >= 30 && isObject(first) && typeof first.id === 'string' && typeof first.skill === 'string' && typeof first.durationMs === 'number' && isObject(first.inputs) && isObject(first.outputs)) {
        if (!works || arr.length > works.length) works = arr;
      }
      if (arr.length >= 20 && isObject(first) && typeof first.id === 'string' && typeof first.name === 'string' && typeof first.element === 'string' && first.band !== undefined) {
        if (!monsters || arr.length > monsters.length) monsters = arr;
      }
      if (arr.length >= 5 && arr.length <= 80 && isObject(first) && Array.isArray(first.kinds) && isObject(first.boss) && isObject(first.boss.schedule)) {
        var groundsOk = true;
        for (var gi = 0; gi < arr.length; gi += 1) {
          var ground = arr[gi];
          if (!isObject(ground) || typeof ground.id !== 'string' || !Array.isArray(ground.kinds) || !isObject(ground.boss) || !isObject(ground.boss.schedule)) { groundsOk = false; break; }
        }
        if (groundsOk && (!bossGrounds || arr.length > bossGrounds.length)) bossGrounds = arr;
      }
      if (arr.length >= 3 && arr.length <= 60 && isObject(first) && typeof first.seed === 'string' && typeof first.growMs === 'number' && typeof first.yield === 'number') {
        var farmsOk = true;
        for (var fi = 0; fi < arr.length; fi += 1) {
          var farm = arr[fi];
          if (!isObject(farm) || typeof farm.seed !== 'string' || typeof farm.growMs !== 'number' || typeof farm.yield !== 'number') { farmsOk = false; break; }
        }
        if (farmsOk && (!farms || arr.length > farms.length)) farms = arr;
      }
      if (arr.length >= 10 && arr.length <= 40 && isObject(first) && typeof first.id === 'string' && typeof first.name === 'string' && typeof first.enabled === 'boolean') {
        var skillsOk = true;
        for (var si = 0; si < arr.length; si += 1) {
          var skill = arr[si];
          if (!isObject(skill) || typeof skill.id !== 'string' || typeof skill.name !== 'string' || typeof skill.enabled !== 'boolean') { skillsOk = false; break; }
        }
        if (skillsOk && (!skills || arr.length > skills.length)) skills = arr;
      }
      if (arr.length >= 100 && typeof first === 'number' && first === 0) {
        var xpOk = true;
        for (var xi = 0; xi < arr.length; xi += 1) {
          if (typeof arr[xi] !== 'number') { xpOk = false; break; }
        }
        if (xpOk && (!xpTable || arr.length > xpTable.length)) xpTable = arr;
      }
    }
    if (!works || works.length < 10) throw new Error('未找到游戏工作/配方表');
    return {
      items: items,
      works: works,
      monsters: monsters || [],
      farms: farms || [],
      skills: skills || [],
      xpTable: xpTable || [],
      variantPrices: variantPrices || {},
      bossGrounds: bossGrounds || [],
      extractorVersion: 3,
    };
  }

  function extractGameDataFromGameModule(url) {
    return new Promise((resolve, reject) => {
      const nonce = `tgd-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      let settled = false;
      const onResult = (event) => {
        let message;
        try { message = JSON.parse(event.detail); } catch (error) { return; }
        if (!message || message.nonce !== nonce) return;
        finish(message.ok ? null : new Error(message.error || '读取游戏静态数据失败'), message.ok ? message.data : null);
      };
      const timer = window.setTimeout(() => finish(new Error('读取游戏静态数据超时')), 20000);
      const finish = (error, data) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        document.removeEventListener('tianji-game-data-result', onResult);
        if (error) reject(error);
        else resolve(data);
      };
      document.addEventListener('tianji-game-data-result', onResult);
      try {
        const script = document.createElement('script');
        script.type = 'module';
        script.textContent = "import(" + JSON.stringify(url) + ").then(function(mod){try{window.__TIANJI_BESTIARY_MODULE__=mod;var extractor=" + tianjiExtractGameExports.toString() + ";var data=extractor(mod);document.dispatchEvent(new CustomEvent('tianji-game-data-result',{detail:JSON.stringify({nonce:" + JSON.stringify(nonce) + ",ok:true,data:data})}));}catch(error){document.dispatchEvent(new CustomEvent('tianji-game-data-result',{detail:JSON.stringify({nonce:" + JSON.stringify(nonce) + ",ok:false,error:String(error&&error.message||error)})}));}}).catch(function(error){document.dispatchEvent(new CustomEvent('tianji-game-data-result',{detail:JSON.stringify({nonce:" + JSON.stringify(nonce) + ",ok:false,error:String(error&&error.message||error)})}));});";
        (document.head || document.documentElement).appendChild(script);
        script.remove();
      } catch (error) {
        finish(error);
      }
    });
  }

  let gameDataSyncing = false;
  async function ensureGameData(force) {
    if (!isGame || gameDataSyncing) return;
    gameDataSyncing = true;
    try {
      const info = await fetchGameFingerprintViaHtml();
      let stored = null;
      try { stored = gmGet ? await gmGet(GAME_DATA_KEY, null) : null; } catch (error) {}
      let cachedMatches = false;
      let cacheHasMonsters = false;
      let cacheHasBossGrounds = false;
      if (!force && stored && stored.fingerprint === info.fingerprint && stored.data) {
        applyDynamicMerchantData(stored.data);
        cachedMatches = true;
        cacheHasMonsters = Array.isArray(stored.data.monsters) && stored.data.monsters.length > 0;
        cacheHasBossGrounds = Array.isArray(stored.data.bossGrounds) && stored.data.bossGrounds.length > 0;
        if (cacheHasMonsters && cacheHasBossGrounds && page.__TIANJI_BESTIARY_MODULE__) return;
      }
      const data = await extractGameDataFromGameModule(location.origin + info.dataChunk);
      if (!cachedMatches || !cacheHasMonsters || !cacheHasBossGrounds) {
        const envelope = { kind: 'xxidle-game-data', version: 1, fingerprint: info.fingerprint, capturedAt: Date.now(), data };
        if (gmSet) await gmSet(GAME_DATA_KEY, envelope);
      }
      applyDynamicMerchantData(data);
    } catch (error) {
      console.warn('[天机阁] 读取游戏静态数据失败', error);
    } finally {
      gameDataSyncing = false;
    }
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
  const MARKET_QUOTES_TTL_MS = 60 * 60 * 1000;
  const state = {
    welcome: null,
    welcomeAt: 0,
    save: null,
    socket: null,
    reqId: 1000000000,
    marketPending: false,
    marketAt: 0,
    marketQuotesAt: 0,
    /** 是否已收到一次游戏的完整 market_summary；只有完整行情导入才清理旧价。 */
    marketFull: false,
    /** 从 GM 快照恢复的行情时间；新行情到达后 marketQuotesAt 会前进，不再相等。 */
    marketCachedAt: 0,
    marketItems: new Map(),
    marketMessages: 0,
    marketTaxPercent: null,
    bonuses: null,
    monsterTuning: null,
    types: Object.create(null),
    lastMessageAt: 0,
    sockets: 0,
    sect: null,
  };

  // ── 队友与实体追踪 ─────────────────────────────────────────
  // 只读记录 welcome / realm_party / batch 帧，供舆图队友坐标与离线提醒使用。
  // 不改写游戏收到的任何帧，不注册玩家显示选项，也不修改游戏的玩家显示设置。
  const teamTracker = {
    accountId: null,
    selfName: '',
    party: null,
    partyLoaded: false,
    teammateNames: new Set(),
    entities: new Map(),
  };

  // 清理旧版同猎筛选留下的本机标记；不再干预游戏自己的 xiuxian.playerDisplay。
  try {
    localStorage.removeItem('xiuxian.playerDisplayTeam');
    localStorage.removeItem('xiuxian.playerDisplayTeamParty');
  } catch (e) {}

  function teamRecomputeTeammates() {
    const next = new Set();
    if (!teamTracker.partyLoaded) {
      teamTracker.teammateNames = next;
      return;
    }
    const members = teamTracker.party && Array.isArray(teamTracker.party.members) ? teamTracker.party.members : [];
    for (const member of members) {
      if (!member || typeof member.name !== 'string' || !member.name) continue;
      if (teamTracker.accountId != null && member.account === teamTracker.accountId) continue;
      if (teamTracker.accountId == null && teamTracker.selfName && member.name === teamTracker.selfName) continue;
      next.add(member.name);
    }
    teamTracker.teammateNames = next;
  }

  function teamHandleParty(party) {
    teamTracker.party = party || null;
    teamTracker.partyLoaded = true;
    teamRecomputeTeammates();
    if (!party || party.id == null) {
      teamTelemetryReset(null);
    } else {
      teamTelemetrySyncParty(party);
    }
  }

  function teamHandleWelcome(data) {
    teamTracker.entities.clear();
    teamMapReset();
    teamTelemetryReset(null);
    teamTracker.party = null;
    teamTracker.partyLoaded = false;
    teamTracker.selfName = (data.self && typeof data.self.name === 'string' && data.self.name)
      || (data.account && typeof data.account.name === 'string' && data.account.name)
      || '';
    const accountId = data.account && data.account.id;
    teamTracker.accountId = Number.isFinite(accountId) ? accountId : null;
    teamRecomputeTeammates();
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
    const previous = teamTracker.entities.get(entity.id);
    const motion = teamNewerMotion(previous && previous.motion, entity.motion);
    const entry = {
      id: entity.id,
      name: typeof entity.name === 'string' && entity.name ? entity.name : ((previous && previous.name) || ''),
      enter: entity,
      motion: motion || (previous && previous.motion) || entity.motion || null,
    };
    teamTracker.entities.set(entity.id, entry);
    teamMapRememberEntity(entry, true);
  }

  function teamRecordMove(event) {
    if (!event || !Number.isFinite(event.id) || !event.m) return;
    const entry = teamTracker.entities.get(event.id);
    if (!entry) return;
    const motion = teamNewerMotion(entry.motion, event.m);
    if (motion) {
      entry.motion = motion;
      teamMapRememberEntity(entry, true);
    }
  }

  // 队友位置与离线提醒只旁路读取帧，原帧照常交给游戏处理。
  function teamTrackFrame(data) {
    if (!data || typeof data !== 'object') return;
    if (data.t === 'welcome') {
      teamHandleWelcome(data);
      return;
    }
    if (data.t === 'party_telemetry') {
      teamTrackPartyTelemetry(data);
      return;
    }
    if ((data.t === 'realm_party' || data.t === 'realm_party_result') && data.party !== undefined) {
      teamHandleParty(data.party);
      return;
    }
    if (data.t !== 'batch' || !Array.isArray(data.ev)) return;
    for (const event of data.ev) {
      if (!event || typeof event !== 'object') continue;
      if (event.k === 'enter') {
        teamRecordEnter(event.e);
      } else if (event.k === 'move') {
        teamRecordMove(event);
      } else if (event.k === 'leave') {
        const leaving = teamTracker.entities.get(event.id);
        if (leaving) teamMapRememberEntity(leaving, false);
        teamTracker.entities.delete(event.id);
      }
    }
  }

  // ── 队伍战斗统计：近 1 小时固定容量滚动桶 ──────────────────
  // party_telemetry 约每 2 秒一帧。按账号聚合到 10 秒桶：桶内只保留计数、
  // 各类均值累计和、峰值与观测期间新增击杀；每账号固定环形槽位，绝不按帧追加。
  const TEAM_HISTORY_WINDOW_MS = 60 * 60 * 1000;
  const TEAM_HISTORY_BUCKET_MS = 10 * 1000;
  const TEAM_HISTORY_CAPACITY = Math.ceil(TEAM_HISTORY_WINDOW_MS / TEAM_HISTORY_BUCKET_MS) + 2;
  const TEAM_HISTORY_MAX_ACCOUNTS = 8;
  const teamTelemetry = {
    partyId: null,
    frames: 0,
    lastAt: 0,
    accounts: new Map(),
  };

  function teamTelemetryReset(partyId) {
    teamTelemetry.partyId = partyId == null ? null : String(partyId);
    teamTelemetry.frames = 0;
    teamTelemetry.lastAt = 0;
    teamTelemetry.accounts.clear();
  }

  function teamTelemetrySyncParty(party) {
    const partyId = party && party.id != null ? String(party.id) : null;
    if (teamTelemetry.partyId !== partyId) teamTelemetryReset(partyId);
    if (partyId == null) return;
    const members = Array.isArray(party.members) ? party.members : [];
    const active = new Set();
    for (const member of members) {
      if (!member || member.account == null) continue;
      const account = String(member.account);
      active.add(account);
      let entry = teamTelemetry.accounts.get(account);
      if (!entry) {
        if (teamTelemetry.accounts.size >= TEAM_HISTORY_MAX_ACCOUNTS) continue;
        entry = {
          account,
          name: '',
          primary: '',
          buckets: new Array(TEAM_HISTORY_CAPACITY),
          lastKills: null,
          lastSeenAt: 0,
        };
        teamTelemetry.accounts.set(account, entry);
      }
      if (typeof member.name === 'string' && member.name) entry.name = member.name;
      if (typeof member.primary === 'string') entry.primary = member.primary;
    }
    for (const account of teamTelemetry.accounts.keys()) {
      if (!active.has(account)) teamTelemetry.accounts.delete(account);
    }
  }

  function teamTelemetryBucket(entry, start) {
    const slot = Math.floor(start / TEAM_HISTORY_BUCKET_MS) % TEAM_HISTORY_CAPACITY;
    let bucket = entry.buckets[slot];
    if (!bucket) {
      bucket = {
        start: -1,
        count: 0,
        sumDps: 0,
        maxDps: 0,
        sumDtps: 0,
        maxDtps: 0,
        sumHps: 0,
        maxHps: 0,
        kills: 0,
      };
      entry.buckets[slot] = bucket;
    }
    if (bucket.start !== start) {
      bucket.start = start;
      bucket.count = 0;
      bucket.sumDps = 0;
      bucket.maxDps = 0;
      bucket.sumDtps = 0;
      bucket.maxDtps = 0;
      bucket.sumHps = 0;
      bucket.maxHps = 0;
      bucket.kills = 0;
    }
    return bucket;
  }

  function teamTrackPartyTelemetry(data) {
    if (!data || !data.members || data.partyId == null) return;
    const party = teamTracker.party;
    if (!teamTracker.partyLoaded || !party || String(party.id) !== String(data.partyId)) return;
    if (teamTelemetry.partyId !== String(data.partyId)) teamTelemetrySyncParty(party);
    const at = Number(data.at) || Date.now();
    const start = Math.floor(at / TEAM_HISTORY_BUCKET_MS) * TEAM_HISTORY_BUCKET_MS;
    teamTelemetry.frames += 1;
    teamTelemetry.lastAt = at;
    for (const [rawAccount, sample] of Object.entries(data.members)) {
      if (!sample || typeof sample !== 'object') continue;
      const entry = teamTelemetry.accounts.get(String(rawAccount));
      if (!entry) continue;
      const dps = Math.max(0, Number(sample.dps) || 0);
      const dtps = Math.max(0, Number(sample.dtps) || 0);
      const hps = Math.max(0, Number(sample.hps) || 0);
      const bucket = teamTelemetryBucket(entry, start);
      bucket.count += 1;
      bucket.sumDps += dps;
      if (dps > bucket.maxDps) bucket.maxDps = dps;
      bucket.sumDtps += dtps;
      if (dtps > bucket.maxDtps) bucket.maxDtps = dtps;
      bucket.sumHps += hps;
      if (hps > bucket.maxHps) bucket.maxHps = hps;
      const kills = Math.max(0, Math.floor(Number(sample.kills) || 0));
      if (entry.lastKills != null) {
        // kills 是「本趟击杀」累计值；变小按新一趟处理。首帧只建立基线，不倒推历史击杀。
        const added = kills >= entry.lastKills ? kills - entry.lastKills : kills;
        if (added > 0) bucket.kills += added;
      }
      entry.lastKills = kills;
      entry.lastSeenAt = at;
    }
    teamTelemetryTick();
  }

  function teamTelemetrySummaries(now = Date.now()) {
    const cutoff = now - TEAM_HISTORY_WINDOW_MS;
    const party = teamTracker.party;
    const members = teamTracker.partyLoaded && party && Array.isArray(party.members) ? party.members : [];
    const rows = [];
    for (const member of members) {
      if (!member || member.account == null) continue;
      const account = String(member.account);
      const entry = teamTelemetry.accounts.get(account);
      let count = 0;
      let sumDps = 0;
      let maxDps = 0;
      let sumDtps = 0;
      let maxDtps = 0;
      let sumHps = 0;
      let maxHps = 0;
      let kills = 0;
      let usedBuckets = 0;
      let oldestAt = 0;
      if (entry) {
        for (const bucket of entry.buckets) {
          if (!bucket || !bucket.count || bucket.start < cutoff || bucket.start > now + TEAM_HISTORY_BUCKET_MS) continue;
          count += bucket.count;
          sumDps += bucket.sumDps;
          if (bucket.maxDps > maxDps) maxDps = bucket.maxDps;
          sumDtps += bucket.sumDtps;
          if (bucket.maxDtps > maxDtps) maxDtps = bucket.maxDtps;
          sumHps += bucket.sumHps;
          if (bucket.maxHps > maxHps) maxHps = bucket.maxHps;
          kills += bucket.kills;
          usedBuckets += 1;
          if (!oldestAt || bucket.start < oldestAt) oldestAt = bucket.start;
        }
      }
      rows.push({
        account,
        name: entry && entry.name ? entry.name : (typeof member.name === 'string' && member.name ? member.name : account),
        primary: entry ? entry.primary : (member.primary || ''),
        samples: count,
        avgDps: count ? sumDps / count : 0,
        peakDps: maxDps,
        avgDtps: count ? sumDtps / count : 0,
        peakDtps: maxDtps,
        avgHps: count ? sumHps / count : 0,
        peakHps: maxHps,
        kills,
        killShare: 0,
        usedBuckets,
        oldestAt,
        lastSeenAt: entry ? entry.lastSeenAt : 0,
      });
    }
    const totalKills = rows.reduce((sum, row) => sum + row.kills, 0);
    for (const row of rows) row.killShare = totalKills > 0 ? row.kills / totalKills : 0;
    return rows;
  }

  function teamTelemetryDebug(now = Date.now()) {
    const rows = teamTelemetrySummaries(now);
    let allocatedBuckets = 0;
    let retainedSamples = 0;
    for (const entry of teamTelemetry.accounts.values()) {
      allocatedBuckets += entry.buckets.reduce((sum, bucket) => sum + (bucket ? 1 : 0), 0);
    }
    for (const row of rows) retainedSamples += row.samples;
    return {
      windowMs: TEAM_HISTORY_WINDOW_MS,
      bucketMs: TEAM_HISTORY_BUCKET_MS,
      capacityPerAccount: TEAM_HISTORY_CAPACITY,
      maxAccounts: TEAM_HISTORY_MAX_ACCOUNTS,
      maxBucketSlots: TEAM_HISTORY_MAX_ACCOUNTS * TEAM_HISTORY_CAPACITY,
      partyId: teamTelemetry.partyId,
      frames: teamTelemetry.frames,
      lastAt: teamTelemetry.lastAt,
      accounts: teamTelemetry.accounts.size,
      allocatedBuckets,
      allocatedBucketSlots: teamTelemetry.accounts.size * TEAM_HISTORY_CAPACITY,
      retainedSamples,
      rows: rows.map((row) => ({
        ...row,
        avgDps: Math.round(row.avgDps * 100) / 100,
        avgDtps: Math.round(row.avgDtps * 100) / 100,
        avgHps: Math.round(row.avgHps * 100) / 100,
        usedBuckets: row.usedBuckets,
      })),
    };
  }

  function teamTelemetryFormat(value, digits = 0) {
    const number = Math.max(0, Number(value) || 0);
    if (number >= 100000000) return `${(number / 100000000).toFixed(1)}亿`;
    if (number >= 10000) return `${(number / 10000).toFixed(1)}万`;
    if (number >= 1000) return `${(number / 1000).toFixed(1)}k`;
    return number.toFixed(digits).replace(/\.0+$/, '');
  }

  function teamTelemetryTick() {
    const hud = document.querySelector('.party-hud');
    let section = hud ? hud.querySelector(':scope > .tianji-party-history') : null;
    const rows = teamTelemetrySummaries();
    if (!hud || !rows.some((row) => row.samples > 0)) {
      if (section) section.remove();
      return;
    }
    vaultEnsureStyle();
    if (!section) {
      section = document.createElement('section');
      section.className = 'tianji-party-history';
      section.setAttribute('aria-label', '近1小时战斗统计');
    }
    if (section.parentElement !== hud) {
      const actions = hud.querySelector(':scope > .party-hud-actions');
      hud.insertBefore(section, actions || null);
    }
    const title = `近1小时滚动统计：${TEAM_HISTORY_BUCKET_MS / 1000}秒桶，每个账号固定${TEAM_HISTORY_CAPACITY}个槽位，最多${TEAM_HISTORY_MAX_ACCOUNTS}人；` +
      '离队、换队、刷新页面或重新握手时清空。秒伤/承伤/治疗为收到的遥测帧算术平均，峰值为单帧最大值；' +
      '击杀为观测期间「本趟击杀」的正增量之和，击杀占比仅表示观测新增击杀的份额，不是收益分配。';
    const rowsHtml = rows.map((row) => {
      const name = gearEscapeHtml(row.name);
      if (!row.samples) {
        return `<div class="tianji-party-history-row is-empty" data-tianji-history-account="${gearEscapeHtml(row.account)}">` +
          `<div class="tianji-party-history-main"><b>${name}</b><span>等待遥测帧</span></div></div>`;
      }
      const share = `${(row.killShare * 100).toFixed(1).replace(/\.0$/, '')}%`;
      const rowTitle = `${row.name}：采样 ${row.samples} 次；平均秒伤 ${teamTelemetryFormat(row.avgDps)}；峰值秒伤 ${teamTelemetryFormat(row.peakDps)}；` +
        `平均承伤 ${teamTelemetryFormat(row.avgDtps, 1)}；峰值承伤 ${teamTelemetryFormat(row.peakDtps)}；` +
        `平均治疗 ${teamTelemetryFormat(row.avgHps, 1)}；峰值治疗 ${teamTelemetryFormat(row.peakHps)}；观测新增击杀 ${row.kills}（全队占比 ${share}）。`;
      return `<div class="tianji-party-history-row" data-tianji-history-account="${gearEscapeHtml(row.account)}" title="${gearEscapeHtml(rowTitle)}">` +
        `<div class="tianji-party-history-main"><b>${name}</b><span>击杀 ${row.kills.toLocaleString('en-US')} · ${share}</span></div>` +
        `<div class="tianji-party-history-sub">` +
        `<span>均伤 <em>${teamTelemetryFormat(row.avgDps)}</em></span>` +
        `<span>峰 <em>${teamTelemetryFormat(row.peakDps)}</em></span>` +
        `<span>均承 <em>${teamTelemetryFormat(row.avgDtps, 1)}</em></span>` +
        `<span>均疗 <em>${teamTelemetryFormat(row.avgHps, 1)}</em></span>` +
        `</div></div>`;
    }).join('');
    const html = `<div class="tianji-party-history-head" title="${gearEscapeHtml(title)}"><strong>天机阁 · 近1小时战斗</strong><small>${teamTelemetry.frames} 帧</small></div>` +
      rowsHtml +
      `<div class="tianji-party-history-foot" title="${gearEscapeHtml(title)}">${TEAM_HISTORY_BUCKET_MS / 1000}秒桶 · 固定${TEAM_HISTORY_CAPACITY}桶/人</div>`;
    if (section.__tianjiHistoryHtml === html) return;
    section.innerHTML = html;
    section.__tianjiHistoryHtml = html;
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
    teamTrackFrame(data);

    if (data.t === 'welcome') {
      state.welcome = data;
      state.welcomeAt = Date.now();
      state.monsterTuning = data.monsters || null;
      void ensureGameData(false);
    }
    if (data.t === 'monsters') {
      state.monsterTuning = data.tuning || (data.monsters && data.monsters.tuning) || null;
    }
    if (data.t === 'game' && data.save) state.save = data.save;
    if (data.t === 'game_patch' && data.set) {
      state.save = mergeSave(state.save || {}, data.set);
    }
    if (data.t === 'game' || data.t === 'game_patch') noteTaskFrame();
    if (data.t === 'sect_state' && data.state) state.sect = data.state;
    if (data.t === 'notice') {
      if (data.celebration) scheduleCelebrationCheck();
    }
    if (data.t === 'market_summary') {
      ingestMarketRows(data.rows, data.full === true);
      state.marketQuotesAt = Date.now();
    }
    if (data.t === 'market_depth' && data.itemId) {
      const book = data.book || {};
      ingestMarketSide(data.itemId, 'buy', book.ask ?? book.asks?.[0] ?? data.ask);
      ingestMarketSide(data.itemId, 'sell', book.bid ?? book.bids?.[0] ?? data.bid);
      state.marketQuotesAt = Date.now();
    }
    if (data.t === 'market_result' && data.view) {
      ingestMarketView(data.view);
      state.marketPending = false;
      state.marketQuotesAt = Date.now();
    }
    // 坊市消息通常不是 batch（batch 是世界帧），跳过以降低开销。
    if (data.t !== 'batch' && data.t !== 'market_result') {
      scanMarket(data);
    }
    if (['welcome', 'game', 'game_patch', 'sect_state', 'market_summary', 'market_depth', 'market_result'].includes(data.t)) {
      scheduleSnapshotSave();
    }
    if (data.t === 'market_summary' && data.full === true) {
      marketPushArmed = true;
      scheduleMarketPush();
    } else if (marketPushArmed && (data.t === 'market_summary' || data.t === 'market_depth' || data.t === 'market_result')) {
      scheduleMarketPush();
    }
  }

  let snapshotTimer = 0;
  let snapshotSaving = false;
  let snapshotDirty = false;
  let siteTab = null;
  let marketPushTimer = 0;
  let marketPushBusy = false;
  let marketPushArmed = false;
  function scheduleSnapshotSave() {
    if (!gmSet || snapshotTimer) return;
    snapshotTimer = window.setTimeout(() => {
      snapshotTimer = 0;
      void saveSnapshot();
    }, 180);
  }
  async function saveSnapshot() {
    if (!gmSet) return null;
    if (snapshotSaving) {
      snapshotDirty = true;
      return null;
    }
    snapshotSaving = true;
    try {
      const payload = buildPayload();
      await gmSet(SNAPSHOT_KEY, { at: Date.now(), payload });
      return payload;
    } catch (error) {
      // GM 存储不可用时，游戏内推送仍然可用。
      return null;
    } finally {
      snapshotSaving = false;
      if (snapshotDirty) {
        snapshotDirty = false;
        scheduleSnapshotSave();
      }
    }
  }
  function scheduleMarketPush() {
    window.clearTimeout(marketPushTimer);
    marketPushTimer = window.setTimeout(() => {
      marketPushTimer = 0;
      marketPushArmed = false;
      if (!gmSet && !siteTab) return;
      void pushMarketSnapshot();
    }, 900);
  }
  async function pushMarketSnapshot() {
    if (marketPushBusy) {
      scheduleMarketPush();
      return;
    }
    marketPushBusy = true;
    try {
      while (snapshotSaving) await new Promise((resolve) => window.setTimeout(resolve, 25));
      const payload = await saveSnapshot() || buildPayload();
      if (!payload || !payload.market || !payload.market.capturedAt) return;
      if (gmSet) {
        try {
          await gmSet(MARKET_PUSH_KEY, { at: Date.now(), payload });
        } catch (error) { /* 站点未打开或 GM 写入失败时仍可尝试 postMessage */ }
      }
      if (siteTab) {
        try {
          if (siteTab.closed) siteTab = null;
          else siteTab.postMessage({ type: 'XXIDLE_TIANJI_SNAPSHOT', payload }, new URL(getSiteUrl()).origin);
        } catch (error) {
          siteTab = null;
        }
      }
    } finally {
      marketPushBusy = false;
    }
  }

  // 天机阁点「同步」时只提示用户手动打开坊市；脚本不再代点任何游戏 UI。
  // 首次轮询只把旧请求记为基线，避免刷新游戏页时反复弹提示。
  let lastRefreshRequest = null;
  let lastMarketRefreshPromptAt = 0;
  function promptManualMarketRefresh() {
    const now = Date.now();
    if (now - lastMarketRefreshPromptAt < 15000) return;
    lastMarketRefreshPromptAt = now;
    showMarketRefreshToast('刷新行情：请手动点开游戏里的「坊市」，行情会自动缓存。');
  }
  async function pollRefreshRequest() {
    if (!gmGet) return;
    try {
      const at = Number(await gmGet(REFRESH_KEY, 0)) || 0;
      if (lastRefreshRequest === null) {
        lastRefreshRequest = at;
        return;
      }
      if (at > lastRefreshRequest) {
        lastRefreshRequest = at;
        promptManualMarketRefresh();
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
      if (lastRefreshRequest !== null && at <= lastRefreshRequest) return;
      lastRefreshRequest = at;
      promptManualMarketRefresh();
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
    if (clear) {
      state.marketItems.clear();
      state.marketFull = true;
      state.marketAt = Date.now();
    }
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

  /**
   * 页面刷新后先用 GM 里上一次快照的行情兜底，避免仓库悬浮窗在没打开坊市前一律“暂无行情”。
   * 这不是新行情：不恢复 marketFull，避免把旧行情当作完整行情参与清理；时间也保留为旧时间。
   */
  async function restoreCachedMarketQuotes() {
    if (!gmGet || state.marketItems.size > 0 || state.marketMessages > 0) return;
    try {
      const stored = await gmGet(SNAPSHOT_KEY, null);
      if (state.marketItems.size > 0 || state.marketMessages > 0) return;
      const market = stored && stored.payload && stored.payload.market;
      if (!market || !Array.isArray(market.items) || !market.items.length) return;
      const at = Number(market.at) || Number(stored.at) || 0;
      market.items.forEach((row) => {
        if (!row || typeof row !== 'object') return;
        const id = String(row.id || row.itemId || '').trim();
        if (!id) return;
        state.marketItems.set(id, {
          id,
          name: row.name || id,
          buy: row.buy,
          sell: row.sell,
          buyQty: row.buyQty,
          sellQty: row.sellQty,
          trade: row.trade,
          tradeTrades: row.tradeTrades,
          tradeReliable: row.tradeReliable,
        });
      });
      if (!state.marketItems.size) return;
      state.marketAt = at;
      state.marketQuotesAt = at;
      state.marketCachedAt = at;
      const tax = Number(stored.payload.meta && stored.payload.meta.marketTaxPercent);
      if (state.marketTaxPercent == null && Number.isFinite(tax) && tax >= 0 && tax <= 50) {
        state.marketTaxPercent = tax;
      }
    } catch (error) {
      // 缓存读取失败不影响正常捕获；用户手动打开坊市后会重新填充。
    }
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
    const marketCapturedAt = Number(state.marketQuotesAt) || Number(state.marketAt) || Date.now();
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
      market: marketItems.length || state.marketFull
        ? { at: marketCapturedAt, capturedAt: marketCapturedAt, items: marketItems, full: state.marketFull === true }
        : undefined,
      meta: {
        importId: importId || `sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        bridgeProtocol: BRIDGE_PROTOCOL,
        scriptVersion: SCRIPT_VERSION,
        socketCount: state.sockets,
        messageTypes: state.types,
        marketMessages: state.marketMessages,
        marketTaxPercent: state.marketTaxPercent,
        bonuses: state.bonuses,
        marketView: state.marketMessages > 0,
        capturedAt: new Date().toISOString(),
      },
    };
  }

  function getSiteUrl() {
    return SITE_DEFAULT;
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
    </style>
    <button class="site-btn" id="open-site" title="打开天机阁">天机阁</button>
  `;

  const siteBtn = shadow.getElementById('open-site');

  let marketRefreshToastEl = null;
  let marketRefreshToastTimer = 0;
  function showMarketRefreshToast(message) {
    if (!shadow) return;
    if (!marketRefreshToastEl) {
      marketRefreshToastEl = document.createElement('div');
      marketRefreshToastEl.className = 'tianji-market-refresh-toast';
      marketRefreshToastEl.setAttribute('role', 'status');
      marketRefreshToastEl.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;max-width:min(620px,90vw);padding:10px 16px;border:1px solid rgba(214,176,107,.55);border-radius:8px;background:rgba(16,20,17,.96);box-shadow:0 8px 26px rgba(0,0,0,.45);color:#f1dfb5;font-size:13px;line-height:1.6;text-align:center;pointer-events:none;';
      shadow.appendChild(marketRefreshToastEl);
    }
    marketRefreshToastEl.textContent = message;
    marketRefreshToastEl.style.display = 'block';
    window.clearTimeout(marketRefreshToastTimer);
    marketRefreshToastTimer = window.setTimeout(() => {
      if (marketRefreshToastEl) marketRefreshToastEl.style.display = 'none';
    }, 7000);
  }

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
    if (opened) {
      siteTab = opened;
      opened.opener = null;
    }
  });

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
    const mode = document.querySelector('#work-mode-quantity');
    const chosen = !!(mode && mode.classList.contains('chosen'));
    // 游戏 2026-12 的布局把安排控件放进 .work-plan；.ledger-plan 现在只是底部操作栏。
    // 跟着选中的模式按钮找最近的容器，旧版 .ledger-plan 布局仍兼容。
    const plan = mode && mode.closest('.work-plan, .ledger-plan');
    if (!mode || !chosen || !plan || plan.getBoundingClientRect().width <= 0) {
      if (etaSkill.el) etaSkill.el.style.display = 'none';
      return;
    }
    // 采集写「采满 N 份后停下」，制作写「做满 N 份，成品回仓」。
    const anchor = [...plan.querySelectorAll('p')].find((node) => /(?:采满|做满)\s*[\d,]+\s*份/.test(node.textContent || ''));
    if (!anchor) {
      if (etaSkill.el) etaSkill.el.style.display = 'none';
      return;
    }
    const input = plan.querySelector('.quantity-row input');
    const quantityText = /(?:采满|做满)\s*([\d,]+)\s*份/.exec(anchor.textContent || '');
    const quantity = input && input.value !== ''
      ? Number(input.value) || 0
      : quantityText
        ? Number(quantityText[1].replace(/,/g, '')) || 0
        : 0;
    if (!(quantity > 0)) {
      if (etaSkill.el) etaSkill.el.style.display = 'none';
      return;
    }
    // 制作类作品的左列 .ledger-info 只显示材料，没有「每份 x 秒」；
    // 制作/采集的周期都在当前作品的明细卡 `.ledger-card` 里。
    const detail = document.querySelector('.ledger-detail-scroll .ledger-card') || document.querySelector('.ledger-card');
    const info = document.querySelector('.ledger-row.selected .ledger-info')
      || document.querySelector('.ledger-row.running.selected .ledger-info')
      || document.querySelector('.ledger-info');
    const row = document.querySelector('.ledger-row.running.selected');
    const cycleMatch = /每份\s*([\d.]+)\s*秒/.exec((detail && detail.textContent) || '')
      || /每份\s*([\d.]+)\s*秒/.exec((info && info.textContent) || '')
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
  const BOSS_NOTIFIED_KEY = 'tianji-boss-notified-v1';
  const CELEBRATION_TIERS = { 1: '同喜喜帖', 2: '九州礼花', 3: '万仙天灯' };
  const NOTIFY_DEFAULTS = {
    idle: true,
    idleSeconds: 60,
    farm: true,
    farmThreshold: 1,
    celebration: true,
    teammateOffline: true,
    teammateOfflineMinutes: 10,
    boss: true,
    bossMinutes: 5,
    bossIds: null,
    wornTooltip: true,
  };
  let notifySettings = notifyReadSettings();
  let notifyStyleReady = false;
  let idleSince = 0;
  let idleNotified = false;
  let farmSeen = loadFarmSeen();
  let celebrationBusy = false;
  let celebrationTimer = 0;
  let bossNotified = loadBossNotified();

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

  function loadBossNotified() {
    try {
      const raw = JSON.parse(localStorage.getItem(BOSS_NOTIFIED_KEY) || '{}');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const out = {};
      for (const [id, value] of Object.entries(raw)) {
        const at = Number(value);
        if (id && Number.isFinite(at) && at > 0) out[id] = at;
      }
      return out;
    } catch (e) {
      return {};
    }
  }

  function saveBossNotified() {
    try {
      localStorage.setItem(BOSS_NOTIFIED_KEY, JSON.stringify(bossNotified));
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
        teammateOffline: raw.teammateOffline !== false,
        teammateOfflineMinutes: Math.max(1, Math.min(1440, Math.floor(Number(raw.teammateOfflineMinutes) || 10))),
        boss: raw.boss !== false,
        bossMinutes: raw.bossMinutes == null ? 5 : Math.max(0, Math.min(600, Math.floor(Number(raw.bossMinutes) || 0))),
        bossIds: Array.isArray(raw.bossIds) ? raw.bossIds.filter((id) => typeof id === 'string') : null,
        wornTooltip: raw.wornTooltip !== false,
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
        notifySend('天机阁 · 测试通知', '通知功能正常，静候、灵田成熟、喜帖、首领和队友离线会按设置提醒。', 'test');
      }
      return;
    }
    if (notifyHasGm()) {
      const sent = notifySend('天机阁 · 测试通知', '通知功能正常，静候、灵田成熟、喜帖、首领和队友离线会按设置提醒。', 'test');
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
      '.tianji-notify-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}',
      '.tianji-notify-actions [data-notify-status]{font-size:11px;color:var(--muted,#a89880)}',
      '.tianji-notify-divider{height:1px;margin:16px 0 12px;background:var(--line-dim,#3a352a)}',
      '.tianji-notify-subtitle{margin:0 0 8px;font-size:13px;font-weight:600;color:var(--ink,#eedfbf)}',
      '.tianji-boss-picker{margin:0 0 14px 24px;padding:8px 10px;border:1px solid rgba(214,176,107,.25);border-radius:6px;background:rgba(0,0,0,.12)}',
      '.tianji-boss-picker-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:6px;font-size:11px;color:var(--muted,#a89880)}',
      '.tianji-boss-picker-head b{color:var(--ink,#eedfbf);font-weight:600}',
      '.tianji-boss-picker-head .tianji-boss-bulk{padding:1px 6px;font-size:10px;color:var(--muted,#a89880);background:transparent;border:1px solid var(--line,#3a352a);border-radius:4px;cursor:pointer}',
      '.tianji-boss-picker-head .tianji-boss-bulk:first-of-type{margin-left:auto}',
      '.tianji-boss-picker-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3px 10px;max-height:230px;overflow:auto;padding-right:4px;scrollbar-width:thin}',
      '.tianji-boss-picker-list label{display:flex;align-items:flex-start;gap:6px;font-size:11px;line-height:1.5;cursor:pointer}',
      '.tianji-boss-picker-list input{width:13px;height:13px;margin-top:2px;flex:0 0 auto;accent-color:var(--jade,#5eead4)}',
      '.tianji-boss-picker-list label span{display:flex;min-width:0;flex-direction:column}',
      '.tianji-boss-picker-list label small{color:var(--muted,#a89880);font-size:10px}',
      '.tianji-boss-group-head{grid-column:1/-1;display:flex;align-items:center;gap:6px;margin-top:5px;padding-top:6px;border-top:1px solid rgba(214,176,107,.16);font-size:10.5px;font-weight:600;color:var(--gold,#d6b06b)}',
      '.tianji-boss-group-head:first-child{margin-top:0;padding-top:0;border-top:0}',
      '.tianji-boss-group-head small{font-size:9px;font-weight:400;color:var(--muted,#a89880)}',
      '.tianji-boss-picker-empty{grid-column:1/-1;padding:4px;font-size:10px;color:var(--muted,#a89880)}',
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
    const teammateTimeoutInput = panel.querySelector('[data-teammate-timeout-minutes]');
    if (teammateTimeoutInput) {
      teammateTimeoutInput.value = String(notifySettings.teammateOfflineMinutes);
      teammateTimeoutInput.addEventListener('change', () => {
        const value = Math.max(1, Math.min(1440, Math.floor(Number(teammateTimeoutInput.value) || 10)));
        teammateTimeoutInput.value = String(value);
        notifySettings = { ...notifySettings, teammateOfflineMinutes: value };
        notifySaveSettings();
      });
    }
    const bossMinutesInput = panel.querySelector('[data-boss-minutes]');
    if (bossMinutesInput) {
      bossMinutesInput.value = String(notifySettings.bossMinutes);
      bossMinutesInput.addEventListener('change', () => {
        const value = Math.max(0, Math.min(600, Math.floor(Number(bossMinutesInput.value) || 0)));
        bossMinutesInput.value = String(value);
        notifySettings = { ...notifySettings, bossMinutes: value };
        notifySaveSettings();
      });
    }
    const bossList = panel.querySelector('[data-boss-notify-list]');
    if (bossList) {
      bossList.addEventListener('change', (event) => {
        const target = event.target;
        if (!target || typeof target.matches !== 'function' || !target.matches('input[data-boss-id]')) return;
        const allIds = dynamicBossData.grounds.map((ground) => ground.id);
        const selected = notifyBossSelectionSet(allIds);
        const groundId = target.getAttribute('data-boss-id');
        if (target.checked) selected.add(groundId);
        else selected.delete(groundId);
        notifyBossUpdateSelection(panel, selected);
      });
    }
    panel.querySelectorAll('[data-boss-select]').forEach((button) => {
      button.addEventListener('click', () => {
        notifySettings = {
          ...notifySettings,
          bossIds: button.getAttribute('data-boss-select') === 'all' ? null : [],
        };
        notifySaveSettings();
        notifySyncBossChecks(panel);
      });
    });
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
        '  <label><input type="checkbox" data-notify="teammateOffline"><span><b>队友离线</b><small>队友超过设定时间没有获取到坐标时通过 Windows 通知提醒</small></span></label>',
        '  <label class="tianji-notify-threshold">超过 <input type="number" min="1" max="1440" step="1" data-teammate-timeout-minutes> 分钟未获取到坐标时提醒</label>',
        '  <label><input type="checkbox" data-notify="boss"><span><b>区域首领出现</b><small>勾选的首领即将出现或已经现身时通过 Windows 通知提醒</small></span></label>',
        '  <label class="tianji-notify-threshold">提前 <input type="number" min="0" max="600" step="1" data-boss-minutes> 分钟提醒（0 为出现时）</label>',
        '</div>',
        '<div class="tianji-boss-picker">',
        '  <div class="tianji-boss-picker-head"><b>提醒哪些首领</b><span data-boss-count></span><button type="button" class="tianji-boss-bulk" data-boss-select="all">全选</button><button type="button" class="tianji-boss-bulk" data-boss-select="none">清空</button></div>',
        '  <div class="tianji-boss-picker-list" data-boss-notify-list></div>',
        '</div>',
        '<div class="tianji-notify-actions">',
        '  <button type="button" class="btn" data-notify-test>发送测试通知</button>',
        '  <button type="button" class="btn" data-notify-permission>允许通知</button>',
        '  <span data-notify-status></span>',
        '</div>',
        '<div class="tianji-notify-divider"></div>',
        '<h4 class="tianji-notify-subtitle">装备显示</h4>',
        '<div class="tianji-notify-list">',
        '  <label><input type="checkbox" data-notify="wornTooltip"><span><b>佩戴装备附窗</b><small>悬停仓库里的战斗装备时，在旁边以原生样式显示身上同部位的装备详情</small></span></label>',
        '</div>',
      ].join('');
      content.after(panel);
      notifyBindPanel(panel);
    }
    if (win.classList.contains('tianji-notify-active') && !tab.classList.contains('on')) {
      notifyActivate(win, tab, tabs);
    }
    notifySyncBossChecks(panel);
  }

  function notifyBossSelectionSet(allIds) {
    const ids = notifySettings.bossIds;
    if (!Array.isArray(ids)) return new Set(allIds);
    const allowed = new Set(allIds);
    return new Set(ids.filter((id) => allowed.has(id)));
  }

  function bossRealmName(band) {
    const value = Number(band) || 0;
    if (value >= 1 && value <= 3) return '炼气';
    if (value === 4 || value === 5) return '筑基';
    if (value === 6) return '金丹';
    if (value === 7) return '元婴';
    return '其他';
  }

  function notifySyncBossChecks(panel) {
    const list = panel.querySelector('[data-boss-notify-list]');
    if (!list) return;
    const grounds = dynamicBossData.grounds;
    const signature = grounds.map((ground) => `${ground.id}|${ground.bossName}|${ground.groundName}|${ground.band}`).join(';');
    if (list.dataset.tianjiBossSignature !== signature) {
      list.dataset.tianjiBossSignature = signature;
      list.textContent = '';
      if (!grounds.length) {
        const empty = document.createElement('div');
        empty.className = 'tianji-boss-picker-empty';
        empty.textContent = '正在等待游戏首领数据；刷新游戏页后会读取首领名单。';
        list.appendChild(empty);
      } else {
        const realmOrder = ['炼气', '筑基', '金丹', '元婴', '其他'];
        const grouped = new Map();
        for (const ground of grounds) {
          const realm = bossRealmName(ground.band);
          if (!grouped.has(realm)) grouped.set(realm, []);
          grouped.get(realm).push(ground);
        }
        for (const realm of realmOrder) {
          const group = grouped.get(realm);
          if (!group || !group.length) continue;
          const heading = document.createElement('div');
          heading.className = 'tianji-boss-group-head';
          const title = document.createElement('span');
          title.textContent = `${realm}首领`;
          const count = document.createElement('small');
          count.textContent = `${group.length} 位`;
          heading.append(title, count);
          list.appendChild(heading);
          for (const ground of group) {
            const label = document.createElement('label');
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.setAttribute('data-boss-id', ground.id);
            const text = document.createElement('span');
            const name = document.createElement('b');
            name.textContent = ground.bossName;
            const place = document.createElement('small');
            place.textContent = ground.groundName;
            text.append(name, place);
            label.append(input, text);
            list.appendChild(label);
          }
        }
      }
    }
    list.querySelectorAll('input[data-boss-id]').forEach((input) => {
      input.checked = notifyBossSelected({ id: input.getAttribute('data-boss-id') });
    });
    const count = panel.querySelector('[data-boss-count]');
    if (count) {
      const selected = notifyBossSelectionSet(grounds.map((ground) => ground.id));
      count.textContent = grounds.length ? `已选 ${selected.size} / ${grounds.length}` : '等待游戏数据';
    }
  }

  function notifyBossUpdateSelection(panel, selected) {
    const allIds = dynamicBossData.grounds.map((ground) => ground.id);
    const allowed = new Set(allIds);
    const ids = Array.from(selected).filter((id) => allowed.has(id));
    notifySettings = {
      ...notifySettings,
      bossIds: ids.length === allIds.length && allIds.length > 0 ? null : ids,
    };
    notifySaveSettings();
    notifySyncBossChecks(panel);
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
    notifyCheckTeammateOffline(now);
    notifyCheckBosses(now);
  }

  function notifyBossClockNow(localNow = Date.now()) {
    const welcome = state.welcome;
    const at = Number(state.welcomeAt) || 0;
    let server = welcome ? Number(welcome.serverTime) : NaN;
    if (Number.isFinite(server) && server > 0 && server < 1e12) server *= 1000;
    if (Number.isFinite(server) && server > 0 && at > 0) return server + Math.max(0, localNow - at);
    return localNow;
  }

  function bossScheduleStarts(schedule, offsetMs, now) {
    const utc = Number(schedule && schedule.utcOffsetMs) || 0;
    const offset = Number(offsetMs) || 0;
    const everyMs = Number(schedule && schedule.everyMs) || 0;
    const starts = [];
    if (everyMs > 0) {
      const base = Math.floor((now + utc - offset) / everyMs);
      [base - 1, base, base + 1, base + 2].forEach((index) => starts.push(index * everyMs - utc + offset));
      return starts;
    }
    const hours = schedule && Array.isArray(schedule.hours) ? schedule.hours : [];
    if (!hours.length) return starts;
    const dayMs = 86400000;
    const dayIndex = Math.floor((now + utc) / dayMs);
    for (let day = dayIndex - 1; day <= dayIndex + 1; day += 1) {
      for (const hour of hours) {
        const value = Number(hour);
        if (Number.isFinite(value)) starts.push(day * dayMs - utc + value * 3600000 + offset);
      }
    }
    starts.sort((left, right) => left - right);
    return starts;
  }

  function bossReminderEvent(ground, now) {
    const schedule = ground.schedule || {};
    const windowMs = Number(schedule.windowMs) || 0;
    if (!(windowMs > 0)) return null;
    const starts = bossScheduleStarts(schedule, ground.offsetMs, now);
    let next = null;
    for (const startsAt of starts) {
      if (now >= startsAt && now < startsAt + windowMs) return { active: true, startsAt, endsAt: startsAt + windowMs };
      if (startsAt > now && (next == null || startsAt < next)) next = startsAt;
    }
    if (next == null) return null;
    return { active: false, startsAt: next, endsAt: next + windowMs };
  }

  function notifyBossSelected(ground) {
    const ids = notifySettings.bossIds;
    return !Array.isArray(ids) || ids.includes(ground.id);
  }

  function notifyCheckBosses(localNow = Date.now()) {
    if (!notifySettings.boss) return;
    const grounds = dynamicBossData.grounds;
    if (!Array.isArray(grounds) || !grounds.length) return;
    const now = notifyBossClockNow(localNow);
    const leadMs = Math.max(0, Math.min(600, Number(notifySettings.bossMinutes) || 0)) * 60000;
    for (const ground of grounds) {
      if (!notifyBossSelected(ground)) continue;
      const event = bossReminderEvent(ground, now);
      if (!event) continue;
      if (bossNotified[ground.id] === event.startsAt) continue;
      if (!event.active) {
        if (event.startsAt - now > leadMs) continue;
        const minutes = Math.max(1, Math.ceil((event.startsAt - now) / 60000));
        const clock = new Date(event.startsAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
        const sent = notifySend('天机阁 · 首领即将出现', `${ground.bossName}（${ground.groundName}）将在约 ${minutes} 分钟后出现（${clock}）。`, `boss-${ground.id}-${event.startsAt}`);
        if (sent) {
          bossNotified[ground.id] = event.startsAt;
          saveBossNotified();
        }
      } else {
        const clock = new Date(event.endsAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
        const sent = notifySend('天机阁 · 首领出现', `${ground.bossName}（${ground.groundName}）已经出现，约 ${clock} 离去。`, `boss-${ground.id}-${event.startsAt}`);
        if (sent) {
          bossNotified[ground.id] = event.startsAt;
          saveBossNotified();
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
      const token = (page.localStorage && (page.localStorage.getItem('xiuxian.token') || page.localStorage.getItem('xiuxian.guest.token')))
        || localStorage.getItem('xiuxian.token')
        || localStorage.getItem('xiuxian.guest.token')
        || '';
      if (!token) return;
      const response = await fetch('/api/jade/celebrations', {
        headers: { authorization: `Bearer ${token}` },
        credentials: 'include',
      });
      if (!response.ok) return;
      const data = await response.json();
      const active = Array.isArray(data.active) ? data.active : [];
      const welcome = state.welcome || {};
      const selfRef = welcome.selfId != null
        ? welcome.selfId
        : welcome.account && welcome.account.id != null
          ? welcome.account.id
          : welcome.self && welcome.self.id;
      const selfId = selfRef != null ? String(selfRef) : '';
      const now = Date.now();
      // 与客户端 yT() 的沾喜资格一致：今日次数未满，喜帖未过期、未领完且不是自己发的。
      const dailyLimitReached = Number(data.claimedToday) >= Number(data.dailyLimit);
      const claimable = dailyLimitReached
        ? []
        : active.filter((item) => item
          && !item.claimed
          && item.expiresAt > now
          && item.packetsClaimed < item.packetsTotal
          && String(item.senderId) !== selfId);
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

  // ── Warehouse price sort ─────────────────────────────────────
  const VAULT_QUALITY_RANK = { ordinary: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 };
  const VAULT_ITEM_PRICES = {"crucian_whisk":23,"carp_whisk":52,"trout_whisk":107,"inkscale_whisk":220,"cloud_scale_whisk":480,"dragon_fish_whisk":1050,"grass_fan":23,"cloud_fan":52,"reishi_fan":107,"ginseng_fan":220,"snow_lotus_fan":480,"lingzhi_fan":1050,"copper_seal":23,"iron_seal":52,"darkiron_seal":107,"purple_gold_seal":220,"geng_gold_seal":480,"xuanming_seal":1050,"bronze_crown":27,"iron_crown":53,"darkiron_crown":108,"purple_gold_crown":212,"geng_gold_crown":511,"xuanming_crown":1120,"bronze_greaves":25,"iron_greaves":55,"darkiron_greaves":110,"purple_gold_greaves":225,"geng_gold_greaves":500,"xuanming_greaves":1100,"beast_hide_boots":20,"hard_hide_boots":45,"spirit_hide_boots":90,"ancient_hide_boots":180,"cloud_hide_boots":400,"primal_hide_boots":880,"metal_essence":12,"wood_essence":12,"water_essence":12,"fire_essence":12,"earth_essence":12,"beast_hide":1,"hard_beast_hide":2,"spirit_beast_hide":3,"ancient_beast_hide":5,"cloud_beast_hide":8,"primal_beast_hide":12,"jade_slip_shard":8,"talisman_paper":2,"earth_talisman":7,"wood_talisman":7,"metal_talisman":7,"water_talisman":7,"fire_talisman":7,"heartwood_marrow":300,"magma_crystal":300,"frost_pearl":300,"xuan_technique_page":1,"stele_shard":150,"stele_core":1,"golden_plume":150,"roc_heart":1,"stele_guard":942,"stele_greaves":829,"stele_pendant":632,"plume_crown":707,"plume_boots":572,"wood_spirit_heart":1,"toad_fire_pellet":1,"imp_king_soul":1,"xuan_beast_core":1,"ancient_crown":1532,"heartwood_pendant":1457,"toadscale_guard":1602,"magma_greaves":1489,"frost_soul_boots":1397,"imp_king_cloak":1602,"xuan_beast_sword":1600,"xuan_beast_staff":1500,"xuan_beast_whisk":1450,"xuan_beast_fan":1450,"xuan_beast_seal":1500,"cloud_thunder_horn":450,"thunder_qilin_soul":1,"qilin_horn_crown":2482,"thunder_qilin_pendant":2288,"abyss_scale":450,"jiao_pearl":1,"jiao_scale_guard":2680,"tide_step_boots":2380,"thunder_ward_bead":1964,"realm_shard":20,"realm_pass_beiling":200,"boss_shard":15,"boss_pass_1":60,"boss_pass_2":100,"boss_pass_3":150,"cave_crystal":400,"unid_gear_0":15,"unid_gear_1":35,"unid_gear_2":80,"unid_gear_3":180,"unid_gear_4":400,"unid_gear_5":900,"appraisal_talisman":30,"jade_bag":1,"card_voucher_basic":1,"fortune_incense":1,"star_lock_talisman":1,"nascent_essence":1,"yangying_pill":209,"yangying_pill_degraded":105,"yuanying_advancement_pill":522,"yuanying_advancement_pill_degraded":261,"nascent_soul_pill":1420,"return_talisman":12,"swift_talisman_1":20,"blink_talisman":32,"swift_talisman_2":40,"light_step_dish_1":26,"light_step_dish_2":115,"qi_nurture_custard":22,"qi_nurture_congee":42,"qi_nurture_broth":85,"shanjun_claw":45,"shanjun_core":1,"jade_fang":50,"python_core":1,"crimson_fur":60,"ape_core":1,"fusang_twig":450,"fusang_heart":1,"flame_dragon_scale":450,"flame_dragon_core":1,"kunyue_slab":450,"kunyue_core":1,"chuxuan_core":1,"beiling_core":1,"jiuxiao_core":1,"cangyuan_core":1,"shanjun_guard":218,"shanjun_greaves":196,"jade_python_crown":230,"jade_python_boots":198,"crimson_ape_pendant":278,"chuxuan_sword":350,"chuxuan_staff":300,"chuxuan_whisk":270,"chuxuan_fan":270,"chuxuan_seal":300,"beiling_sword":940,"beiling_staff":840,"beiling_whisk":790,"beiling_fan":790,"beiling_seal":840,"yunlei_greaves":2450,"fusang_guard":2780,"fusang_boots":2320,"jiuxiao_sword":2680,"jiuxiao_staff":2400,"jiuxiao_whisk":2260,"jiuxiao_fan":2260,"jiuxiao_seal":2400,"flame_dragon_crown":2520,"flame_dragon_greaves":2450,"kunyue_pendant":2340,"kunyue_guard":2700,"cangyuan_sword":2700,"cangyuan_staff":2420,"cangyuan_whisk":2280,"cangyuan_fan":2280,"cangyuan_seal":2420,"unid_boss_shanjun":55,"unid_boss_python":55,"unid_boss_ape":110,"unid_boss_stele":240,"unid_boss_roc":240,"unid_boss_heartwood":280,"unid_boss_toad":280,"unid_boss_impking":280,"unid_boss_qilin":520,"unid_boss_fusang":520,"unid_boss_jiao":580,"unid_boss_flame_dragon":580,"unid_boss_kunyue":580,"ice_lord_crystal":650,"ice_lord_heart":1,"inscription_remnant":1,"ice_lord_guard":5800,"ice_lord_greaves":5200,"ice_lord_pendant":5000,"unid_boss_ice_lord":780,"jianmu_king_pith":650,"jianmu_king_heart":1,"xuanjian_core":1,"jianmu_king_crown":5200,"jianmu_king_boots":4400,"xuanjian_sword":5400,"xuanjian_staff":4700,"xuanjian_whisk":4400,"xuanjian_fan":4400,"xuanjian_seal":4700,"unid_boss_jianmu_king":780,"golden_peng_plume":700,"golden_peng_heart":1,"stone_ancestor_marrow":700,"stone_ancestor_heart":1,"xianyue_core":1,"golden_peng_crown":5600,"golden_peng_boots":4750,"stone_ancestor_guard":6260,"stone_ancestor_greaves":5620,"stone_ancestor_pendant":5400,"xianyue_sword":5830,"xianyue_staff":5080,"xianyue_whisk":4750,"xianyue_fan":4750,"xianyue_seal":5080,"unid_boss_golden_peng":840,"unid_boss_stone_ancestor":840,"flame_phoenix_plume":750,"flame_phoenix_heart":1,"taixu_jiao_scale":750,"taixu_jiao_heart":1,"lixu_core":1,"flame_phoenix_crown":6030,"flame_phoenix_boots":5100,"taixu_jiao_guard":6730,"taixu_jiao_greaves":6030,"taixu_jiao_pendant":5800,"lixu_sword":6260,"lixu_staff":5450,"lixu_whisk":5100,"lixu_fan":5100,"lixu_seal":5450,"unid_boss_flame_phoenix":900,"unid_boss_taixu_jiao":900,"ward_talisman":1,"pest_talisman":62,"rain_talisman":62,"frost_talisman":62,"quench_sand":28,"steel_sand":39,"dark_crystal_sand":63,"purple_gold_sand":110,"geng_gold_sand":200,"bronze_salve":18,"iron_salve":31,"darkiron_salve":62,"purple_gold_salve":130,"geng_gold_salve":288,"spirit_beast_bone":3,"purple_gold_ore":20,"ancient_sandalwood":20,"nineleaf_ginseng":20,"inkscale_fish":20,"purple_gold_ingot":64,"geng_gold_ore":45,"thunderstruck_wood":45,"snow_lotus":45,"cloud_scale_fish":45,"geng_gold_ingot":171,"geng_gold_pickaxe":426,"geng_gold_axe":426,"geng_gold_sickle":426,"geng_gold_rod":426,"geng_gold_spell_sword":667,"thunder_wood_staff":400,"geng_gold_guard":753,"cloud_bone_charm":308,"xuanming_ore":95,"jianmu_wood":95,"taixu_lingzhi":95,"xuanming_dragon_fish":95,"xuanming_ingot":365,"xuanming_sand":420,"xuanming_salve":612,"xuanming_pickaxe":910,"xuanming_axe":910,"xuanming_sickle":910,"xuanming_rod":910,"xuanming_spell_sword":1460,"jianmu_staff":880,"xuanming_guard":1650,"primal_bone_charm":680,"primal_beast_bone":12,"purple_gold_pickaxe":163,"purple_gold_axe":163,"purple_gold_sickle":163,"purple_gold_rod":163,"purple_gold_spell_sword":273,"sandalwood_spirit_staff":176,"purple_gold_guard":282,"ancient_bone_charm":137,"red_reishi_health_pill":53,"red_reishi_health_pill_degraded":27,"red_reishi_mana_pill":53,"red_reishi_mana_pill_degraded":27,"foundation_health_pill":33,"foundation_health_pill_degraded":17,"spirit_gathering_pill":31,"spirit_gathering_pill_degraded":16,"golden_core_health_pill":73,"golden_core_health_pill_degraded":37,"golden_core_mana_pill":70,"golden_core_mana_pill_degraded":35,"ginseng_inkscale_soup":55,"cloud_fish_lotus_soup":120,"cloud_beast_bone":8,"ancient_beast_bone":5,"darkiron_spell_sword":142,"bamboo_spirit_staff":92,"darkiron_guard":141,"spirit_bone_charm":72,"hard_beast_bone":2,"iron_spell_sword":69,"birch_spirit_staff":47,"iron_guard":66,"hard_bone_charm":36,"beast_bone":1,"beast_bone_charm":18,"health_pill":10,"health_pill_degraded":5,"mana_pill":10,"mana_pill_degraded":5,"bronze_spell_sword":36,"wood_spirit_staff":19,"bronze_guard":33,"wood_charm":16,"darkiron_ore":9,"bamboo":9,"red_reishi":9,"silver_trout":9,"darkiron_ingot":32,"darkiron_pickaxe":82,"darkiron_axe":82,"darkiron_sickle":82,"darkiron_rod":82,"reishi_trout_soup":35,"copper_ore":2,"tin_ore":3,"iron_ore":5,"cinnabar":12,"grass_silk":6,"cloud_silk":15,"reishi_silk":27,"ginseng_silk":60,"lotus_silk":135,"lingzhi_silk":285,"sword_whetstone":100,"qiankun_pouch_1":116,"qiankun_pouch_2":214,"qiankun_pouch_3":342,"qiankun_pouch_4":688,"qiankun_pouch_5":1462,"qiankun_pouch_6":2994,"stump_stool":24,"potted_pine":28,"cloud_flower_planter":90,"silk_screen":140,"bamboo_lantern":153,"sandalwood_desk":380,"snow_lotus_vat":540,"bronze_lamp":60,"iron_censer":120,"darkiron_cauldron":256,"purple_gold_crane":384,"geng_gold_chimes":864,"bronze_ingot":10,"bronze_pickaxe":25,"pine_log":2,"birch_log":5,"bronze_axe":27,"iron_ingot":15,"sect_token":300,"iron_pickaxe":40,"iron_axe":43,"spirit_grass":2,"cloud_flower":5,"spirit_grass_seed":5,"cloud_flower_seed":10,"red_reishi_spore":15,"nineleaf_ginseng_seed":30,"snow_lotus_seed":75,"spirit_grain_seed":6,"spirit_greens_seed":14,"spirit_mushroom_spore":25,"spirit_grain":2,"spirit_greens":7,"spirit_mushroom":16,"quick_fertilizer":3,"rich_fertilizer":12,"pest_powder":45,"chicken_egg":1,"chicken_meat":1,"goose_egg":2,"goose_meat":2,"silkie_egg":3,"silkie_meat":3,"pheasant_egg":5,"pheasant_meat":5,"snowcock_egg":8,"snowcock_meat":8,"sheep_milk":1,"sheep_meat":1,"cow_milk":2,"cow_meat":2,"camel_milk":3,"camel_meat":3,"deer_milk":5,"deer_meat":5,"yak_milk":8,"yak_meat":8,"manure":1,"crucian":2,"spirit_carp":5,"white_minnow":2,"green_shrimp":2,"mandarin_fish":5,"yellow_catfish":5,"moon_catfish":9,"jade_eel":9,"pool_turtle":20,"wood_loach":20,"thunder_eel":45,"snow_newt":45,"rain_perch":5,"fog_catfish":20,"snow_salmon":45,"moon_koi":130,"ancient_sturgeon":400,"kun_fry":1350,"golden_toad":130,"hidden_jiao":400,"dragon_carp":1350,"creek_barbel":5,"redfin_chub":5,"stone_crab":5,"flood_barb":5,"reed_bream":9,"snakehead":9,"paddy_eel":9,"mudskipper":9,"lenok":20,"taimen":20,"rock_catfish":20,"thaw_icefish":20,"peach_jellyfish":100,"mossback_turtle":180,"frost_dragonfish":400,"bran_bait":1,"shrimp_bait":1,"meat_bait":1,"fish_fry":1,"beast_meat":1,"hard_beast_meat":2,"spirit_beast_meat":3,"ancient_beast_meat":5,"cloud_beast_meat":8,"primal_beast_meat":12,"bronze_sickle":27,"bronze_rod":27,"iron_sickle":43,"iron_rod":43,"grilled_crucian":6,"spirit_carp_soup":21,"bone_crucian_broth":6,"hardbone_carp_soup":18,"spiritbone_trout_stew":30,"ancientbone_inkscale_stew":50,"grass_carp_congee":18,"cloud_trout_congee":32,"reishi_inkscale_congee":52,"cloudbone_cloudscale_stew":95,"lotus_cloudscale_congee":175,"grass_braised_meat":6,"cloud_hard_meat_soup":15,"reishi_spirit_meat_pot":23,"ginseng_ancient_meat_stew":34,"lotus_cloud_meat_soup":70,"taixu_primal_meat_soup":140,"crispy_white_minnow":12,"salt_pepper_shrimp":12,"beggars_chicken":12,"hand_pulled_mutton":12,"squirrel_mandarin_fish":42,"sour_soup_catfish":36,"steamed_rain_perch":36,"greens_beef_broth":36,"roast_goose":30,"braised_moon_catfish":60,"charcoal_jade_eel":70,"camel_mushroom_broth":64,"silkie_mushroom_stew":46,"turtle_and_chicken":104,"fog_catfish_pot":100,"loach_in_mushroom":110,"pheasant_egg_custard":68,"seared_venison":100,"thunderfire_eel":190,"lotus_salmon_congee":350,"snow_newt_broth":240,"lotus_snowcock_stew":350,"yak_hotpot":140,"koi_scale_broth":171,"golden_toad_feast":171,"ancient_pool_sashimi":260,"jiao_dragon_broth":260,"kunpeng_feast":439,"dragon_rise_feast":439,"meridian_pill":300,"marrow_pill":2500,"pill_residue":4,"qi_pill":10,"qi_advancement_pill":20,"qi_advancement_pill_degraded":10,"qi_pill_degraded":5,"essence_pill":27,"zhuji_advancement_pill":60,"zhuji_advancement_pill_degraded":30,"foundation_pill":400,"essence_pill_degraded":13,"ningyuan_pill":93,"ningyuan_pill_degraded":47,"jindan_advancement_pill":232,"jindan_advancement_pill_degraded":116,"golden_core_pill":1200};
  // ── Warehouse gear comparison ─────────────────────────────────
  // 装备基础数据来自 src/data/game-data.json 的 items[].gear（名称、部位、基础属性、效用）。
  // 以下三项由当前客户端的物品库/词条表整理而来；耐久与强化从物品编码解析，游戏更新装备或词条定义后需要同步。
  const GEAR_ITEM_DATA = {
    "crucian_whisk": {"name":"灵鲫拂尘","description":"拿灵鲫的鳍须扎成的尘尾，甩起来还带点河腥味，好在够灵巧。","unit":"柄","salePrice":22,"slot":"weapon","realm":"ningqi","stage":1,"stats":{"attack":7,"mana":15,"accuracy":10},"tier":0,"intervalMs":2700,"element":"water"},
    "carp_whisk": {"name":"灵鲤拂尘","description":"灵鲤鳞片缀满尘尾，一甩一片水光，晃得妖兽睁不开眼。","unit":"柄","salePrice":49,"slot":"weapon","realm":"ningqi","stage":3,"stats":{"attack":12,"mana":22,"accuracy":15},"tier":1,"intervalMs":2700,"element":"water"},
    "trout_whisk": {"name":"银鳟拂尘","description":"银鳟的尾鳍细如丝，拂过之处水汽凝珠，出手比看上去要准。","unit":"柄","salePrice":102,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":18,"mana":37,"accuracy":20},"tier":2,"intervalMs":2500,"element":"water"},
    "inkscale_whisk": {"name":"墨鳞拂尘","description":"墨鳞鱼的黑鳞压成尘尾，静时像一汪深潭，动时却掀得起暗流。","unit":"柄","salePrice":209,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":26,"mana":52,"accuracy":26},"tier":3,"intervalMs":2500,"element":"water"},
    "cloud_scale_whisk": {"name":"云鳞拂尘","description":"云池里钓上的云鳞鱼，银尾扎成拂尘，挥动时像拨开一层云雾。","unit":"柄","salePrice":456,"slot":"weapon","realm":"jindan","stage":3,"stats":{"attack":36,"mana":73,"accuracy":36},"tier":4,"intervalMs":2400,"element":"water"},
    "dragon_fish_whisk": {"name":"龙鱼拂尘","description":"北冥玄渊钓上的玄冥龙鱼，须鳍扎成尘尾，一甩便卷起一阵冰冷的暗潮。","unit":"柄","salePrice":998,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":50,"mana":102,"accuracy":50},"tier":5,"intervalMs":2300,"element":"water"},
    "grass_fan": {"name":"灵草扇","description":"几把灵草编成的扇面，扇一下就冒火星，用久了扇骨都熏黑了。","unit":"把","salePrice":22,"slot":"weapon","realm":"ningqi","stage":1,"stats":{"attack":11,"mana":10},"tier":0,"intervalMs":3000,"element":"fire"},
    "cloud_fan": {"name":"云花扇","description":"云花瓣层层叠成扇面，扇出的火带着花香，烧起来却一点不客气。","unit":"把","salePrice":49,"slot":"weapon","realm":"ningqi","stage":3,"stats":{"attack":16,"mana":15},"tier":1,"intervalMs":2900,"element":"fire"},
    "reishi_fan": {"name":"赤芝扇","description":"赤芝扇面红得像烧着的炭，扇得慢，一扇下去火舌却卷得老高。","unit":"把","salePrice":102,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":25,"mana":30},"tier":2,"intervalMs":2600,"element":"fire"},
    "ginseng_fan": {"name":"九叶扇","description":"九片参叶各炼一道火纹，扇面一展，九道火光一齐亮起。","unit":"把","salePrice":209,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":33,"mana":31},"tier":3,"intervalMs":2600,"element":"fire"},
    "snow_lotus_fan": {"name":"雪莲扇","description":"雪线上采来的雪莲做扇面，看着冰清玉洁，扇出的却是最烈的火。","unit":"把","salePrice":456,"slot":"weapon","realm":"jindan","stage":3,"stats":{"attack":46,"mana":43},"tier":4,"intervalMs":2500,"element":"fire"},
    "lingzhi_fan": {"name":"太虚芝扇","description":"太虚灵芝的菌盖层层压成扇面，扇骨用建木神檀，一扇出去，火里像有云纹在转。","unit":"把","salePrice":998,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":64,"mana":60},"tier":5,"intervalMs":2400,"element":"fire"},
    "copper_seal": {"name":"赤铜印","description":"铁匠铺学徒的练手之作，印面歪了半分，砸在妖兽头上一样疼。","unit":"方","salePrice":22,"slot":"weapon","realm":"ningqi","stage":1,"stats":{"attack":8,"mana":10,"health":20},"tier":0,"intervalMs":2800,"element":"earth"},
    "iron_seal": {"name":"精铁印","description":"方方正正一块精铁，印纽上蹲着一只小兽，压在掌心很踏实。","unit":"方","salePrice":49,"slot":"weapon","realm":"ningqi","stage":3,"stats":{"attack":12,"mana":15,"health":30},"tier":1,"intervalMs":2800,"element":"earth"},
    "darkiron_seal": {"name":"玄铁印","description":"玄铁印沉得像座小山，祭出去时，脚下的土都跟着往下陷。","unit":"方","salePrice":102,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":19,"mana":18,"health":45},"tier":2,"intervalMs":2700,"element":"earth"},
    "purple_gold_seal": {"name":"紫金印","description":"印底刻着若木古祠的旧篆，盖在地上，印子半天都不散。","unit":"方","salePrice":209,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":27,"mana":31,"health":64},"tier":3,"intervalMs":2600,"element":"earth"},
    "geng_gold_seal": {"name":"庚金印","description":"庚金铸印，四角各压一缕雷纹，落地如山崩，持印的人却稳如磐石。","unit":"方","salePrice":456,"slot":"weapon","realm":"jindan","stage":3,"stats":{"attack":38,"mana":43,"health":90},"tier":4,"intervalMs":2500,"element":"earth"},
    "xuanming_seal": {"name":"玄冥印","description":"玄冥星铁铸印，印面寒光内敛，落下时连冻土都震得发响。","unit":"方","salePrice":998,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":53,"mana":60,"health":126},"tier":5,"intervalMs":2400,"element":"earth"},
    "bronze_crown": {"name":"青铜冠","description":"青铜箍里垫着晒干的灵草，戴久了头脑清明，服丹也不那么燥。","unit":"顶","salePrice":26,"slot":"head","realm":"ningqi","stage":1,"stats":{"accuracy":5},"tier":0,"utility":{"pillToxicity":0.1}},
    "iron_crown": {"name":"铁纹冠","description":"冠沿嵌着一片玉简残片，残文时隐时现，盯久了眼神都准了些。","unit":"顶","salePrice":50,"slot":"head","realm":"ningqi","stage":3,"stats":{"accuracy":8},"tier":1,"utility":{"pillToxicity":0.15}},
    "darkiron_crown": {"name":"玄铁冠","description":"冠里衬着赤芝粉，丹毒刚泛上来，就被压了回去。","unit":"顶","salePrice":103,"slot":"head","realm":"ningqi","stage":6,"stats":{"accuracy":12},"tier":2,"utility":{"pillToxicity":0.2}},
    "purple_gold_crown": {"name":"紫金冠","description":"冠上的九叶参纹样像是活的，戴上它，连自己的心跳都听得清。","unit":"顶","salePrice":201,"slot":"head","realm":"zhuji","stage":3,"stats":{"accuracy":16},"tier":3,"utility":{"pillToxicity":0.25}},
    "geng_gold_crown": {"name":"庚金冠","description":"冠顶一朵雪莲含着寒气，丹火再旺，额头上也是凉的。","unit":"顶","salePrice":485,"slot":"head","realm":"jindan","stage":3,"stats":{"accuracy":22},"tier":4,"utility":{"pillToxicity":0.3}},
    "xuanming_crown": {"name":"玄冥冠","description":"玄冥星铁打成的冠，内衬太虚灵芝粉，丹气一上头就被压得服服帖帖。","unit":"顶","salePrice":1064,"slot":"head","realm":"yuanying","stage":1,"stats":{"accuracy":31},"tier":5,"utility":{"pillToxicity":0.35}},
    "bronze_greaves": {"name":"青铜护腿","description":"青铜片钉在兽皮上，走起路来叮当响，妖兽隔着老远就知道你来了。","unit":"副","salePrice":24,"slot":"legs","realm":"ningqi","stage":1,"stats":{"health":35},"tier":0},
    "iron_greaves": {"name":"铁纹护腿","description":"坚兽皮衬底，铁片压纹，挨上一爪也只是留道白印。","unit":"副","salePrice":52,"slot":"legs","realm":"ningqi","stage":3,"stats":{"health":50},"tier":1},
    "darkiron_greaves": {"name":"玄铁护腿","description":"玄铁护腿沉得很，穿着它往那儿一站，比什么都扛打。","unit":"副","salePrice":105,"slot":"legs","realm":"ningqi","stage":6,"stats":{"health":75},"tier":2},
    "purple_gold_greaves": {"name":"紫金护腿","description":"古兽皮鞣足七七四十九天，配上紫金甲片，穿着的人气血都旺几分。","unit":"副","salePrice":214,"slot":"legs","realm":"zhuji","stage":3,"stats":{"health":105},"tier":3},
    "geng_gold_greaves": {"name":"庚金护腿","description":"云兽皮轻如云，庚金片硬如铁，两样合在一处，腿脚稳当，气血也足。","unit":"副","salePrice":475,"slot":"legs","realm":"jindan","stage":3,"stats":{"health":147},"tier":4},
    "xuanming_greaves": {"name":"玄冥护腿","description":"荒兽皮作衬，玄冥星铁作甲，冷硬如冰，穿上它气血翻涌也稳得住。","unit":"副","salePrice":1045,"slot":"legs","realm":"yuanying","stage":1,"stats":{"health":206},"tier":5},
    "beast_hide_boots": {"name":"兽皮靴","description":"粗针大线缝的兽皮靴，鞋底垫着灵松木片，走山路不硌脚。","unit":"双","salePrice":19,"slot":"feet","realm":"ningqi","stage":1,"stats":{"evasion":3},"tier":0,"utility":{"speed":0.03}},
    "hard_hide_boots": {"name":"坚皮靴","description":"坚兽皮靴面上了油，雨天不透水，跑起来也不打滑。","unit":"双","salePrice":43,"slot":"feet","realm":"ningqi","stage":3,"stats":{"evasion":4},"tier":1,"utility":{"speed":0.04}},
    "spirit_hide_boots": {"name":"灵皮靴","description":"灵兽皮靴落地无声，猎户最爱穿它，妖兽扑过来时往旁边一闪就是。","unit":"双","salePrice":86,"slot":"feet","realm":"ningqi","stage":6,"stats":{"evasion":6},"tier":2,"utility":{"speed":0.05}},
    "ancient_hide_boots": {"name":"古皮靴","description":"古兽皮又韧又轻，穿着它在林子里走一整天，脚底还是干的。","unit":"双","salePrice":171,"slot":"feet","realm":"zhuji","stage":3,"stats":{"evasion":8},"tier":3,"utility":{"speed":0.06}},
    "cloud_hide_boots": {"name":"云兽皮靴","description":"云兽皮靴踩在地上像踩着云，旁人只看见一道影子过去。","unit":"双","salePrice":380,"slot":"feet","realm":"jindan","stage":3,"stats":{"evasion":11},"tier":4,"utility":{"speed":0.07}},
    "primal_hide_boots": {"name":"荒兽皮靴","description":"荒兽皮靴底垫着建木神檀片，踏冰不滑，走过之处只留一道淡影。","unit":"双","salePrice":836,"slot":"feet","realm":"yuanying","stage":1,"stats":{"evasion":15},"tier":5,"utility":{"speed":0.08}},
    "stele_guard": {"name":"碑纹甲","description":"从断碑石傀身上剥下的碑石缀成，石缝里还刻着半句没人认得的碑文。","unit":"件","salePrice":895,"slot":"armour","realm":"zhuji","stage":3,"stats":{"defence":31,"health":36},"tier":3,"bossSet":"beiling"},
    "stele_greaves": {"name":"碑纹护腿","description":"护腿上嵌着断碑碎屑，穿上它的人像脚下生了根，石傀都推不动。","unit":"副","salePrice":788,"slot":"legs","realm":"zhuji","stage":3,"stats":{"health":105},"tier":3,"bossSet":"beiling"},
    "stele_pendant": {"name":"碑心佩","description":"断碑石傀的碑心磨成的佩，首领的气浪扑到身前，像撞上一堵看不见的碑。","unit":"枚","salePrice":600,"slot":"accessory","realm":"zhuji","stage":3,"stats":{"health":16},"tier":3,"utility":{"recovery":0.1},"bossSet":"beiling"},
    "plume_crown": {"name":"金翎冠","description":"金翎雕王的翎羽插在冠后，戴着它看首领，总能一眼瞧见破绽。","unit":"顶","salePrice":672,"slot":"head","realm":"zhuji","stage":3,"stats":{"accuracy":16},"tier":3,"utility":{"pillToxicity":0.25},"bossSet":"beiling"},
    "plume_boots": {"name":"金翎履","description":"鞋帮缀着金翎，被定住时翎羽一抖，脚下就松了。","unit":"双","salePrice":543,"slot":"feet","realm":"zhuji","stage":3,"stats":{"evasion":7},"tier":3,"utility":{"speed":0.06},"bossSet":"beiling"},
    "ancient_crown": {"name":"古木冠","description":"古木心髓雕成的冠里藏着回春之气，丹药入口，药力涌得格外快。","unit":"顶","salePrice":1455,"slot":"head","realm":"zhuji","stage":6,"stats":{"accuracy":18},"tier":3,"utility":{"pillToxicity":0.25},"bossSet":"xuanshou"},
    "heartwood_pendant": {"name":"木心佩","description":"古木心的木灵心雕成，伤口会像树皮一样，慢慢长拢。","unit":"枚","salePrice":1384,"slot":"accessory","realm":"zhuji","stage":6,"stats":{"health":18},"tier":3,"utility":{"recovery":0.1},"bossSet":"xuanshou"},
    "toadscale_guard": {"name":"蟾鳞甲","description":"炎髓蟾的鳞片烧不化、烫不透，穿着它踩过熔浆，脚底只是有点热。","unit":"件","salePrice":1522,"slot":"armour","realm":"zhuji","stage":6,"stats":{"defence":39,"health":29},"tier":3,"bossSet":"xuanshou"},
    "magma_greaves": {"name":"炎髓护腿","description":"炎髓晶在护腿里一直温着，冰封裹不住，蟾腹里也待不久。","unit":"副","salePrice":1415,"slot":"legs","realm":"zhuji","stage":6,"stats":{"health":116},"tier":3,"bossSet":"xuanshou"},
    "frost_soul_boots": {"name":"寒魄履","description":"寒魄珠嵌在鞋底，冷惯了的脚，再冷也冻不住。","unit":"双","salePrice":1327,"slot":"feet","realm":"zhuji","stage":6,"stats":{"evasion":9},"tier":3,"utility":{"speed":0.06},"bossSet":"xuanshou"},
    "imp_king_cloak": {"name":"魈王裘","description":"雪魈王的白裘，小妖闻到王的气味，扑上来时都先怯了三分。","unit":"件","salePrice":1522,"slot":"armour","realm":"zhuji","stage":6,"stats":{"defence":39,"health":29},"tier":3,"bossSet":"xuanshou"},
    "xuan_beast_sword": {"name":"玄兽剑","description":"剑格里嵌着一枚玄兽灵核，剑身时冷时热，像是那头兽还没死透。","unit":"把","salePrice":1520,"slot":"weapon","realm":"zhuji","stage":6,"stats":{"attack":29,"mana":28,"accuracy":57},"tier":3,"intervalMs":2200,"element":"metal","bossSet":"xuanshou"},
    "xuan_beast_staff": {"name":"玄兽杖","description":"杖头缠着玄兽的筋，灵核在里头微微跳动，握紧时有股野性往上冲。","unit":"把","salePrice":1425,"slot":"weapon","realm":"zhuji","stage":6,"stats":{"attack":29,"mana":68},"tier":3,"intervalMs":2800,"element":"wood","bossSet":"xuanshou"},
    "xuan_beast_whisk": {"name":"玄兽拂尘","description":"尘尾里混着玄兽的鬃毛，拂过时带起一阵兽吼似的风声。","unit":"柄","salePrice":1378,"slot":"weapon","realm":"zhuji","stage":6,"stats":{"attack":29,"mana":57,"accuracy":29},"tier":3,"intervalMs":2500,"element":"water","bossSet":"xuanshou"},
    "xuan_beast_fan": {"name":"玄兽扇","description":"扇骨是玄兽的肋骨磨成的，扇面一展，灵核的火光从骨缝里透出来。","unit":"把","salePrice":1378,"slot":"weapon","realm":"zhuji","stage":6,"stats":{"attack":36,"mana":34},"tier":3,"intervalMs":2600,"element":"fire","bossSet":"xuanshou"},
    "xuan_beast_seal": {"name":"玄兽印","description":"印纽雕成玄兽伏地的模样，灵核压在印底，祭出时连大地都低吼一声。","unit":"方","salePrice":1425,"slot":"weapon","realm":"zhuji","stage":6,"stats":{"attack":30,"mana":34,"health":70},"tier":3,"intervalMs":2600,"element":"earth","bossSet":"xuanshou"},
    "qilin_horn_crown": {"name":"麟角冠","description":"云雷麟的断角磨成冠饰，角尖上偶尔还跳出一点电光。","unit":"顶","salePrice":2358,"slot":"head","realm":"jindan","stage":4,"stats":{"accuracy":24},"tier":4,"utility":{"pillToxicity":0.3},"bossSet":"yunlei"},
    "thunder_qilin_pendant": {"name":"雷麟佩","description":"雷麟精魄封在佩里，首领的风雷扑面而来时，它总比你先醒一步。","unit":"枚","salePrice":2174,"slot":"accessory","realm":"jindan","stage":4,"stats":{"health":24},"tier":4,"utility":{"recovery":0.12},"bossSet":"yunlei"},
    "jiao_scale_guard": {"name":"蛟鳞甲","description":"渊蛟鳞一片压一片缀成的甲，潮水扑来时人像钉在原地。","unit":"件","salePrice":2546,"slot":"armour","realm":"jindan","stage":7,"stats":{"defence":54,"health":40},"tier":4,"bossSet":"cangyuan"},
    "tide_step_boots": {"name":"踏浪履","description":"蛟珠磨粉调进鞋底的漆里，踩过寒水也不觉得冷。","unit":"双","salePrice":2261,"slot":"feet","realm":"jindan","stage":7,"stats":{"evasion":12},"tier":4,"utility":{"speed":0.07},"bossSet":"cangyuan"},
    "thunder_ward_bead": {"name":"避雷珠","description":"云雷角炼成的珠子，里面滚着一团驯服的雷，渡劫时天雷落下，它先替你接住一些。","unit":"枚","salePrice":1866,"slot":"accessory","realm":"jindan","stage":5,"stats":{"health":30},"tier":4,"utility":{"recovery":0.1,"tribulationGuard":0.2}},
    "shanjun_guard": {"name":"山君护甲","description":"以山君铁爪压纹缀成的重甲，山林野兽扑咬上来只觉铁骨难伤。","unit":"件","salePrice":207,"slot":"armour","realm":"ningqi","stage":4,"stats":{"defence":19,"health":14},"tier":1,"bossSet":"chuxuan"},
    "shanjun_greaves": {"name":"山君护腿","description":"虎筋衬底、铁爪护膝，山风再猛也吹不动下盘。","unit":"副","salePrice":186,"slot":"legs","realm":"ningqi","stage":4,"stats":{"health":56},"tier":1,"bossSet":"chuxuan"},
    "jade_python_crown": {"name":"碧鳞冠","description":"碧鳞毒牙镶在冠额，寒芒一闪便能看清妖兽护体薄处。","unit":"顶","salePrice":219,"slot":"head","realm":"ningqi","stage":5,"stats":{"accuracy":10},"tier":1,"utility":{"pillToxicity":0.16},"bossSet":"chuxuan"},
    "jade_python_boots": {"name":"毒蟒履","description":"蟒鳞柔韧滑溜，踏入泥沼或缠藤也能顺势脱身。","unit":"双","salePrice":188,"slot":"feet","realm":"ningqi","stage":5,"stats":{"evasion":5},"tier":1,"utility":{"speed":0.045},"bossSet":"chuxuan"},
    "crimson_ape_pendant": {"name":"赤岩坠","description":"赤岩妖核磨成炽红玉坠，佩在胸前，首领气浪拍来也减了几分燥烈。","unit":"枚","salePrice":264,"slot":"accessory","realm":"ningqi","stage":6,"stats":{"health":14},"tier":2,"utility":{"recovery":0.09},"bossSet":"chuxuan"},
    "chuxuan_sword": {"name":"初玄剑","description":"嵌着初玄灵核的玄铁剑，剑锋专斩失衡妖兽的要害。","unit":"把","salePrice":333,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":19,"mana":20,"accuracy":43},"tier":2,"intervalMs":2300,"element":"metal","bossSet":"chuxuan"},
    "chuxuan_staff": {"name":"初玄杖","description":"青竹杖身镶嵌初玄灵核，灵气随兽魂脉动而涨。","unit":"把","salePrice":285,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":20,"mana":49},"tier":2,"intervalMs":2900,"element":"wood","bossSet":"chuxuan"},
    "chuxuan_whisk": {"name":"初玄拂尘","description":"银鳟尾丝绞入初玄灵核，一挥之间暗流破绽毕现。","unit":"柄","salePrice":257,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":20,"mana":40,"accuracy":22},"tier":2,"intervalMs":2500,"element":"water","bossSet":"chuxuan"},
    "chuxuan_fan": {"name":"初玄扇","description":"赤芝扇骨压着初玄灵核，妖兽失势时扇风便化烈焰。","unit":"把","salePrice":257,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":27,"mana":32},"tier":2,"intervalMs":2600,"element":"fire","bossSet":"chuxuan"},
    "chuxuan_seal": {"name":"初玄印","description":"玄铁厚印封着初玄灵核，砸在失衡首领身上格外沉重。","unit":"方","salePrice":285,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":21,"mana":20,"health":49},"tier":2,"intervalMs":2700,"element":"earth","bossSet":"chuxuan"},
    "beiling_sword": {"name":"碑翎剑","description":"碑纹铭刃、金翎饰格，斩向护盾与减伤护体时锋芒不减反增。","unit":"把","salePrice":893,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":27,"mana":26,"accuracy":54},"tier":3,"intervalMs":2200,"element":"metal","bossSet":"beiling"},
    "beiling_staff": {"name":"碑翎杖","description":"古檀杖首悬着碑翎灵核，灵纹能轻易蚀穿首领石盾。","unit":"把","salePrice":798,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":27,"mana":64},"tier":3,"intervalMs":2800,"element":"wood","bossSet":"beiling"},
    "beiling_whisk": {"name":"碑翎拂尘","description":"墨鳞尘丝缠着碑翎灵核，水纹顺着护体缝隙直钻进去。","unit":"柄","salePrice":751,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":27,"mana":54,"accuracy":27},"tier":3,"intervalMs":2500,"element":"water","bossSet":"beiling"},
    "beiling_fan": {"name":"碑翎扇","description":"九叶扇面绘着破阵碑文，扇出的真火专克护盾。","unit":"把","salePrice":751,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":34,"mana":32},"tier":3,"intervalMs":2600,"element":"fire","bossSet":"beiling"},
    "beiling_seal": {"name":"碑翎印","description":"紫金碑印镇着碑翎灵核，一印砸落连坚固护体也要震裂。","unit":"方","salePrice":798,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":28,"mana":32,"health":66},"tier":3,"intervalMs":2600,"element":"earth","bossSet":"beiling"},
    "yunlei_greaves": {"name":"云雷护腿","description":"云雷角片缀成雷纹护胫，面对连锁电弧与溅射雷光尤为从容。","unit":"副","salePrice":2328,"slot":"legs","realm":"jindan","stage":4,"stats":{"health":162},"tier":4,"bossSet":"yunlei"},
    "fusang_guard": {"name":"扶桑灵甲","description":"扶桑灵枝编络成甲，木气绵绵不绝，能化解灼烧与剧毒持续伤势。","unit":"件","salePrice":2641,"slot":"armour","realm":"jindan","stage":4,"stats":{"defence":53,"health":40},"tier":4,"bossSet":"yunlei"},
    "fusang_boots": {"name":"青羽灵履","description":"轻若扶桑青叶的灵履，闪开首领范围预警的刹那周身灵气骤然一振。","unit":"双","salePrice":2204,"slot":"feet","realm":"jindan","stage":4,"stats":{"evasion":12},"tier":4,"utility":{"speed":0.07},"bossSet":"yunlei"},
    "jiuxiao_sword": {"name":"九霄剑","description":"庚金剑身纳九霄雷木之气，破势或打断首领读条时剑意骤回。","unit":"把","salePrice":2546,"slot":"weapon","realm":"jindan","stage":4,"stats":{"attack":39,"mana":38,"accuracy":78},"tier":4,"intervalMs":2200,"element":"metal","bossSet":"yunlei"},
    "jiuxiao_staff": {"name":"九霄杖","description":"雷击木与九霄灵核共鸣，破势之际灵机自转，法诀再发更快。","unit":"把","salePrice":2280,"slot":"weapon","realm":"jindan","stage":4,"stats":{"attack":39,"mana":93},"tier":4,"intervalMs":2800,"element":"wood","bossSet":"yunlei"},
    "jiuxiao_whisk": {"name":"九霄拂尘","description":"云鳞银尾裹着九霄灵核，打断强敌蓄势后回气如风。","unit":"柄","salePrice":2147,"slot":"weapon","realm":"jindan","stage":4,"stats":{"attack":39,"mana":79,"accuracy":39},"tier":4,"intervalMs":2400,"element":"water","bossSet":"yunlei"},
    "jiuxiao_fan": {"name":"九霄扇","description":"雪莲扇面隐有云雷扶桑双纹，破势后炽风顺势再起。","unit":"把","salePrice":2147,"slot":"weapon","realm":"jindan","stage":4,"stats":{"attack":50,"mana":46},"tier":4,"intervalMs":2500,"element":"fire","bossSet":"yunlei"},
    "jiuxiao_seal": {"name":"九霄印","description":"庚金九霄印压阵如雷，击破首领蓄势后灵纹立刻重聚。","unit":"方","salePrice":2280,"slot":"weapon","realm":"jindan","stage":4,"stats":{"attack":41,"mana":46,"health":97},"tier":4,"intervalMs":2500,"element":"earth","bossSet":"yunlei"},
    "flame_dragon_crown": {"name":"炎龙冠","description":"赤霄龙鳞铸冠，引五行相克法诀轰击强敌时炽芒暴涨。","unit":"顶","salePrice":2394,"slot":"head","realm":"jindan","stage":7,"stats":{"accuracy":25},"tier":4,"utility":{"pillToxicity":0.3},"bossSet":"cangyuan"},
    "flame_dragon_greaves": {"name":"焚天护腿","description":"赤霄龙鳞叠成护腿，踏过熔岩焦土与毒泽仍如履平地。","unit":"副","salePrice":2328,"slot":"legs","realm":"jindan","stage":7,"stats":{"health":165},"tier":4,"bossSet":"cangyuan"},
    "kunyue_pendant": {"name":"坤岳镇心佩","description":"坤岳岩核雕成镇心古佩，硬撼首领重击时稳如山岳不动。","unit":"枚","salePrice":2223,"slot":"accessory","realm":"jindan","stage":7,"stats":{"health":26},"tier":4,"utility":{"recovery":0.12},"bossSet":"cangyuan"},
    "kunyue_guard": {"name":"岩魁玄甲","description":"坤岳灵岩锻进庚金玄甲，周身护盾灵光更加厚重难破。","unit":"件","salePrice":2565,"slot":"armour","realm":"jindan","stage":7,"stats":{"defence":54,"health":42},"tier":4,"bossSet":"cangyuan"},
    "cangyuan_sword": {"name":"沧渊剑","description":"沧渊灵核淬入庚金剑脊，剑气对首领与精英自带破甲锋芒。","unit":"把","salePrice":2565,"slot":"weapon","realm":"jindan","stage":7,"stats":{"attack":40,"mana":39,"accuracy":81},"tier":4,"intervalMs":2200,"element":"metal","bossSet":"cangyuan"},
    "cangyuan_staff": {"name":"沧渊杖","description":"雷击古杖镶嵌沧渊灵核，法诀透甲直击大妖本源。","unit":"把","salePrice":2299,"slot":"weapon","realm":"jindan","stage":7,"stats":{"attack":40,"mana":96},"tier":4,"intervalMs":2800,"element":"wood","bossSet":"cangyuan"},
    "cangyuan_whisk": {"name":"沧渊拂尘","description":"云鳞银丝引动沧渊灵核，水寒气劲可穿透首领厚甲。","unit":"柄","salePrice":2166,"slot":"weapon","realm":"jindan","stage":7,"stats":{"attack":40,"mana":82,"accuracy":40},"tier":4,"intervalMs":2400,"element":"water","bossSet":"cangyuan"},
    "cangyuan_fan": {"name":"沧渊扇","description":"雪莲炽骨嵌沧渊灵核，烈焰穿甲专克金丹大妖。","unit":"把","salePrice":2166,"slot":"weapon","realm":"jindan","stage":7,"stats":{"attack":52,"mana":48},"tier":4,"intervalMs":2500,"element":"fire","bossSet":"cangyuan"},
    "cangyuan_seal": {"name":"沧渊印","description":"庚金镇海印合沧渊灵核，镇压大妖时势如破竹。","unit":"方","salePrice":2299,"slot":"weapon","realm":"jindan","stage":7,"stats":{"attack":43,"mana":48,"health":101},"tier":4,"intervalMs":2500,"element":"earth","bossSet":"cangyuan"},
    "ice_lord_guard": {"name":"冰尊玄甲","description":"冰尊玄晶锻进玄冥星铁甲，寒气侵不进甲内，冻不住穿它的人。","unit":"件","salePrice":5510,"slot":"armour","realm":"yuanying","stage":1,"stats":{"defence":76,"health":56},"tier":5,"bossSet":"xuanjian"},
    "ice_lord_greaves": {"name":"玄冰护腿","description":"玄冰片叠成的护腿，冻住时一震便碎，脱身比旁人快。","unit":"副","salePrice":4940,"slot":"legs","realm":"yuanying","stage":1,"stats":{"health":227},"tier":5,"bossSet":"xuanjian"},
    "ice_lord_pendant": {"name":"冰魄心佩","description":"冰尊之心磨下的一片冰魄雕成玉佩，挨了预警擦伤也不慌。","unit":"枚","salePrice":4750,"slot":"accessory","realm":"yuanying","stage":1,"stats":{"health":34},"tier":5,"utility":{"recovery":0.15},"bossSet":"xuanjian"},
    "jianmu_king_crown": {"name":"建木神冠","description":"神王木髓盘成的冠，根须定身也定不久，一挣便脱。","unit":"顶","salePrice":4940,"slot":"head","realm":"yuanying","stage":1,"stats":{"accuracy":35},"tier":5,"utility":{"pillToxicity":0.35},"bossSet":"xuanjian"},
    "jianmu_king_boots": {"name":"神王踏根履","description":"鞋底嵌着神王木髓，根网连锁跳到身上时，力道先被木髓吃去一截。","unit":"双","salePrice":4180,"slot":"feet","realm":"yuanying","stage":1,"stats":{"evasion":17},"tier":5,"utility":{"speed":0.08},"bossSet":"xuanjian"},
    "xuanjian_sword": {"name":"冥木剑","description":"冥木灵核嵌进玄冥星铁剑脊，剑气透得进首领的厚甲。","unit":"把","salePrice":5130,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":53,"mana":51,"accuracy":106},"tier":5,"intervalMs":2100,"element":"metal","bossSet":"xuanjian"},
    "xuanjian_staff": {"name":"冥木杖","description":"建木神檀心材裹着冥木灵核，杖头新芽吐出的灵力直透妖身。","unit":"把","salePrice":4465,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":53,"mana":126},"tier":5,"intervalMs":2700,"element":"wood","bossSet":"xuanjian"},
    "xuanjian_whisk": {"name":"冥木拂尘","description":"龙鱼须作尘尾，冥木灵核压在柄端，一拂寒气透甲。","unit":"柄","salePrice":4180,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":53,"mana":107,"accuracy":53},"tier":5,"intervalMs":2300,"element":"water","bossSet":"xuanjian"},
    "xuanjian_fan": {"name":"冥木扇","description":"太虚灵芝扇面衬着冥木灵核，扇出的火直烧进大妖本源。","unit":"把","salePrice":4180,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":67,"mana":63},"tier":5,"intervalMs":2400,"element":"fire","bossSet":"xuanjian"},
    "xuanjian_seal": {"name":"冥木印","description":"玄冥星铁铸印，冥木灵核作钮，镇压大妖时连护体都压得碎。","unit":"方","salePrice":4465,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":56,"mana":63,"health":132},"tier":5,"intervalMs":2400,"element":"earth","bossSet":"xuanjian"},
    "golden_peng_crown": {"name":"金鹏翎冠","description":"金鹏翎羽束成的冠，罡风扑面也站得住脚。","unit":"顶","salePrice":5320,"slot":"head","realm":"yuanying","stage":6,"stats":{"accuracy":36},"tier":5,"utility":{"pillToxicity":0.35},"bossSet":"xianyue"},
    "golden_peng_boots": {"name":"金翅踏云履","description":"鞋帮缀着金鹏翎羽，闪开首领预警的一刹，脚下生风、手上也快。","unit":"双","salePrice":4513,"slot":"feet","realm":"yuanying","stage":6,"stats":{"evasion":18},"tier":5,"utility":{"speed":0.08},"bossSet":"xianyue"},
    "stone_ancestor_guard": {"name":"石祖镇岳甲","description":"石祖岳髓锻进玄冥星铁甲，护体真气裹在甲上更厚。","unit":"件","salePrice":5947,"slot":"armour","realm":"yuanying","stage":6,"stats":{"defence":79,"health":58},"tier":5,"bossSet":"xianyue"},
    "stone_ancestor_greaves": {"name":"岳纹护腿","description":"岳髓刻成山纹护胫，首领的重击落下来像砸在山上。","unit":"副","salePrice":5339,"slot":"legs","realm":"yuanying","stage":6,"stats":{"health":236},"tier":5,"bossSet":"xianyue"},
    "stone_ancestor_pendant": {"name":"石祖心佩","description":"石祖之心磨下的一角雕成心佩，破首领之势时多一分力。","unit":"枚","salePrice":5130,"slot":"accessory","realm":"yuanying","stage":6,"stats":{"health":35},"tier":5,"utility":{"recovery":0.15},"bossSet":"xianyue"},
    "xianyue_sword": {"name":"仙岳剑","description":"仙岳灵核嵌进玄冥星铁剑脊，首领的罡甲与镇碑都挡不住剑气。","unit":"把","salePrice":5539,"slot":"weapon","realm":"yuanying","stage":6,"stats":{"attack":55,"mana":53,"accuracy":110},"tier":5,"intervalMs":2100,"element":"metal","bossSet":"xianyue"},
    "xianyue_staff": {"name":"仙岳杖","description":"建木神檀心材裹着仙岳灵核，杖头一点，首领身上的护甲先裂。","unit":"把","salePrice":4826,"slot":"weapon","realm":"yuanying","stage":6,"stats":{"attack":55,"mana":131},"tier":5,"intervalMs":2700,"element":"wood","bossSet":"xianyue"},
    "xianyue_whisk": {"name":"仙岳拂尘","description":"龙鱼须作尘尾，仙岳灵核压在柄端，一拂便透过首领的减伤。","unit":"柄","salePrice":4513,"slot":"weapon","realm":"yuanying","stage":6,"stats":{"attack":55,"mana":111,"accuracy":55},"tier":5,"intervalMs":2300,"element":"water","bossSet":"xianyue"},
    "xianyue_fan": {"name":"仙岳扇","description":"太虚灵芝扇面衬着仙岳灵核，扇出的火专烧首领的罡甲。","unit":"把","salePrice":4513,"slot":"weapon","realm":"yuanying","stage":6,"stats":{"attack":70,"mana":66},"tier":5,"intervalMs":2400,"element":"fire","bossSet":"xianyue"},
    "xianyue_seal": {"name":"仙岳印","description":"玄冥星铁铸印，仙岳灵核作钮，压下去连镇碑也震得松动。","unit":"方","salePrice":4826,"slot":"weapon","realm":"yuanying","stage":6,"stats":{"attack":58,"mana":66,"health":137},"tier":5,"intervalMs":2400,"element":"earth","bossSet":"xianyue"},
    "flame_phoenix_crown": {"name":"炎凰翎冠","description":"炎凰真羽束成的冠，以相克之行出手时离火更旺。","unit":"顶","salePrice":5729,"slot":"head","realm":"yuanying","stage":11,"stats":{"accuracy":38},"tier":5,"utility":{"pillToxicity":0.35},"bossSet":"lixu"},
    "flame_phoenix_boots": {"name":"凰羽步云履","description":"鞋底衬着炎凰真羽，首领的范围招式扫过来，先被羽火挡去一成。","unit":"双","salePrice":4845,"slot":"feet","realm":"yuanying","stage":11,"stats":{"evasion":18},"tier":5,"utility":{"speed":0.08},"bossSet":"lixu"},
    "taixu_jiao_guard": {"name":"太虚蛟鳞甲","description":"太虚蛟鳞一片压一片缀成的甲，蛟尾甩来也掀不动穿它的人。","unit":"件","salePrice":6394,"slot":"armour","realm":"yuanying","stage":11,"stats":{"defence":82,"health":60},"tier":5,"bossSet":"lixu"},
    "taixu_jiao_greaves": {"name":"太虚护腿","description":"蛟鳞叠成的护腿，鳞下雷光引着丹力，首领战里服丹回得更多。","unit":"副","salePrice":5729,"slot":"legs","realm":"yuanying","stage":11,"stats":{"health":245},"tier":5,"bossSet":"lixu"},
    "taixu_jiao_pendant": {"name":"蛟珠心佩","description":"古蛟之心旁结的一颗蛟珠，挨了预警擦伤也不慌。","unit":"枚","salePrice":5510,"slot":"accessory","realm":"yuanying","stage":11,"stats":{"health":37},"tier":5,"utility":{"recovery":0.15},"bossSet":"lixu"},
    "lixu_sword": {"name":"离虚剑","description":"离虚灵核嵌进玄冥星铁剑脊，剑气透得进首领的厚甲。","unit":"把","salePrice":5947,"slot":"weapon","realm":"yuanying","stage":11,"stats":{"attack":57,"mana":55,"accuracy":114},"tier":5,"intervalMs":2100,"element":"metal","bossSet":"lixu"},
    "lixu_staff": {"name":"离虚杖","description":"建木神檀心材裹着离虚灵核，杖头离火直透妖身。","unit":"把","salePrice":5178,"slot":"weapon","realm":"yuanying","stage":11,"stats":{"attack":57,"mana":136},"tier":5,"intervalMs":2700,"element":"wood","bossSet":"lixu"},
    "lixu_whisk": {"name":"离虚拂尘","description":"龙鱼须作尘尾，离虚灵核压在柄端，一拂雷潮透甲。","unit":"柄","salePrice":4845,"slot":"weapon","realm":"yuanying","stage":11,"stats":{"attack":57,"mana":116,"accuracy":57},"tier":5,"intervalMs":2300,"element":"water","bossSet":"lixu"},
    "lixu_fan": {"name":"离虚扇","description":"太虚灵芝扇面衬着离虚灵核，扇出的离火直烧进大妖本源。","unit":"把","salePrice":4845,"slot":"weapon","realm":"yuanying","stage":11,"stats":{"attack":72,"mana":68},"tier":5,"intervalMs":2400,"element":"fire","bossSet":"lixu"},
    "lixu_seal": {"name":"离虚印","description":"玄冥星铁铸印，离虚灵核作钮，镇压大妖时连护体都压得碎。","unit":"方","salePrice":5178,"slot":"weapon","realm":"yuanying","stage":11,"stats":{"attack":60,"mana":68,"health":143},"tier":5,"intervalMs":2400,"element":"earth","bossSet":"lixu"},
    "geng_gold_spell_sword": {"name":"庚金法剑","description":"雷鸣崖的庚金淬了九遍才成形，剑脊上还留着一道天雷的焦痕。","unit":"把","salePrice":634,"slot":"weapon","realm":"jindan","stage":3,"stats":{"attack":36,"mana":35,"accuracy":72},"tier":4,"intervalMs":2200,"element":"metal"},
    "thunder_wood_staff": {"name":"雷木灵杖","description":"云松坡上被天雷劈开的古松心，杖里封着那一瞬的雷意，灵力满得往外溢。","unit":"把","salePrice":380,"slot":"weapon","realm":"jindan","stage":3,"stats":{"attack":36,"mana":86},"tier":4,"intervalMs":2800,"element":"wood"},
    "geng_gold_guard": {"name":"庚金护甲","description":"庚金锻成的甲，天雷劈上去也只留一道白痕，穿上它说话都有底气。","unit":"件","salePrice":715,"slot":"armour","realm":"jindan","stage":3,"stats":{"defence":49,"health":36},"tier":4},
    "cloud_bone_charm": {"name":"云兽骨符","description":"云兽骨轻得能浮在水上，挂在腰间，打完一场，气息像云一样很快散匀。","unit":"枚","salePrice":293,"slot":"accessory","realm":"jindan","stage":3,"stats":{"health":22},"tier":4,"utility":{"recovery":0.12}},
    "xuanming_spell_sword": {"name":"玄冥法剑","description":"玄冥星铁在北冥冰水里淬了七七四十九遍，剑身冷得结霜，出鞘时寒气先到。","unit":"把","salePrice":1387,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":50,"mana":49,"accuracy":101},"tier":5,"intervalMs":2100,"element":"metal"},
    "jianmu_staff": {"name":"建木灵杖","description":"建木神檀的心材削成的杖，杖头还抽着一截新芽，灵力顺着木纹源源不断地涌出来。","unit":"把","salePrice":836,"slot":"weapon","realm":"yuanying","stage":1,"stats":{"attack":50,"mana":120},"tier":5,"intervalMs":2700,"element":"wood"},
    "xuanming_guard": {"name":"玄冥护甲","description":"玄冥星铁锻成的甲，冷得像一块北冥的冰，刀剑砍上去只溅起一层白霜。","unit":"件","salePrice":1568,"slot":"armour","realm":"yuanying","stage":1,"stats":{"defence":69,"health":50},"tier":5},
    "primal_bone_charm": {"name":"荒兽骨符","description":"荒兽骨磨成的符，带着一股古老的蛮荒气，挂在腰间，打完一场气息很快就平了。","unit":"枚","salePrice":646,"slot":"accessory","realm":"yuanying","stage":1,"stats":{"health":31},"tier":5,"utility":{"recovery":0.14}},
    "purple_gold_spell_sword": {"name":"紫金法剑","description":"古檀木剑柄握久了生香，紫金剑锋一点，十步外的落叶应声而裂。","unit":"把","salePrice":259,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":26,"mana":25,"accuracy":52},"tier":3,"intervalMs":2200,"element":"metal"},
    "sandalwood_spirit_staff": {"name":"檀木灵杖","description":"若木古林的千年檀木所制，杖身温润，握久了连心境都静了几分。","unit":"把","salePrice":167,"slot":"weapon","realm":"zhuji","stage":3,"stats":{"attack":26,"mana":62},"tier":3,"intervalMs":2800,"element":"wood"},
    "purple_gold_guard": {"name":"紫金护甲","description":"紫金甲片薄如蝉翼，层层相扣，挡得住刀剑，也不碍出手。","unit":"件","salePrice":268,"slot":"armour","realm":"zhuji","stage":3,"stats":{"defence":35,"health":26},"tier":3},
    "ancient_bone_charm": {"name":"古兽骨符","description":"古兽骨拼成的骨符，纹路首尾相连，灵气在里头自己打转，从不外泄。","unit":"枚","salePrice":130,"slot":"accessory","realm":"zhuji","stage":3,"stats":{"health":16},"tier":3,"utility":{"recovery":0.1}},
    "darkiron_spell_sword": {"name":"玄铁法剑","description":"剑身比看上去重一倍，出手却快，剑气先到，剑才跟上。","unit":"把","salePrice":135,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":17,"mana":18,"accuracy":40},"tier":2,"intervalMs":2300,"element":"metal"},
    "bamboo_spirit_staff": {"name":"青竹灵杖","description":"几节青竹并成一杖，节节中空，灵力在里头来回流转，像是会呼吸。","unit":"把","salePrice":87,"slot":"weapon","realm":"ningqi","stage":6,"stats":{"attack":18,"mana":45},"tier":2,"intervalMs":2900,"element":"wood"},
    "darkiron_guard": {"name":"玄铁护甲","description":"玄铁甲冷硬如冰，穿着它站定，扑上来的妖兽反倒先撞晕了头。","unit":"件","salePrice":134,"slot":"armour","realm":"ningqi","stage":6,"stats":{"defence":25,"health":18},"tier":2},
    "spirit_bone_charm": {"name":"灵骨坠","description":"灵兽脊骨磨成的坠子，贴着心口挂，喘口气的工夫就缓过来了。","unit":"枚","salePrice":68,"slot":"accessory","realm":"ningqi","stage":6,"stats":{"health":12},"tier":2,"utility":{"recovery":0.08}},
    "iron_spell_sword": {"name":"铁纹法剑","description":"剑脊上的铁纹是火晶淬出来的，出鞘时像一道细细的火线。","unit":"把","salePrice":66,"slot":"weapon","realm":"ningqi","stage":3,"stats":{"attack":12,"mana":15,"accuracy":30},"tier":1,"intervalMs":2400,"element":"metal"},
    "birch_spirit_staff": {"name":"桦木灵杖","description":"灵桦木的白皮没剥，杖头嵌一粒金精，夜里会发出细细的嗡鸣。","unit":"把","salePrice":45,"slot":"weapon","realm":"ningqi","stage":3,"stats":{"attack":12,"mana":30},"tier":1,"intervalMs":3000,"element":"wood"},
    "iron_guard": {"name":"铁纹护甲","description":"铁纹甲片像鱼鳞一样层层叠压，刀砍上去只滑开一溜火星。","unit":"件","salePrice":63,"slot":"armour","realm":"ningqi","stage":3,"stats":{"defence":17,"health":12},"tier":1},
    "hard_bone_charm": {"name":"坚骨坠","description":"坚兽骨雕成一面小鼓，战后轻轻一敲，心跳就慢了下来。","unit":"枚","salePrice":34,"slot":"accessory","realm":"ningqi","stage":3,"stats":{"health":8},"tier":1,"utility":{"recovery":0.06}},
    "beast_bone_charm": {"name":"兽骨坠","description":"兽骨磨成的小坠，红绳穿着，打完一架摸一摸，气就顺了。","unit":"枚","salePrice":17,"slot":"accessory","realm":"ningqi","stage":1,"stats":{"health":5},"tier":0,"utility":{"recovery":0.04}},
    "bronze_spell_sword": {"name":"青铜法剑","description":"剑身不过两指宽，挥起来却快，入门弟子都拿它练第一道剑诀。","unit":"把","salePrice":34,"slot":"weapon","realm":"ningqi","stage":1,"stats":{"attack":7,"mana":10,"accuracy":20},"tier":0,"intervalMs":2400,"element":"metal"},
    "wood_spirit_staff": {"name":"木灵杖","description":"一截灵松木箍上青铜，还闻得到松脂香，灵力顺着木纹往上走。","unit":"把","salePrice":18,"slot":"weapon","realm":"ningqi","stage":1,"stats":{"attack":8,"mana":20},"tier":0,"intervalMs":3000,"element":"wood"},
    "bronze_guard": {"name":"青铜护具","description":"几块青铜片拼成的护心甲，不好看，挡一爪是够的。","unit":"件","salePrice":31,"slot":"armour","realm":"ningqi","stage":1,"stats":{"defence":11,"health":8},"tier":0},
    "wood_charm": {"name":"木护符","description":"灵松木刻的平安符，买不起兽骨坠的弟子，都先挂它。","unit":"枚","salePrice":15,"slot":"accessory","realm":"ningqi","stage":1,"stats":{"health":3},"tier":0,"utility":{"recovery":0.03}},
  };
  const GEAR_AFFIX_DEFS = {
    "health": {"name":"气血","unit":"flat","scope":"all","tiers":[[10,18],[18,32],[32,55],[55,95],[95,150]],"stat":"health"},
    "mana": {"name":"灵力","unit":"flat","scope":"all","tiers":[[5,10],[10,18],[18,30],[30,50],[50,80]],"stat":"mana"},
    "attack": {"name":"攻击","unit":"flat","scope":"all","tiers":[[1,3],[3,5],[5,8],[8,13],[13,20]],"stat":"attack"},
    "defence": {"name":"防御","unit":"flat","scope":"all","tiers":[[1,2],[2,4],[4,7],[7,11],[11,16]],"stat":"defence"},
    "accuracy": {"name":"命中","unit":"flat","scope":"all","tiers":[[2,4],[4,7],[7,11],[11,16],[16,22]],"stat":"accuracy"},
    "evasion": {"name":"闪避","unit":"flat","scope":"all","tiers":[[1,2],[2,4],[4,6],[6,9],[9,12]],"stat":"evasion"},
    "metal_dmg": {"name":"金系法伤","unit":"bps","scope":"all","tiers":[[20,30],[30,50],[50,70],[70,90],[90,120]],"element":"metal"},
    "wood_dmg": {"name":"木系法伤","unit":"bps","scope":"all","tiers":[[20,30],[30,50],[50,70],[70,90],[90,120]],"element":"wood"},
    "water_dmg": {"name":"水系法伤","unit":"bps","scope":"all","tiers":[[20,30],[30,50],[50,70],[70,90],[90,120]],"element":"water"},
    "fire_dmg": {"name":"火系法伤","unit":"bps","scope":"all","tiers":[[20,30],[30,50],[50,70],[70,90],[90,120]],"element":"fire"},
    "earth_dmg": {"name":"土系法伤","unit":"bps","scope":"all","tiers":[[20,30],[30,50],[50,70],[70,90],[90,120]],"element":"earth"},
    "armor_pen": {"name":"破甲","unit":"bps","scope":"all","tiers":[[20,30],[30,40],[40,60],[60,80],[80,100]]},
    "crit": {"name":"会心","unit":"bps","scope":"all","tiers":[[15,25],[25,35],[35,50],[50,65],[65,80]]},
    "tenacity": {"name":"韧性","unit":"bps","scope":"all","tiers":[[20,30],[30,45],[45,60],[60,80],[80,100]]},
    "haste": {"name":"身法","unit":"bps","scope":"all","tiers":[[15,20],[20,30],[30,45],[45,55],[55,70]]},
    "shield_amp": {"name":"护体增幅","unit":"bps","scope":"all","tiers":[[30,40],[40,60],[60,80],[80,100],[100,120]]},
    "heal_amp": {"name":"疗伤增效","unit":"bps","scope":"all","tiers":[[30,40],[40,60],[60,80],[80,100],[100,120]]},
    "boss_dmg": {"name":"镇妖","unit":"bps","scope":"pve","tiers":[[20,35],[35,50],[50,65],[65,80],[80,100]]},
    "kill_mana": {"name":"嗜灵","unit":"flat","scope":"pve","tiers":[[1,1],[1,2],[2,2],[2,3],[3,4]]},
    "divine_cd": {"name":"神通回转","unit":"bps","scope":"all","tiers":[[20,30],[30,40],[40,55],[55,70],[70,90]]},
    "divine_dmg": {"name":"神通威能","unit":"bps","scope":"all","tiers":[[30,45],[45,65],[65,85],[85,105],[105,130]]},
  };
  const GEAR_EFFECT_DEFS = {
    "unbreakable": {"name":"永不磨损","description":"战斗中不损耗耐久","rarity":"mythic"},
    "lightweight": {"name":"简易","description":"穿戴境界要求降低 2 层（不跨大境界）","rarity":"mythic"},
    "heart_guard": {"name":"护心","description":"每场战斗气血首次跌破 25% 时获得 12% 气血上限护盾","rarity":"rare"},
    "thorn_ward": {"name":"反震","description":"拥有护盾时受击反弹 8% 伤害","rarity":"rare"},
    "mana_surge": {"name":"聚灵","description":"施法时有 8% 概率返还 25% 灵力消耗","rarity":"mythic"},
    "soul_rend": {"name":"破灵","description":"攻击命中首领时额外积攒 15% 破势值","rarity":"rare"},
  };
const GEAR_SET_DEFS = {
    "chuxuan": {"name":"初玄猎妖套","two":"攻击 +4%、防御 +4%","four":"触发五行相生/相克反应伤害 +8%","pve":"渡筑基天劫承雷伤害 -8%"},
    "beiling": {"name":"碑翎御阵套","two":"气血上限 +5%、破势积攒 +10%","four":"释放护体或触发护盾后，下一次主灵根术法伤害 +12%（8 秒冷却）","pve":"受首领范围预警擦伤再 -15%"},
    "xuanshou": {"name":"玄兽镇灵套","two":"攻击 +5%、主灵根法伤 +4%","four":"触发五行印碎或击破护盾时，追加一次 25% 攻势灵气追击（6 秒冷却）","pve":"对跪倒首领伤害再 +8%"},
    "yunlei": {"name":"云雷九霄套","two":"身法 +3%、攻击 +5%","four":"金丹护体存在期间，五行术法伤害 +7%","pve":"首领战/秘境破势或打断读条后，缩短最短冷却主修技能 1.5 秒（10 秒冷却）"},
    "cangyuan": {"name":"沧渊焚天套","two":"破甲 +4%、会心 +3%、韧性 +3%","four":"施放金丹五层主修技能后进入 6 秒「道韵共鸣」，相生/同系术法伤害 +10%（12 秒冷却）","pve":"对金丹后期首领与组队秘境洞主伤害 +8%"},
    "xuanjian": {"name":"玄冥建木套","two":"气血上限 +5%、攻击 +5%","four":"施放本命神通后 8 秒内，五行术法伤害 +10%","pve":"对元婴首领伤害 +8%"},
    "xianyue": {"name":"仙屿镇岳套","two":"防御 +6%、气血上限 +6%","four":"本命神通冷却 −8%（与神通回转词条合计不超过上限）","pve":"对护甲在身、镇碑立着或减伤中的首领伤害 +12%"},
    "lixu": {"name":"离焰太虚套","two":"攻击 +6%、暴击 +3%","four":"本命神通威能 +12%（与神通威能词条合计不超过上限）","pve":"受首领场地与灼烧伤害 −20%"},
  };
  const GEAR_QUALITY_ORDER = ['ordinary', 'uncommon', 'rare', 'epic', 'legendary'];
  const GEAR_QUALITY_INFO = {
    ordinary: { name: '普通', color: '#b9b2a6' },
    uncommon: { name: '罕见', color: '#83b982' },
    rare: { name: '稀有', color: '#78afe0' },
    epic: { name: '史诗', color: '#c29be4' },
    legendary: { name: '传说', color: '#e0b96b' },
  };
  const GEAR_QUALITY_STAT_MULTIPLIER = [1, 1.15, 1.35, 1.65, 2];
  const GEAR_ENHANCE_PER_LEVEL = 0.03;
  const GEAR_MAX_DURABILITY = 100;
  const GEAR_ELEMENT_NAMES = { metal: '金', wood: '木', water: '水', fire: '火', earth: '土' };
  const GEAR_SLOT_NAMES = { weapon: '法器', head: '头冠', armour: '护甲', legs: '护腿', feet: '鞋履', accessory: '饰品' };
  const GEAR_REALM_NAMES = {
    ningqi: '炼气',
    zhuji: '筑基',
    jindan: '金丹',
    yuanying: '元婴',
    huashen: '化神',
    lianxu: '炼虚',
    heti: '合体',
    dacheng: '大乘',
    dujie: '渡劫',
  };
  const GEAR_MAIN_STATS = { weapon: 'attack', head: 'accuracy', armour: 'defence', legs: 'health', feet: 'evasion', accessory: 'health' };
  const GEAR_STAT_DEFS = [
    ['health', '气血'],
    ['mana', '灵力'],
    ['attack', '法攻'],
    ['defence', '防御'],
    ['accuracy', '命中'],
    ['evasion', '闪避'],
  ];
  const GEAR_UTILITY_DEFS = {
    speed: { label: '步行速度', sign: '+', note: '只算步行，骑乘与御剑时不叠加。' },
    recovery: { label: '调息速度', sign: '+' },
    pillToxicity: { label: '服丹丹毒', sign: '−' },
    tribulationGuard: { label: '渡劫时自身天雷', sign: '−', note: '只减渡劫时自己承受的那份天雷。' },
  };
  const GEAR_UTILITY_ORDER = ['speed', 'recovery', 'pillToxicity', 'tribulationGuard'];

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
      '.tianji-vault-sort .tianji-vault-stale{margin-left:4px;color:var(--gold,#d6b06b);font-size:11px}',
      '.warehouse-window .vault-item{position:relative}',
      '.tianji-vault-price{position:absolute;left:2px;top:2px;z-index:3;padding:0 3px;border-radius:3px;background:rgba(15,12,8,.8);color:var(--gold,#d6b06b);font-size:10px;line-height:14px;pointer-events:none;font-variant-numeric:tabular-nums}',
      '.tianji-vault-price.is-merchant-better{color:#ffd98a}',
      '.vault-item.tianji-vault-merchant-better{outline:1px solid rgba(214,176,107,.55);outline-offset:-1px}',
      '.tianji-vault-merchant-badge{position:absolute;right:2px;top:2px;z-index:4;width:14px;height:14px;line-height:14px;text-align:center;border-radius:3px;background:var(--gold,#d6b06b);color:#1a140c;font-size:10px;pointer-events:none}',
      '.vault-shelf-head .tianji-vault-reminder{margin-left:6px;padding:1px 6px;border:1px solid rgba(214,176,107,.45);border-radius:4px;color:var(--gold,#d6b06b);font-size:11px;line-height:16px;white-space:nowrap}',
      '.vault-shelf-head .tianji-vault-total{margin-left:6px;padding:1px 6px;border:1px solid rgba(214,176,107,.24);border-radius:4px;color:var(--gold,#d6b06b);font-size:11px;line-height:16px;white-space:nowrap;font-variant-numeric:tabular-nums}',
      '.window-title-entry .tianji-vault-grand-total{margin-left:8px;font-size:12px;font-weight:700;color:var(--gold,#d6b06b);white-space:nowrap;font-variant-numeric:tabular-nums}',
      '.window-title-entry .tianji-vault-grand-total::before{content:"·";margin-right:6px;color:var(--text-dim,#a89880);font-weight:400}',
      '.tianji-tooltip-market{margin-top:2px;color:var(--gold,#d6b06b);font-size:12px;line-height:1.5;white-space:pre-line}',
      '.tianji-worn-tooltip{position:fixed!important;z-index:2147483000!important;display:none;pointer-events:none;overscroll-behavior:contain}',
      '.tianji-worn-tooltip .tianji-worn-icon{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;color:var(--quality-color,#b9b2a6);font-size:11px;line-height:16px}',
      '.tianji-worn-tooltip .tianji-tooltip-market{margin-top:2px;color:var(--gold,#d6b06b);font-size:11px;line-height:1.5;white-space:pre-line}',
      '.market-window .exchange-columns .tianji-market-sort-arrow{display:inline-flex;align-items:center;justify-content:center;min-width:0;min-height:0;width:13px;height:18px;margin:-2px 0 -2px 1px;padding:0;border:0;border-radius:3px;background:transparent;color:var(--exchange-muted,#a99a82);font:700 11px/1 system-ui,sans-serif;vertical-align:middle;opacity:.58;cursor:pointer;box-shadow:none}',
      '.market-window .exchange-columns .tianji-market-sort-arrow:first-of-type{margin-left:4px}',
      '.market-window .exchange-columns .tianji-market-sort-arrow:hover,.market-window .exchange-columns .tianji-market-sort-arrow:focus-visible{opacity:1;color:var(--text,#f3ead8);background:rgba(214,176,107,.14);outline:none}',
      '.market-window .exchange-columns .tianji-market-sort-arrow.is-active{opacity:1;color:#ffd98a;background:rgba(214,176,107,.2)}',
      '.market-window .exchange-name strong[data-tianji-market-cp]::after{content:attr(data-tianji-market-cp);display:inline;margin-left:4px;color:var(--accent,#d6b06b);font-size:10px;font-weight:500;line-height:1.2;white-space:nowrap;letter-spacing:0}',
      '.market-window .exchange-results.tianji-market-sorted{display:flex!important;flex-direction:column}',
      '.market-window .exchange-results.tianji-market-sorted > .exchange-columns,.market-window .exchange-results.tianji-market-sorted > .exchange-row.market-product{flex:0 0 auto}',
      '.party-hud > .tianji-party-history{margin:6px 8px 2px;padding:6px 0 3px;border-top:1px solid var(--line,#61452e);color:var(--muted,#a89880);font-size:10px;line-height:1.35}',
      '.tianji-party-history .tianji-party-history-head{display:flex;align-items:baseline;justify-content:space-between;gap:6px;margin-bottom:2px;color:var(--gold,#e6c06e);font-weight:600}',
      '.tianji-party-history .tianji-party-history-head small{color:var(--muted,#a89880);font-size:9px;font-weight:400}',
      '.tianji-party-history .tianji-party-history-row{padding:2px 0}',
      '.tianji-party-history .tianji-party-history-row + .tianji-party-history-row{border-top:1px dashed rgba(214,176,107,.16)}',
      '.tianji-party-history .tianji-party-history-main{display:flex;align-items:baseline;justify-content:space-between;gap:6px;color:var(--text,#f3ead8)}',
      '.tianji-party-history .tianji-party-history-main b{min-width:0;overflow:hidden;color:var(--gold,#e6c06e);font-weight:600;text-overflow:ellipsis;white-space:nowrap}',
      '.tianji-party-history .tianji-party-history-main span{flex:0 0 auto;color:var(--muted,#d2bd91);font-variant-numeric:tabular-nums}',
      '.tianji-party-history .tianji-party-history-sub{display:flex;flex-wrap:wrap;gap:0 7px;margin-top:1px;color:var(--muted,#b8a789);font-variant-numeric:tabular-nums}',
      '.tianji-party-history .tianji-party-history-sub em{color:#f3d28e;font-style:normal}',
      '.tianji-party-history .tianji-party-history-row.is-empty{opacity:.6}',
      '.tianji-party-history .tianji-party-history-foot{margin-top:2px;color:var(--muted,#8e826f);font-size:9px;text-align:right}',
      '.world-map-stage > .tianji-map-team-panel{position:absolute;left:10px;top:10px;z-index:8;min-width:156px;max-width:292px;padding:6px 8px;border:1px solid var(--line,#6b5736);border-radius:2px;background:rgba(22,17,12,.88);box-shadow:0 2px 8px rgba(0,0,0,.5);color:var(--text,#f3ead8);font-size:12px;line-height:1.4;pointer-events:none}',
      '.world-map-stage .tianji-map-team-title{display:flex;align-items:center;gap:5px;margin:0 0 3px;color:var(--gold,#e3bd73);font-weight:700;letter-spacing:.08em}',
      '.world-map-stage .tianji-map-team-title::before{content:"";width:3px;height:11px;background:var(--gold,#e3bd73);box-shadow:0 0 0 1px rgba(0,0,0,.4)}',
      '.world-map-stage .tianji-map-team-list{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none}',
      '.world-map-stage .tianji-map-team-row{display:flex;align-items:center;gap:5px;min-width:0;margin:0;padding:0;white-space:nowrap}',
      '.world-map-stage .tianji-map-team-dot{flex:0 0 auto;width:8px;height:8px;border-radius:50%;background:var(--mate-color,#63c7ff);box-shadow:0 0 0 1px #120d09,0 0 5px color-mix(in srgb,var(--mate-color,#63c7ff) 45%,transparent)}',
      '.world-map-stage .tianji-map-team-name{min-width:0;max-width:132px;overflow:hidden;text-overflow:ellipsis;color:var(--text,#f3ead8)}',
      '.world-map-stage .tianji-map-team-pos{margin-left:auto;padding-left:5px;color:#ffe0a0;font-weight:600;font-variant-numeric:tabular-nums}',
      '.world-map-stage .tianji-map-team-row.is-last .tianji-map-team-pos{color:var(--text-dim,#a89880);font-weight:400}',
      '.world-map-stage .tianji-map-team-row.is-unknown .tianji-map-team-pos,.world-map-stage .tianji-map-team-row.is-offline .tianji-map-team-pos{color:var(--exchange-muted,#8e826f);font-weight:400}',
      '.world-map-stage .tianji-map-team-row.is-offline .tianji-map-team-name{color:var(--text-dim,#a89880)}',
      '.world-map-stage .tianji-map-team-row.is-offline .tianji-map-team-dot{filter:grayscale(1);opacity:.55}',
      '.world-map-surface .tianji-map-team-layer{position:absolute;inset:0;z-index:7;overflow:hidden;pointer-events:none}',
      '.world-map-surface .tianji-map-mate-marker{position:absolute;display:block;width:18px;height:18px;transform:translate(-50%,-50%);pointer-events:none;filter:drop-shadow(0 1px 2px rgba(0,0,0,.9))}',
      '.world-map-surface .tianji-map-mate-dot{display:flex;align-items:center;justify-content:center;width:18px;height:18px;border:2px solid #17110c;border-radius:50%;background:var(--mate-color,#63c7ff);color:#17110c;font-size:10px;font-weight:700;line-height:1;box-shadow:0 0 0 1px var(--mate-color,#63c7ff)}',
      '.world-map-surface .tianji-map-mate-marker.is-last{opacity:.62}',
      '.world-map-surface .tianji-map-mate-marker.is-last .tianji-map-mate-dot{border-style:dashed;background:color-mix(in srgb,var(--mate-color,#63c7ff) 55%,#17110c)}',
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

  function vaultQualityFromId(id) {
    const match = /_q_([a-z]+)$/.exec(id);
    return match ? match[1] : 'ordinary';
  }

  function vaultMerchantUnitPrice(itemId, quality) {
    const dynamicPrice = dynamicMerchantPriceForId(itemId);
    if (typeof dynamicPrice === 'number' && Number.isFinite(dynamicPrice) && dynamicPrice > 0) return dynamicPrice;
    const base = vaultBaseItemId(itemId);
    const entry = vaultPrices && (vaultPrices[itemId] || vaultPrices[base]);
    const sale = entry && typeof entry === 'object' ? Number(entry.salePrice) : Number(entry);
    const rank = VAULT_QUALITY_RANK[quality || 'ordinary'] || 0;
    return (Number(sale) || 0) * (1 + rank * 0.1);
  }

  function vaultMarketUnitPrice(itemId) {
    const row = marketRowFor(itemId);
    return row ? Math.max(0, Number(row.sell) || 0) : 0;
  }

  function vaultValueUnitByItem(itemId, quality) {
    if (!itemId) return 0;
    const market = vaultMarketUnitPrice(itemId);
    if (market > 0) return market;
    return vaultMerchantUnitPrice(itemId, quality || vaultQualityFromId(itemId));
  }

  function vaultSlotValue(slot) {
    const id = slot.getAttribute('data-item-id') || '';
    if (!id) return 0;
    const quality = slot.getAttribute('data-item-quality') || vaultQualityFromId(id);
    const storage = state.save && state.save.storage;
    const storedQuantity = storage && typeof storage === 'object' && Object.prototype.hasOwnProperty.call(storage, id)
      ? Number(storage[id])
      : NaN;
    const quantity = Number.isFinite(storedQuantity) && storedQuantity >= 0 ? storedQuantity : vaultQuantity(slot);
    return vaultValueUnitByItem(id, quality) * quantity;
  }

  function vaultStorageValue() {
    const storage = state.save && state.save.storage;
    if (!storage || typeof storage !== 'object') return null;
    let total = 0;
    Object.keys(storage).forEach((id) => {
      const qty = Number(storage[id]) || 0;
      if (qty <= 0) return;
      total += vaultValueUnitByItem(id, vaultQualityFromId(id)) * qty;
    });
    return total;
  }

  function vaultItemUnitPrice(slot, mode) {
    const id = slot.getAttribute('data-item-id') || '';
    if (!id) return 0;
    const base = vaultBaseItemId(id);
    if (mode === 'buyer' || mode === 'seller') {
      const row = marketRowFor(id);
      if (!row) return 0;
      // buy = 卖方最低价（买入价）；sell = 买方最高价（卖出价）。
      const value = mode === 'buyer' ? row.sell : row.buy;
      return Number(value) || 0;
    }
    if (mode === 'merchant') {
      const quality = slot.getAttribute('data-item-quality') || vaultQualityFromId(id);
      return vaultMerchantUnitPrice(id, quality);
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

  function marketQuotesStale(now = Date.now()) {
    const at = Number(state.marketQuotesAt) || 0;
    return !at || now - at > MARKET_QUOTES_TTL_MS;
  }

  function marketRowFor(itemId, allowStale = false) {
    if (!itemId) return null;
    if (!allowStale && marketQuotesStale()) return null;
    const base = vaultBaseItemId(itemId);
    const map = state.marketItems;
    return map ? (map.get(itemId) || map.get(base)) || null : null;
  }

  function marketManualHint() {
    const at = Number(state.marketQuotesAt) || 0;
    if (!at) return '暂无行情 · 请手动打开一次坊市获取最新行情';
    const cached = !!(state.marketCachedAt && state.marketCachedAt === at);
    if (!cached && !marketQuotesStale()) return '';
    const date = new Date(at);
    const time = Number.isFinite(date.getTime())
      ? `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
      : '';
    const source = cached ? '缓存行情' : '行情已过期';
    return `${source}${time ? `（${time}）` : ''} · 请手动打开一次坊市获取最新行情`;
  }

  let vaultHoverItemId = '';
  document.addEventListener('mouseover', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const slot = target && target.closest('[data-item-id]');
    if (slot) {
      vaultHoverItemId = slot.getAttribute('data-item-id') || '';
      gearCompareHoverEl = slot.closest('.warehouse-window') ? slot : null;
      if (!gearCompareHoverEl && gearCompareEl) gearCompareHide();
    }
  }, true);
  document.addEventListener('mouseout', (event) => {
    if (!gearCompareHoverEl) return;
    const target = event.target instanceof Element ? event.target : null;
    const next = event.relatedTarget;
    if (!target || !gearCompareHoverEl.contains(target)) return;
    if (next instanceof Node && gearCompareHoverEl.contains(next)) return;
    gearCompareHoverEl = null;
    gearCompareHide();
  }, true);

  function vaultMarketLine(itemId) {
    if (!itemId) return '暂无行情 · 请手动打开一次坊市获取最新行情';
    const row = marketRowFor(itemId, true);
    const hint = marketManualHint();
    if (!row) return hint || '暂无行情 · 请手动打开一次坊市获取最新行情';
    const tax = vaultMarketTax();
    const parts = [];
    if (Number(row.sell) > 0) {
      const net = Number(row.sell) * (1 - tax / 100);
      parts.push(`买方最高 ${vaultFormatPrice(row.sell)}${tax > 0 ? `（税后 ${vaultFormatPrice(net)}）` : ''}`);
    }
    if (Number(row.buy) > 0) parts.push(`卖方最低 ${vaultFormatPrice(row.buy)}`);
    if (!parts.length) return hint || '暂无行情 · 请手动打开一次坊市获取最新行情';
    return hint ? `${parts.join('\n')}\n${hint}` : parts.join('\n');
  }

  function visibleNativeItemTooltip() {
    const tips = document.querySelectorAll('.item-popup.item-tooltip:not(.tianji-worn-tooltip)');
    for (const tip of tips) {
      if (!(tip instanceof HTMLElement)) continue;
      const style = window.getComputedStyle(tip);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = tip.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return tip;
    }
    return null;
  }

  function vaultTooltipTick() {
    if (!vaultHoverItemId) return;
    const tooltip = visibleNativeItemTooltip();
    if (!tooltip) {
      // 兼容非 item-popup 结构的普通仓库浮窗：沿用旧的「商人收购 + 灵石」锚点。
      const candidates = Array.from(document.querySelectorAll('p,div,span,li,dt,dd')).filter((el) => {
        // 佩戴中装备的附加浮窗复用原生样式，不能抢走仓库物品浮窗的市场行注入目标。
        if (el.closest('.tianji-worn-tooltip')) return false;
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
      return;
    }
    const line = Array.from(tooltip.querySelectorAll('p,div,span,li,dt,dd')).find((el) => {
      const text = el.textContent || '';
      return /商人收购/.test(text) && /灵石/.test(text) && text.length < 300;
    });
    const host = line && line.parentElement
      ? line.parentElement
      : (tooltip.querySelector('.item-card-foot') || tooltip.querySelector('.item-summary.item-card') || tooltip);
    if (!host) return;
    let market = tooltip.querySelector('.tianji-tooltip-market');
    if (!market) {
      market = document.createElement('div');
      market.className = 'tianji-tooltip-market';
      if (line) line.after(market);
      else host.appendChild(market);
    }
    const text = vaultMarketLine(vaultHoverItemId);
    if (market.textContent !== text) market.textContent = text;
  }

  function vaultMerchantCompare(slot, tax) {
    const id = slot.getAttribute('data-item-id') || '';
    if (!id) return null;
    const row = marketRowFor(id);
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
    let stale = bar.querySelector('.tianji-vault-stale');
    const message = marketQuotesStale()
      ? (Number(state.marketQuotesAt) ? '行情快照已过期，请手动打开坊市刷新' : '暂无有效行情，请手动打开坊市获取')
      : '';
    if (message) {
      if (!stale) {
        stale = document.createElement('span');
        stale.className = 'tianji-vault-stale';
        bar.appendChild(stale);
      }
      if (stale.textContent !== message) stale.textContent = message;
    } else if (stale) {
      stale.remove();
    }
  }

  function vaultEnsureShelfTotal(shelf, total) {
    const head = shelf.querySelector('.vault-shelf-head');
    if (!head) return;
    let badge = head.querySelector('.tianji-vault-total');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'tianji-vault-total';
      const count = head.querySelector('.vault-shelf-count');
      if (count) count.after(badge);
      else head.appendChild(badge);
    }
    const text = `总价值 ${vaultFormatPrice(total)}`;
    if (badge.textContent !== text) badge.textContent = text;
    badge.title = `${Math.round(total).toLocaleString('zh-CN')} 灵石：优先按有效买方最高价估值；没有有效行情时按商人收购价`;
  }

  function vaultUpdateTotals(win) {
    let domTotal = 0;
    let hasCategory = false;
    win.querySelectorAll('.vault-shelf').forEach((shelf) => {
      const head = shelf.querySelector('.vault-shelf-head');
      const title = shelf.querySelector('.vault-shelf-title');
      const isCategory = !!head && !!title && !shelf.classList.contains('vault-escrow')
        && shelf.getAttribute('aria-label') !== '储物袋'
        && !shelf.querySelector('.vault-bag');
      const existing = shelf.querySelector('.tianji-vault-total');
      if (!isCategory) {
        if (existing) existing.remove();
        return;
      }
      let total = 0;
      shelf.querySelectorAll('[data-item-id]').forEach((slot) => {
        total += vaultSlotValue(slot);
      });
      hasCategory = true;
      domTotal += total;
      vaultEnsureShelfTotal(shelf, total);
    });
    const title = win.querySelector('.window-title-entry');
    if (!title) return;
    let badge = title.querySelector('.tianji-vault-grand-total');
    let total = vaultStorageValue();
    if (total == null) total = hasCategory ? domTotal : null;
    if (total == null) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'tianji-vault-grand-total';
      title.appendChild(badge);
    }
    const text = `仓库总价值 ${vaultFormatPrice(total)}`;
    if (badge.textContent !== text) badge.textContent = text;
    badge.title = `仓库总价值 ${Math.round(total).toLocaleString('zh-CN')} 灵石：优先按有效买方最高价估值；没有有效行情时按商人收购价；不含托管与储物袋`;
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
    vaultUpdateTotals(win);
  }

  // ── 妖兽志：搜索与额外战斗属性 ─────────────────────────────
  let bestiaryStyleReady = false;
  let bestiaryQuery = '';
  const BESTIARY_BAND_SUFFIX = { 1: '', 2: '_3', 3: '_6', 4: '_z1', 5: '_z5', 6: '_j1', 7: '_y1' };

  function bestiaryEnsureStyle() {
    if (bestiaryStyleReady && document.getElementById('tianji-bestiary-style')) return;
    let style = document.getElementById('tianji-bestiary-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'tianji-bestiary-style';
      (document.head || document.documentElement).appendChild(style);
    }
    style.textContent = [
      '.tianji-bestiary-search-wrap{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:8px 0 10px;color:var(--text,#f3ead8);font-family:var(--font-body,inherit)}',
      '.tianji-bestiary-search-box{display:flex;align-items:center;gap:6px;flex:1 1 220px;min-width:180px;max-width:440px;padding:0 8px;border:1px solid var(--line,#8d7350);border-radius:6px;background:var(--input-bg,#0a08068c)}',
      '.tianji-bestiary-search-box:focus-within{border-color:var(--bar-gold,#d8b46c)}',
      '.tianji-bestiary-search-box input{flex:1;min-width:0;height:30px;border:0;outline:none;background:transparent;color:inherit;font:inherit;font-size:12px}',
      '.tianji-bestiary-search-box input::placeholder{color:var(--text-dim,#a89880);opacity:.8}',
      '.tianji-bestiary-search-clear{border:0;background:transparent;color:var(--text-dim,#a89880);cursor:pointer;font:inherit;font-size:11px;padding:0 2px}',
      '.tianji-bestiary-search-clear:hover{color:var(--btn-text,#f3ead8)}',
      '.tianji-bestiary-search-count{font-size:11px;color:var(--text-dim,#a89880);white-space:nowrap}',
      '.tianji-bestiary-hidden{display:none!important}',
    ].join('');
    bestiaryStyleReady = true;
  }

  function bestiaryFormatNumber(value, digits) {
    if (!Number.isFinite(value)) return '—';
    return value.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: digits });
  }

  function bestiaryStatsFor(def) {
    if (!def || !dynamicBestiaryData.worksById) return null;
    const suffix = BESTIARY_BAND_SUFFIX[def.band];
    const works = dynamicBestiaryData.worksById;
    const work = works['fight_' + def.element + (suffix === undefined ? '' : suffix)] || works['fight_' + def.element];
    if (!work || !work.enemy || !work.enemy.stats) return null;
    const base = work.enemy.stats;
    const rawScale = def.scale || {};
    const tuning = state.monsterTuning && state.monsterTuning.kinds ? state.monsterTuning.kinds[def.id] : null;
    const tuningScale = tuning && tuning.scale ? tuning.scale : null;
    const scale = {};
    ['health', 'attack', 'defence', 'speed', 'interval'].forEach((key) => {
      let value = Number(rawScale[key]);
      if (!Number.isFinite(value) || value <= 0) value = 1;
      const multiplier = tuningScale ? Number(tuningScale[key]) : NaN;
      if (Number.isFinite(multiplier) && multiplier > 0) value = Math.round(value * multiplier * 1000) / 1000;
      scale[key] = value;
    });
    const behaviours = tuning && Array.isArray(tuning.behaviours)
      ? tuning.behaviours
      : Array.isArray(def.behaviours) ? def.behaviours : [];
    const rawRange = Number(def.range);
    const isBoss = !!def.boss;
    return {
      health: Math.round((Number(base.health) || 0) * scale.health),
      attack: Math.round((Number(base.attack) || 0) * scale.attack * 10) / 10,
      defence: Math.round((Number(base.defence) || 0) * scale.defence * 10) / 10,
      accuracy: Number(base.accuracy) || 0,
      evasion: Number(base.evasion) || 0,
      roamSpeed: 1.2 * scale.speed,
      chaseSpeed: Math.min(3 * scale.speed, 3.6),
      intervalMs: Math.round((Number(work.enemy.intervalMs) || 0) * 0.6 * scale.interval),
      windupMs: isBoss ? 700 : behaviours.includes('ranged') ? 450 : 350,
      range: Number.isFinite(rawRange) && rawRange > 0 ? rawRange : 1.5,
      leashRange: isBoss ? (Number(def.boss.detect) || 11) + 4 : 12,
      calmMs: 8000,
      respawnMs: isBoss ? Infinity : 15000,
      isBoss,
      realmId: work.enemy.realmId || null,
    };
  }

  const BESTIARY_DEFENCE_SCALE = { ningqi: 50, zhuji: 75, jindan: 120, yuanying: 200, huashen: 400, lianxu: 800, heti: 1600, dacheng: 3200, dujie: 6400 };
  const BESTIARY_OVERCOME = { wood: 'earth', earth: 'water', water: 'fire', fire: 'metal', metal: 'wood' };
  const BESTIARY_GENERATE = { wood: 'fire', fire: 'earth', earth: 'metal', metal: 'water', water: 'wood' };

  function bestiaryGetPlayerStats() {
    const module = page.__TIANJI_BESTIARY_MODULE__;
    const save = state.save;
    if (!module || !save || !save.realm || !save.realm.id) return null;
    try {
      let refs = dynamicBestiaryData.playerRefs;
      if (!refs || refs.module !== module) {
        let realms = null;
        let gears = null;
        let calculate = null;
        for (const value of Object.values(module)) {
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            const keys = Object.keys(value);
            const sample = keys.length ? value[keys[0]] : null;
            if (!realms && sample && typeof sample === 'object' && sample.initial && sample.growth && sample.maxStage != null && keys.includes('ningqi')) {
              realms = value;
            }
            if (!gears && sample && typeof sample === 'object' && sample.slot && sample.stats && sample.realmId && keys.length >= 500) {
              gears = value;
            }
          } else if (typeof value === 'function' && !calculate) {
            try {
              const source = Function.prototype.toString.call(value);
              if (source.indexOf('maxStage') >= 0 && source.indexOf('intervalMs') >= 0 && source.indexOf('bossSets') >= 0 && source.indexOf('total') >= 0) {
                calculate = value;
              }
            } catch (error) { /* ignore */ }
          }
        }
        // 正常由结构识别得到；导出名兜底只用于当前游戏构建。
        if (!calculate && typeof module.ix === 'function') calculate = module.ix;
        refs = { module, realms, gears, calculate };
        dynamicBestiaryData.playerRefs = refs;
      }
      if (!refs.calculate || !refs.realms || !refs.gears) return null;
      const sheet = refs.calculate(save, refs.realms, refs.gears, Date.now(), 'pve');
      if (!sheet || !sheet.total) return null;
      const realmIds = Object.keys(refs.realms);
      return {
        total: sheet.total,
        affixes: sheet.affixes || {},
        intervalMs: Number(sheet.intervalMs) || 0,
        ward: save.roots && save.roots.primary ? save.roots.primary : null,
        realmIndex: realmIds.indexOf(save.realm.id),
        realmIds,
      };
    } catch (error) {
      return null;
    }
  }

  function bestiaryRealmMultiplier(attackerIndex, defenderIndex) {
    if (!Number.isInteger(attackerIndex) || !Number.isInteger(defenderIndex) || attackerIndex < 0 || defenderIndex < 0) return 1;
    const difference = attackerIndex - defenderIndex;
    const table = difference >= 0 ? [1, 1.3, 1.6, 2] : [1, 0.6, 0.3, 0.1];
    return table[Math.min(table.length - 1, Math.abs(difference))];
  }

  function bestiaryHitChance(accuracy, evasion) {
    const acc = Math.max(0, Number(accuracy) || 0);
    const eva = Math.max(0, Number(evasion) || 0);
    return Math.max(0.1, Math.min(0.95, acc / Math.max(1, acc + eva)));
  }

  function bestiaryWardFactor(element, ward) {
    if (!element || !ward) return 1;
    if (element === ward) return 0.9;
    if (BESTIARY_OVERCOME[element] === ward) return 1.15;
    if (BESTIARY_OVERCOME[ward] === element) return 0.85;
    if (BESTIARY_GENERATE[element] === ward) return 0.9;
    return 1;
  }

  function bestiaryAdvantageFactor(element, ward) {
    if (!element || !ward) return 1;
    if (BESTIARY_OVERCOME[element] === ward) return 1.25;
    if (BESTIARY_OVERCOME[ward] === element) return 0.85;
    return 1;
  }

  /**
   * 按当前角色属性估算普通攻击对打数值。这里只算静态面板：
   * 不含护体/护盾/技能、怪物精英/稀有强化与战斗内增减益。
   */
  function bestiaryPlayerMatch(def, stats, health, attack, defence, player) {
    if (!player || !player.total) return null;
    const scale = BESTIARY_DEFENCE_SCALE[stats.realmId] || 50;
    const enemyRealmIndex = stats.isBoss ? -1 : player.realmIds.indexOf(stats.realmId);
    const enemyPower = bestiaryRealmMultiplier(enemyRealmIndex, player.realmIndex);
    const incomingElement = bestiaryWardFactor(def.element, player.ward);
    const incomingDamage = Math.round(attack * enemyPower * incomingElement * scale / (scale + (Number(player.total.defence) || 0)) * 100) / 100;
    const incomingHit = bestiaryHitChance(stats.accuracy, player.total.evasion);
    const incomingDps = stats.intervalMs > 0 ? incomingDamage * incomingHit / (stats.intervalMs / 1000) : 0;

    const affixes = player.affixes || {};
    const outgoingElement = bestiaryAdvantageFactor(player.ward, def.element);
    const armorPen = Math.max(0, Number(affixes.armorPen) || 0) / 1000;
    const elemDmg = player.ward && affixes.elemDmg ? (Number(affixes.elemDmg[player.ward]) || 0) / 1000 : 0;
    const bossDmg = stats.isBoss ? (Number(affixes.bossDmg) || 0) / 1000 : 0;
    const outgoingDamage = Math.round(player.total.attack * (1 + elemDmg) * (1 + bossDmg) * outgoingElement * scale / (scale + defence * (1 - armorPen)) * 100) / 100;
    const outgoingHit = bestiaryHitChance(player.total.accuracy, stats.evasion);
    const critChance = Math.max(0, (Number(affixes.crit) || 0) / 1000);
    const outgoingExpected = outgoingDamage * (1 + critChance * 0.35);
    const targetHealth = Math.max(0, Number(health) || 0);
    const incomingPerAttack = incomingDamage * incomingHit;
    return {
      incomingDamage,
      incomingHit,
      incomingDps,
      outgoingDamage,
      outgoingHit,
      outgoingExpected,
      outgoingPerAttack: outgoingExpected * outgoingHit,
      critChance,
      killAttacks: outgoingExpected * outgoingHit > 0 ? Math.ceil(targetHealth / (outgoingExpected * outgoingHit)) : null,
      surviveAttacks: incomingPerAttack > 0 ? Math.ceil((Number(player.total.health) || 0) / incomingPerAttack) : null,
    };
  }

  function bestiaryVisibleHealth(dl) {
    const labels = dl.querySelectorAll('dt');
    for (const label of labels) {
      if (label.textContent.trim() !== '气血') continue;
      const value = label.nextElementSibling;
      if (!value) return 0;
      const match = String(value.textContent || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/);
      return match ? Number(match[0]) : 0;
    }
    return 0;
  }

  function bestiaryEnhanceFacts(shelf) {
    if (!dynamicBestiaryData.monstersById) return;
    const player = bestiaryGetPlayerStats();
    const kinds = shelf.querySelectorAll('.bestiary-kind');
    for (const kind of kinds) {
      const def = dynamicBestiaryData.monstersById[kind.getAttribute('data-kind') || ''];
      const dl = kind.querySelector('.living-hunt-facts');
      if (!dl) continue;
      const health = bestiaryVisibleHealth(dl);
      const stats = def && health > 0 ? bestiaryStatsFor(def) : null;
      const nodes = Array.from(dl.querySelectorAll(':scope > [data-tianji-bestiary]'));
      if (!stats) {
        nodes.forEach((node) => node.remove());
        continue;
      }
      // 妖兽志的"气血"包含领地加成；用同一条目已显示的气血反推倍率，让攻击/防御与界面口径一致。
      const factor = stats.health > 0 ? health / stats.health : 1;
      const attack = Math.round(stats.attack * factor * 10) / 10;
      const defence = Math.round(stats.defence * factor * 10) / 10;
      const rows = [
        ['攻击 / 防御', `${bestiaryFormatNumber(attack, 1)} / ${bestiaryFormatNumber(defence, 1)}`],
        ['攻击间隔', `${bestiaryFormatNumber(stats.intervalMs / 1000, 2)} 秒（前摇 ${bestiaryFormatNumber(stats.windupMs / 1000, 2)} 秒）`],
        ['攻击距离', `${bestiaryFormatNumber(stats.range, 2)} 格`],
        ['移动速度', `游荡 ${bestiaryFormatNumber(stats.roamSpeed, 2)} · 追击 ${bestiaryFormatNumber(stats.chaseSpeed, 2)} 格/秒`],
        ['命中 / 闪避', `${bestiaryFormatNumber(stats.accuracy, 0)} / ${bestiaryFormatNumber(stats.evasion, 0)}`],
        ['脱离', `距离 ${bestiaryFormatNumber(stats.leashRange, 0)} 格 · 停战 ${bestiaryFormatNumber(stats.calmMs / 1000, 0)} 秒`],
        ['重生', stats.isBoss ? '首领不重生' : `${bestiaryFormatNumber(stats.respawnMs / 1000, 0)} 秒`],
      ];
      const match = bestiaryPlayerMatch(def, stats, health, attack, defence, player);
      if (match) {
        rows[0][1] += ` → 打我约 ${bestiaryFormatNumber(match.incomingDamage, 2)} · 我打它约 ${bestiaryFormatNumber(match.outgoingDamage, 2)}`;
        rows[1][1] += ` · 对我期望 DPS 约 ${bestiaryFormatNumber(match.incomingDps, 2)}`;
        rows[4][1] += ` · 对我命中约 ${(match.incomingHit * 100).toFixed(1)}% · 我打它命中约 ${(match.outgoingHit * 100).toFixed(1)}%`;
        const killText = match.killAttacks == null ? '无法估算击杀攻击数' : `击杀约 ${Math.max(0, match.killAttacks).toLocaleString('zh-CN')} 次攻击`;
        const surviveText = match.surviveAttacks == null ? '无法估算承伤次数' : `可承受约 ${Math.max(0, match.surviveAttacks).toLocaleString('zh-CN')} 次攻击`;
        rows.push(['对打估算', `我暴击率 ${(match.critChance * 100).toFixed(1)}% · ${killText} · ${surviveText}（按当前角色属性估算普攻；未计护体、护盾、技能与战内增减益）`]);
      }
      if (nodes.length !== rows.length * 2) {
        nodes.forEach((node) => node.remove());
        rows.forEach(([label, text]) => {
          const dt = document.createElement('dt');
          dt.setAttribute('data-tianji-bestiary', 'combat');
          dt.textContent = label;
          const dd = document.createElement('dd');
          dd.setAttribute('data-tianji-bestiary', 'combat');
          dd.textContent = text;
          dl.append(dt, dd);
        });
      } else {
        rows.forEach(([label, text], index) => {
          const dt = nodes[index * 2];
          const dd = nodes[index * 2 + 1];
          if (dt.textContent !== label) dt.textContent = label;
          if (dd.textContent !== text) dd.textContent = text;
        });
      }
    }
  }

  function bestiaryEnsureSearch(shelf) {
    let wrap = shelf.querySelector('.tianji-bestiary-search-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'tianji-bestiary-search-wrap';
      wrap.setAttribute('data-tianji-bestiary-ui', 'search');
      const box = document.createElement('div');
      box.className = 'tianji-bestiary-search-box';
      const input = document.createElement('input');
      input.type = 'search';
      input.placeholder = '搜索妖兽、地点、掉落…';
      input.setAttribute('aria-label', '搜索妖兽志');
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.value = bestiaryQuery;
      input.addEventListener('input', () => {
        bestiaryQuery = input.value;
        bestiaryApplySearch();
      });
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'tianji-bestiary-search-clear';
      clear.textContent = '清除';
      clear.title = '清除搜索';
      clear.addEventListener('click', (event) => {
        event.preventDefault();
        bestiaryQuery = '';
        input.value = '';
        input.focus();
        bestiaryApplySearch();
      });
      box.append(input, clear);
      const count = document.createElement('span');
      count.className = 'tianji-bestiary-search-count';
      wrap.append(box, count);
      const filter = shelf.querySelector('.bestiary-filter');
      if (filter && filter.parentNode === shelf) filter.after(wrap);
      else shelf.prepend(wrap);
    }
    const input = wrap.querySelector('input');
    if (input && input.value !== bestiaryQuery) input.value = bestiaryQuery;
    const clear = wrap.querySelector('.tianji-bestiary-search-clear');
    if (clear) clear.hidden = !bestiaryQuery;
    return wrap;
  }

  function bestiaryApplySearch() {
    const shelf = document.querySelector('.bestiary-shelf');
    if (!shelf) return;
    const wrap = shelf.querySelector('.tianji-bestiary-search-wrap');
    if (!wrap) return;
    const tokens = bestiaryQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    let total = 0;
    shelf.querySelectorAll('.bestiary-group').forEach((group) => {
      const heading = group.querySelector('h4');
      const groupText = String(heading ? heading.textContent : '').toLowerCase();
      const kinds = group.querySelectorAll('.bestiary-kind');
      let visible = 0;
      kinds.forEach((kind) => {
        total += 1;
        const haystack = `${kind.getAttribute('data-kind') || ''}\n${kind.textContent || ''}`.toLowerCase();
        const hit = tokens.length === 0 || tokens.every((token) => groupText.includes(token) || haystack.includes(token));
        kind.classList.toggle('tianji-bestiary-hidden', !hit);
        if (hit) {
          visible += 1;
          shown += 1;
        }
      });
      group.classList.toggle('tianji-bestiary-hidden', visible === 0);
    });
    const count = wrap.querySelector('.tianji-bestiary-search-count');
    if (count) count.textContent = tokens.length ? `匹配 ${shown} / ${total} 只` : `共 ${total} 只`;
    const clear = wrap.querySelector('.tianji-bestiary-search-clear');
    if (clear) clear.hidden = !bestiaryQuery;
  }

  function bestiaryTick() {
    const shelf = document.querySelector('.bestiary-shelf');
    if (!shelf) return;
    bestiaryEnsureStyle();
    bestiaryEnhanceFacts(shelf);
    bestiaryEnsureSearch(shelf);
    bestiaryApplySearch();
  }

  // ── Warehouse gear compare window ─────────────────────────────
  let gearCompareHoverEl = null;
  let gearCompareLayerEl = null;
  let gearCompareEl = null;
  let gearCompareHtmlCache = '';

  function gearEscapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function gearRound(value, digits) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 0;
    const factor = Math.pow(10, digits == null ? 2 : digits);
    const rounded = Math.round(number * factor) / factor;
    return rounded === 0 ? 0 : rounded;
  }

  function gearNumber(value, digits) {
    return String(gearRound(value, digits));
  }

  function gearSigned(value, digits) {
    const number = gearRound(value, digits);
    if (number === 0) return '0';
    return `${number > 0 ? '+' : '−'}${Math.abs(number)}`;
  }

  /** 与客户端一致的装备串解析：物品 ID（可含品质/五行后缀）~耐久~强化~护器符~实例 ID。 */
  function gearParseCode(code) {
    const raw = typeof code === 'string' ? code : '';
    const match = /^([a-z][a-z0-9_]{0,63})(?:~(?:d(\d{1,2}))?(?:e(\d{1,2}))?((?:p\d{1,2}f\d{1,2})*)(?:i([0-9a-z]{4,12}))?)?$/.exec(raw);
    if (!match) return null;
    return {
      code: raw,
      itemId: match[1],
      durability: match[2] === undefined ? GEAR_MAX_DURABILITY : Number(match[2]),
      enhance: match[3] === undefined ? 0 : Number(match[3]),
      instanceId: match[5] || null,
    };
  }

  /** 客户端实际展示的词条数值：镇妖封顶，嗜灵超出档位上限时按档位区间折算。 */
  function gearAffixValue(affix, def) {
    let value = Number(affix && affix.value);
    if (!Number.isFinite(value)) return 0;
    const tier = Number(affix && affix.tier) || 1;
    const range = def && Array.isArray(def.tiers) ? def.tiers[tier - 1] : null;
    if (!Array.isArray(range)) return value;
    const low = Number(range[0]) || 0;
    const high = Number(range[1]) || 0;
    if (affix.id === 'kill_mana' && high > 0 && value > high) {
      const wider = [[20, 30], [30, 40], [40, 50], [50, 65], [65, 80]][tier - 1] || [20, 80];
      const share = wider[1] > wider[0] ? Math.max(0, Math.min(1, (value - wider[0]) / (wider[1] - wider[0]))) : 1;
      return Math.round(low + share * (high - low));
    }
    if (affix.id === 'boss_dmg' && high > 0 && value > high) return high;
    return value;
  }

  function gearAffixDisplay(value, unit) {
    if (unit === 'bps') return `${gearSigned(value / 10, 1)}%`;
    return gearSigned(value, 2);
  }

  /**
   * 把仓库的物品串解析成可用于对比的装备快照。
   * 品质影响白字：客户端倍率 [1, 1.15, 1.35, 1.65, 2]；强化每级按原始白字 +3%。
   */
  function gearResolveItem(code, save) {
    const parsed = gearParseCode(code);
    if (!parsed) return null;
    let itemId = parsed.itemId;
    let suffixElements = [];
    const elementMatch = /_e_((?:metal|wood|water|fire|earth)(?:_(?:metal|wood|water|fire|earth))?)$/.exec(itemId);
    if (elementMatch) {
      suffixElements = elementMatch[1].split('_');
      itemId = itemId.slice(0, elementMatch.index);
    }
    const qualityMatch = /_q_(uncommon|rare|epic|legendary)$/.exec(itemId);
    const quality = qualityMatch ? qualityMatch[1] : 'ordinary';
    const baseId = qualityMatch ? itemId.slice(0, qualityMatch.index) : itemId;
    const def = GEAR_ITEM_DATA[baseId];
    if (!def) return null;

    const qualityRank = Math.max(0, GEAR_QUALITY_ORDER.indexOf(quality));
    const qualityInfo = GEAR_QUALITY_INFO[quality] || GEAR_QUALITY_INFO.ordinary;
    const multiplier = GEAR_QUALITY_STAT_MULTIPLIER[qualityRank] || 1;
    const enhance = Math.max(0, Number(parsed.enhance) || 0);
    const durability = Math.max(0, Math.min(GEAR_MAX_DURABILITY, Number(parsed.durability)));

    const elementParts = [];
    if (def.element) elementParts.push(def.element);
    suffixElements.forEach((element) => {
      if (!elementParts.includes(element)) elementParts.push(element);
    });
    let name = `${quality === 'ordinary' ? '' : qualityInfo.name}${def.name}`;
    if (def.element && suffixElements.some((element) => element !== def.element)) {
      name = `${elementParts.map((element) => GEAR_ELEMENT_NAMES[element] || element).join('')}·${name}`;
    }

    const instance = parsed.instanceId && save && save.gearInstances && typeof save.gearInstances === 'object'
      ? save.gearInstances[parsed.instanceId]
      : null;
    const rawAffixes = instance && Array.isArray(instance.affixes) ? instance.affixes : [];
    const affixes = [];
    rawAffixes.forEach((raw) => {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return;
      const affixDef = GEAR_AFFIX_DEFS[raw.id] || { name: raw.id, unit: 'flat', scope: 'all' };
      const value = gearAffixValue(raw, affixDef);
      const tier = Math.max(1, Number(raw.tier) || 1);
      const range = Array.isArray(affixDef.tiers) ? affixDef.tiers[tier - 1] : null;
      const low = Array.isArray(range) ? Number(range[0]) || 0 : 0;
      const high = Array.isArray(range) ? Number(range[1]) || 0 : 0;
      const roll = Array.isArray(range) && high > low
        ? Math.round(Math.max(0, Math.min(1, (value - low) / (high - low))) * 100)
        : 100;
      affixes.push({
        id: raw.id,
        name: affixDef.name || raw.id,
        tier,
        value,
        roll,
        unit: affixDef.unit || 'flat',
        scope: affixDef.scope || 'all',
        stat: affixDef.stat || null,
        element: affixDef.element || null,
        display: gearAffixDisplay(value, affixDef.unit || 'flat'),
      });
    });

    const effectId = instance && typeof instance.effect === 'string' ? instance.effect : '';
    const effectDef = effectId ? (GEAR_EFFECT_DEFS[effectId] || { name: effectId, description: '', rarity: 'rare' }) : null;
    const effect = effectDef ? { id: effectId, name: effectDef.name || effectId, description: effectDef.description || '', rarity: effectDef.rarity || 'rare' } : null;

    const instanceElements = instance && Array.isArray(instance.elements)
      ? instance.elements.filter((element) => GEAR_ELEMENT_NAMES[element])
      : [];
    const elements = instanceElements.length ? instanceElements : (def.element ? elementParts : []);

    const stats = {};
    const rawStats = def.stats && typeof def.stats === 'object' ? def.stats : {};
    GEAR_STAT_DEFS.forEach(([key]) => {
      const rawValue = Number(rawStats[key]) || 0;
      const scaled = rawValue > 0 ? gearRound(rawValue * multiplier, 2) : 0;
      const bonus = rawValue > 0 ? gearRound(enhance * GEAR_ENHANCE_PER_LEVEL * rawValue, 2) : 0;
      const base = gearRound(scaled + bonus, 2);
      const affix = affixes.reduce((sum, affixEntry) => sum + (affixEntry.stat === key ? affixEntry.value : 0), 0);
      stats[key] = { scaled, bonus, base, affix: gearRound(affix, 2), total: gearRound(base + affix, 2) };
    });

    return {
      code: parsed.code,
      itemId: parsed.itemId,
      baseId,
      name,
      quality,
      qualityName: qualityInfo.name,
      color: qualityInfo.color,
      slot: def.slot,
      def,
      enhance,
      durability,
      broken: durability <= 1,
      intervalMs: def.intervalMs,
      utility: def.utility && typeof def.utility === 'object' ? def.utility : {},
      elements,
      instanceId: parsed.instanceId,
      instance,
      affixes,
      effect,
      stats,
    };
  }

  /**
   * 客户端装备评分：品质底分 + 强化 + 每条词条的档位/档内比例 + 特效与双五行加分。
   * 底分固定用品质索引（普通0/罕见1/稀有2/史诗3/传说4）→ (索引+1)*100；
   * 不能用物品定义里的 gear.tier，那是装备等阶/掉落档位，不是评分参数。
   */
  function gearScore(item) {
    const qualityIndex = Math.max(0, GEAR_QUALITY_ORDER.indexOf(item.quality));
    let score = (qualityIndex + 1) * 100 + item.enhance * 35;
    if (!item.instance) return score;
    item.affixes.forEach((affix) => {
      const def = GEAR_AFFIX_DEFS[affix.id];
      const range = def && Array.isArray(def.tiers) ? def.tiers[affix.tier - 1] : null;
      const low = Array.isArray(range) ? Number(range[0]) || 0 : 0;
      const high = Array.isArray(range) ? Number(range[1]) || 0 : 0;
      const ratio = high > low ? Math.max(0, Math.min(1, (affix.value - low) / (high - low))) : 1;
      score += Math.round(affix.tier * 40 + ratio * 30);
    });
    if (item.effect) score += item.effect.rarity === 'mythic' ? 240 : 160;
    if (Array.isArray(item.instance.elements) && item.instance.elements.length >= 2) score += 90;
    return score;
  }

  /** 原生装备卡里的词条列表（与游戏 iF 组件相同的类名与层级）。 */
  function gearAffixListHtml(item) {
    if (!item.instance) return '';
    const parts = [];
    item.affixes.forEach((affix) => {
      parts.push(
        `<div class="gear-affix-row is-tier-${gearEscapeHtml(affix.tier)}">`
        + `<span class="gear-affix-tier num">T${gearEscapeHtml(affix.tier)}</span>`
        + `<span class="gear-affix-name">${gearEscapeHtml(affix.name)}</span>`
        + `<span class="gear-affix-val num">${gearEscapeHtml(affix.display)}</span>`
        + (affix.roll >= 90 ? `<span class="gear-roll-tag ${affix.roll >= 100 ? 'is-max' : 'is-high'}">${affix.roll >= 100 ? '满值' : `${gearEscapeHtml(affix.roll)}%`}</span>` : '')
        + (affix.scope === 'pve' ? '<span class="gear-affix-scope">PVE</span>' : '')
        + '</div>',
      );
    });
    if (item.effect) {
      const mythic = item.effect.rarity === 'mythic';
      parts.push(
        `<div class="gear-effect-row${mythic ? ' is-mythic' : ''}">`
        + `<span class="gear-effect-badge${mythic ? ' is-mythic' : ''}">${mythic ? '超稀有特效' : '特效'} · ${gearEscapeHtml(item.effect.name)}</span>`
        + `<span class="gear-effect-desc">${gearEscapeHtml(item.effect.description)}</span>`
        + '</div>',
      );
    }
    if (item.instance.inherited) parts.push('<div class="gear-affix-meta muted-text">已传承一条词条</div>');
    const rerolls = Number(item.instance.rerolls) || 0;
    if (rerolls > 0) {
      parts.push(`<div class="gear-affix-meta muted-text">${rerolls > 10 ? `已洗练 ${rerolls} 次（续洗阶段）` : `已洗练 ${rerolls}/10 次`}</div>`);
    }
    return parts.length ? `<div class="gear-affix-list">${parts.join('')}</div>` : '';
  }

  function gearSetSectionHtml(item, save) {
    const set = item.def.bossSet ? GEAR_SET_DEFS[item.def.bossSet] : null;
    if (!set) return '';
    let worn = 0;
    const equipment = save && save.battleEquipment && typeof save.battleEquipment === 'object' ? save.battleEquipment : {};
    Object.values(equipment).forEach((code) => {
      if (typeof code !== 'string' || !code) return;
      const equipped = gearResolveItem(code, save);
      if (equipped && !equipped.broken && equipped.def.bossSet === item.def.bossSet) worn += 1;
    });
    const twoActive = worn >= 2;
    const fourActive = worn >= 4;
    const fourText = `${gearEscapeHtml(set.four)}${set.pve ? `<br>对首领：${gearEscapeHtml(set.pve)}` : ''}`;
    return '<div class="item-card-set">'
      + `<div class="item-card-set-head"><span class="item-card-set-title">${gearEscapeHtml(set.name)}</span><span class="item-card-set-count num">已穿 ${Math.min(6, worn)}/4 件</span></div>`
      + `<ul><li class="${twoActive ? 'is-active' : ''}"><strong>2件：</strong>${gearEscapeHtml(set.two)}</li>`
      + `<li class="${fourActive ? 'is-active' : ''}"><strong>4件：</strong>${fourText}</li></ul>`
      + '</div>';
  }

  /**
   * 额外浮窗只渲染“身上装备”，复用游戏原生 `.item-card` / `.gear-affix-list` / `.item-popup`
   * 标记和样式表，视觉与仓库物品的原生 tooltip 相同。这里不包含与仓库装备的差异计算。
   */
  function gearWornRender(item, save) {
    const mainKey = GEAR_MAIN_STATS[item.slot];
    const statOrder = [mainKey, ...GEAR_STAT_DEFS.map(([key]) => key).filter((key) => key !== mainKey)];
    const stats = statOrder
      .filter((key) => Number(item.def.stats[key]) > 0)
      .map((key) => {
        const stat = item.stats[key];
        const label = (GEAR_STAT_DEFS.find(([entry]) => entry === key) || [])[1] || key;
        return {
          key,
          label,
          value: gearSigned(stat.base),
          bonus: item.enhance > 0 && stat.bonus > 0 ? `强化 +${gearNumber(stat.bonus)}` : '',
          hero: key === mainKey,
        };
      });
    if (item.intervalMs) {
      stats.splice(stats[0] && stats[0].hero ? 1 : 0, 0, {
        key: 'interval',
        label: '出手间隔',
        value: `${gearNumber(item.intervalMs / 1000)} 秒`,
        bonus: '',
        hero: true,
      });
    }
    const heroes = stats.filter((stat) => stat.hero);
    const others = stats.filter((stat) => !stat.hero);
    const heroesHtml = heroes.length
      ? `<div class="item-card-heroes">${heroes.map((stat) => `<div class="item-card-hero"><span class="item-card-hero-value num">${gearEscapeHtml(stat.value)}${stat.bonus ? `<small class="item-card-bonus">${gearEscapeHtml(stat.bonus)}</small>` : ''}</span><span class="item-card-hero-label">${gearEscapeHtml(stat.label)}</span></div>`).join('')}</div>`
      : '';
    const othersHtml = others.map((stat) => `<div class="item-card-stat"><span class="item-card-stat-label">${gearEscapeHtml(stat.label)}</span><span class="item-card-stat-value num">${gearEscapeHtml(stat.value)}${stat.bonus ? `<small class="item-card-bonus">${gearEscapeHtml(stat.bonus)}</small>` : ''}</span></div>`).join('');
    const statsHtml = `<div class="item-card-stats">${heroesHtml}${othersHtml}</div>`;

    const effects = [];
    const notes = [];
    GEAR_UTILITY_ORDER.forEach((key) => {
      const value = Number(item.utility[key]) || 0;
      if (!value) return;
      const def = GEAR_UTILITY_DEFS[key];
      effects.push(`${gearEscapeHtml(def.label)} <b class="item-num">${def.sign}${Math.round(value * 100)}%</b>`);
      if (def.note) notes.push(def.note);
    });
    const elementNames = item.elements.map((element) => GEAR_ELEMENT_NAMES[element] || element).join(' ');
    const effectsHtml = effects.length || elementNames
      ? '<ul class="item-card-effects">'
        + effects.map((effect) => `<li>${effect}</li>`).join('')
        + (elementNames ? `<li class="item-card-element">五行 <span class="element-tag">${gearEscapeHtml(elementNames)}</span></li>` : '')
        + '</ul>'
      : '';

    const durability = Math.max(0, Math.min(GEAR_MAX_DURABILITY, item.durability));
    const tone = durability <= 1 ? 'bad' : durability < 30 ? 'warn' : 'ok';
    const durabilityText = `耐久 ${durability}/${GEAR_MAX_DURABILITY}${item.broken ? ' · 已失效' : ''}`;
    const unbreakable = item.effect && item.effect.id === 'unbreakable';
    const upkeepNote = unbreakable
      ? '特效「永不磨损」：战斗中不损耗耐久。'
      : '耐久降到 1 即失效，属性与效果全无；修理后恢复，不会损毁。';
    const upkeepHtml = '<div class="item-card-upkeep">'
      + `<span class="durability is-${tone}" title="${gearEscapeHtml(durabilityText)}" role="img" aria-label="${gearEscapeHtml(durabilityText)}">`
      + `<span class="durability-bar" aria-hidden="true"><i style="width:${durability}%"></i></span>`
      + `<small class="num">${gearEscapeHtml(durabilityText)}</small></span>`
      + `<p class="item-card-note${tone === 'ok' ? '' : ' is-alert'}">${gearEscapeHtml(upkeepNote)}</p>`
      + '</div>';
    const notesHtml = notes.map((note) => `<p class="item-card-note">${gearEscapeHtml(note)}</p>`).join('');
    const loreHtml = item.def.description ? `<p class="item-card-lore">「${gearEscapeHtml(item.def.description)}」</p>` : '';

    const typeParts = [];
    if (item.slot === 'weapon' && item.elements.length) {
      typeParts.push(`${item.elements.map((element) => GEAR_ELEMENT_NAMES[element] || element).join('')}行法器`);
    } else {
      typeParts.push(GEAR_SLOT_NAMES[item.slot] || item.slot);
    }
    const realmName = GEAR_REALM_NAMES[item.def.realm] || item.def.realm || '';
    if (realmName) typeParts.push(`${realmName} ${item.def.stage} 层`);
    const set = item.def.bossSet ? GEAR_SET_DEFS[item.def.bossSet] : null;
    if (set) typeParts.push(set.name);
    if (item.instance) typeParts.push(`评分 ${gearScore(item)}`);

    const footerPrice = Number(item.def.salePrice) > 0
      ? `<p>商人收购：每${gearEscapeHtml(item.def.unit || '件')} ${gearEscapeHtml(Number(item.def.salePrice).toLocaleString('zh-CN'))} 灵石</p>`
      : '';
    const marketLine = vaultMarketLine(item.itemId);
    return '<div class="item-summary item-card is-gear" data-item-quality="' + gearEscapeHtml(item.quality) + '">'
      + '<div class="item-card-head">'
      + `<span class="tianji-worn-icon" aria-hidden="true">◆</span>`
      + '<div class="item-summary-title">'
      + `<span class="item-card-name"><strong>${gearEscapeHtml(item.name)}${item.enhance > 0 ? `<span class="item-card-enhance num"> +${gearEscapeHtml(item.enhance)}</span>` : ''}</strong></span>`
      + `<span class="item-card-type">${gearEscapeHtml(typeParts.join(' · '))}</span>`
      + '</div>'
      + `<span class="item-quality-badge" style="--quality-color:${item.color}">${gearEscapeHtml(item.qualityName)}</span>`
      + '</div>'
      + statsHtml
      + effectsHtml
      + gearAffixListHtml(item)
      + gearSetSectionHtml(item, save)
      + upkeepHtml
      + notesHtml
      + loreHtml
      + `<div class="item-card-foot">${footerPrice}<div class="tianji-tooltip-market">${gearEscapeHtml(marketLine)}</div></div>`
      + '</div>';
  }

  function gearCompareHide() {
    if (gearCompareLayerEl) {
      gearCompareLayerEl.remove();
      gearCompareLayerEl = null;
    } else if (gearCompareEl) {
      gearCompareEl.remove();
    }
    gearCompareEl = null;
    gearCompareHtmlCache = '';
  }

  function gearCompareEnsureEl() {
    if (gearCompareEl && gearCompareLayerEl && gearCompareEl.isConnected && gearCompareLayerEl.isConnected) return gearCompareEl;
    if (!document.body) return null;
    gearCompareHide();
    // 与原生 React portal 一致：外层 .game.item-overlay-theme 只提供主题变量，
    // 内层 .panel.item-popup.item-tooltip 才有浮窗尺寸。合并到同一节点会被 .game 撑满整屏高度。
    gearCompareLayerEl = document.createElement('div');
    gearCompareLayerEl.className = 'game item-overlay-theme tianji-worn-layer';
    gearCompareEl = document.createElement('div');
    // 复用游戏原生 item-popup/item-card 样式，视觉与原生物品浮窗一致。
    gearCompareEl.className = 'panel item-popup item-tooltip tianji-worn-tooltip';
    gearCompareEl.setAttribute('role', 'tooltip');
    gearCompareEl.setAttribute('aria-label', '佩戴中的装备');
    gearCompareEl.setAttribute('data-tianji-worn', '1');
    gearCompareEl.style.display = 'none';
    gearCompareLayerEl.appendChild(gearCompareEl);
    document.body.appendChild(gearCompareLayerEl);
    gearCompareHtmlCache = '';
    return gearCompareEl;
  }

  function gearComparePlace(panel) {
    if (!panel || panel.style.display === 'none') return;
    const margin = 8;
    const gap = 10;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const rect = panel.getBoundingClientRect();
    if (!vw || !vh || !rect.width || !rect.height) return;
    const maxTop = Math.max(margin, vh - rect.height - margin);
    const clampTop = (top) => Math.max(margin, Math.min(top, maxTop));
    const tip = document.querySelector('.item-popup.item-tooltip:not(.tianji-worn-tooltip)');
    const tipRect = tip && tip.isConnected ? tip.getBoundingClientRect() : null;
    const hasArea = (box) => box && box.width > 0 && box.height > 0;
    const overlapArea = (left, top, box) => {
      if (!hasArea(box)) return 0;
      const width = Math.max(0, Math.min(left + rect.width, box.right) - Math.max(left, box.left));
      const height = Math.max(0, Math.min(top + rect.height, box.bottom) - Math.max(top, box.top));
      return width * height;
    };
    // 天机阁自己的悬浮按钮位于最高层级；把它也作为避让目标，避免遮住附窗里的数值。
    const obstacles = [];
    const floatButton = host && host.shadowRoot ? host.shadowRoot.querySelector('#open-site') : null;
    if (floatButton) {
      const floatRect = floatButton.getBoundingClientRect();
      if (hasArea(floatRect)) obstacles.push(floatRect);
    }
    const candidates = [];
    if (hasArea(tipRect)) {
      candidates.push(
        { left: tipRect.right + gap, top: tipRect.top },
        { left: tipRect.left - rect.width - gap, top: tipRect.top },
      );
      if (tipRect.bottom + gap + rect.height <= vh - margin) {
        candidates.push({ left: tipRect.left, top: tipRect.bottom + gap });
      }
      if (tipRect.top - gap - rect.height >= margin) {
        candidates.push({ left: tipRect.left, top: tipRect.top - gap - rect.height });
      }
      // 宽屏优先贴在原生浮窗左右；放不下时退到视口两侧，尽量少遮住原生说明。
      candidates.push(
        { left: vw - margin - rect.width, top: tipRect.top },
        { left: margin, top: tipRect.top },
      );
    }
    if (gearCompareHoverEl && gearCompareHoverEl.isConnected) {
      const slotRect = gearCompareHoverEl.getBoundingClientRect();
      candidates.push(
        { left: slotRect.right + gap, top: slotRect.top },
        { left: slotRect.left - rect.width - gap, top: slotRect.top },
        { left: slotRect.right + gap, top: slotRect.bottom - rect.height },
      );
    }
    candidates.push({ left: margin, top: margin });
    let chosen = null;
    let bestScore = Infinity;
    candidates.forEach((option, index) => {
      const top = clampTop(option.top);
      if (option.left < margin || option.left + rect.width > vw - margin || top + rect.height > vh - margin + 1) return;
      let overlap = overlapArea(option.left, top, tipRect);
      obstacles.forEach((box) => { overlap += overlapArea(option.left, top, box); });
      const score = overlap * 100 + index * 0.01;
      if (score < bestScore) {
        bestScore = score;
        chosen = { left: option.left, top };
      }
    });
    if (!chosen) {
      const primary = candidates[0] || { left: margin, top: margin };
      chosen = {
        left: Math.max(margin, Math.min(primary.left, vw - rect.width - margin)),
        top: clampTop(primary.top),
      };
    }
    panel.style.left = `${Math.round(chosen.left)}px`;
    panel.style.top = `${Math.round(chosen.top)}px`;
  }

  function gearCompareTick() {
    if (!notifySettings.wornTooltip) {
      if (gearCompareEl) gearCompareHide();
      return;
    }
    if (!gearCompareHoverEl || !gearCompareHoverEl.isConnected) {
      if (gearCompareEl) gearCompareHide();
      return;
    }
    const code = gearCompareHoverEl.getAttribute('data-item-id') || '';
    const save = state.save;
    if (!code || !save || typeof save !== 'object' || !save.battleEquipment || typeof save.battleEquipment !== 'object') {
      gearCompareHide();
      return;
    }
    const candidate = gearResolveItem(code, save);
    if (!candidate) {
      gearCompareHide();
      return;
    }
    const rawEquipped = save.battleEquipment[candidate.slot];
    const equippedCode = typeof rawEquipped === 'string' && rawEquipped ? rawEquipped : '';
    const equipped = equippedCode ? gearResolveItem(equippedCode, save) : null;
    // 该部位没有可识别的佩戴装备时不显示附加窗口；只展示真实佩戴中的装备。
    if (!equipped || equipped.slot !== candidate.slot) {
      gearCompareHide();
      return;
    }
    // 始终跟随仓库物品的原生浮窗：原生浮窗因滚轮、失焦或游戏状态隐藏时，附加浮窗同步隐藏。
    const nativeTip = document.querySelector('.item-popup.item-tooltip:not(.tianji-worn-tooltip)');
    if (!nativeTip || !nativeTip.isConnected) {
      gearCompareHide();
      return;
    }

    vaultEnsureStyle();
    const panel = gearCompareEnsureEl();
    if (!panel) return;
    const html = gearWornRender(equipped, save);
    if (html !== gearCompareHtmlCache) {
      panel.innerHTML = html;
      gearCompareHtmlCache = html;
    }
    panel.style.display = 'block';
    gearComparePlace(panel);
  }

  // ── Market price sorting & restorative pill cost-effectiveness ──────────
  // 回血回蓝的基础恢复量来自当前客户端物品库；品质变体按客户端品质倍率放大。
  const MARKET_PILL_RESTORE = {
    red_reishi_health_pill: { health: 100, mana: 0 },
    red_reishi_health_pill_degraded: { health: 50, mana: 0 },
    red_reishi_mana_pill: { health: 0, mana: 55 },
    red_reishi_mana_pill_degraded: { health: 0, mana: 27.5 },
    foundation_health_pill: { health: 150, mana: 0 },
    foundation_health_pill_degraded: { health: 75, mana: 0 },
    spirit_gathering_pill: { health: 0, mana: 80 },
    spirit_gathering_pill_degraded: { health: 0, mana: 40 },
    golden_core_health_pill: { health: 190, mana: 0 },
    golden_core_health_pill_degraded: { health: 95, mana: 0 },
    golden_core_mana_pill: { health: 0, mana: 125 },
    golden_core_mana_pill_degraded: { health: 0, mana: 62.5 },
    health_pill: { health: 40, mana: 0 },
    health_pill_degraded: { health: 20, mana: 0 },
    mana_pill: { health: 0, mana: 30 },
    mana_pill_degraded: { health: 0, mana: 15 },
  };
  // 修为丹单颗固定修为；劣丹的修为不折半，品质变体仍按同一品质倍率放大。
  const MARKET_CULTIVATION_PILL_BASE = {
    qi_pill: 10,
    qi_pill_degraded: 10,
    essence_pill: 30,
    essence_pill_degraded: 30,
    ningyuan_pill: 90,
    ningyuan_pill_degraded: 90,
    yangying_pill: 270,
    yangying_pill_degraded: 270,
  };
  const MARKET_PILL_QUALITY_MULTIPLIER = { ordinary: 1, uncommon: 1.2, rare: 1.5, epic: 2, legendary: 3 };
  const MARKET_SORT_COLUMNS = {
    buy: { label: '买入价', index: 0 },
    sell: { label: '卖出价', index: 1 },
  };
  const marketSortState = {
    key: '',
    dir: '',
    lastSignature: '',
    lastFirst: null,
    domActive: false,
    noteEl: null,
    defaultNote: '',
  };

  /** 读取当前行展示的买入价/卖出价；「无买单」「无卖单」等没有数字报价时返回 null。 */
  function marketPriceOf(row, key) {
    const column = MARKET_SORT_COLUMNS[key];
    if (!column || !row) return null;
    const pills = row.querySelectorAll(':scope > .exchange-pill');
    const pill = pills[column.index];
    const priceEl = pill ? pill.querySelector('.exchange-price') : null;
    if (!priceEl) return null;
    const raw = (priceEl.textContent || '').replace(/[,\s，]/g, '');
    if (!/^\d+(?:\.\d+)?$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }

  function marketPillInfo(itemId) {
    const match = /^(.+?)(?:_q_(uncommon|rare|epic|legendary))?$/.exec(itemId || '');
    if (!match) return null;
    const baseId = match[1];
    const quality = match[2] || 'ordinary';
    const factor = MARKET_PILL_QUALITY_MULTIPLIER[quality] || 1;
    const cultivation = Number(MARKET_CULTIVATION_PILL_BASE[baseId]) || 0;
    if (cultivation > 0) return { kind: 'cultivation', label: '修为', amount: cultivation * factor };
    const restore = MARKET_PILL_RESTORE[baseId];
    if (!restore) return null;
    const health = (Number(restore.health) || 0) * factor;
    const mana = (Number(restore.mana) || 0) * factor;
    if (health > 0) return { kind: 'health', label: '气血', amount: health };
    if (mana > 0) return { kind: 'mana', label: '灵力', amount: mana };
    return null;
  }

  function marketCostNumber(value) {
    if (!Number.isFinite(value) || value <= 0) return '';
    const digits = value >= 0.1 ? 2 : value >= 0.01 ? 3 : 4;
    return gearNumber(value, digits);
  }

  /** 在回灵/回春/修为丹（含各品质与劣丹）名字后追加：买入价 ÷ 单颗恢复量或修为。 */
  function marketDecoratePills(win) {
    win.querySelectorAll('.exchange-row.market-product').forEach((row) => {
      const holder = row.querySelector('.exchange-name strong');
      // 不向 React 管理的 strong 子节点里插 DOM：用属性 + ::after 展示，行重绘文字时也不会丢后缀。
      const legacy = holder ? holder.querySelector(':scope > .tianji-market-cp') : null;
      if (legacy) legacy.remove();
      const info = marketPillInfo(row.dataset.itemId);
      let text = '';
      let title = '';
      if (info) {
        const price = marketPriceOf(row, 'buy');
        const perPoint = price != null ? price / info.amount : 0;
        const cost = marketCostNumber(perPoint);
        if (cost) {
          text = `${cost}灵石/点${info.label}`;
          const gainText = info.kind === 'cultivation' ? `增加${info.label}` : `恢复${info.label}`;
          title = `买入价 ${gearNumber(price, 2)} 灵石 ÷ 单颗${gainText} ${gearNumber(info.amount, 2)} = ${cost} 灵石/点${info.label}`;
        }
      }
      if (!holder) return;
      if (!text) {
        if (holder.hasAttribute('data-tianji-market-cp')) holder.removeAttribute('data-tianji-market-cp');
        if (holder.hasAttribute('title')) holder.removeAttribute('title');
        return;
      }
      if (holder.getAttribute('data-tianji-market-cp') !== text) holder.setAttribute('data-tianji-market-cp', text);
      if (holder.getAttribute('title') !== title) holder.setAttribute('title', title);
    });
  }

  function marketSortEnsureHeaders(columns) {
    ['buy', 'sell'].forEach((key) => {
      const def = MARKET_SORT_COLUMNS[key];
      const head = columns.children[def.index + 1];
      if (!head) return;
      let asc = head.querySelector('button.tianji-market-sort-arrow[data-tianji-market-dir="asc"]');
      let desc = head.querySelector('button.tianji-market-sort-arrow[data-tianji-market-dir="desc"]');
      if (!asc || !desc) {
        head.querySelectorAll('button.tianji-market-sort-arrow').forEach((button) => button.remove());
        [['asc', '↑', '从低到高'], ['desc', '↓', '从高到低']].forEach(([dir, arrow, direction]) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'tianji-market-sort-arrow';
          button.setAttribute('data-tianji-market-sort', key);
          button.setAttribute('data-tianji-market-dir', dir);
          button.setAttribute('aria-label', `按${def.label}${direction}排序`);
          button.setAttribute('aria-pressed', 'false');
          button.title = `按${def.label}${direction}排序（再次点击恢复默认）`;
          button.textContent = arrow;
          head.appendChild(button);
        });
        asc = head.querySelector('button.tianji-market-sort-arrow[data-tianji-market-dir="asc"]');
        desc = head.querySelector('button.tianji-market-sort-arrow[data-tianji-market-dir="desc"]');
      }
      const activeKey = marketSortState.key === key && marketSortState.dir;
      asc.classList.toggle('is-active', activeKey === 'asc');
      desc.classList.toggle('is-active', activeKey === 'desc');
      asc.setAttribute('aria-pressed', activeKey === 'asc' ? 'true' : 'false');
      desc.setAttribute('aria-pressed', activeKey === 'desc' ? 'true' : 'false');
      head.setAttribute('aria-sort', activeKey === 'asc' ? 'ascending' : activeKey === 'desc' ? 'descending' : 'none');
    });
  }

  function marketSortUpdateNote(win) {
    const note = win.querySelector('.exchange-sort-note');
    if (marketSortState.key) {
      if (!note) return;
      if (marketSortState.noteEl !== note) {
        marketSortState.noteEl = note;
        marketSortState.defaultNote = note.textContent || '';
      }
      const def = MARKET_SORT_COLUMNS[marketSortState.key];
      const direction = marketSortState.dir === 'asc' ? '从低到高' : '从高到低';
      const want = `按${def.label}${direction}排序（再次点击箭头恢复默认）`;
      if (note.textContent !== want) note.textContent = want;
    } else if (marketSortState.noteEl) {
      if (marketSortState.noteEl.isConnected && marketSortState.defaultNote && marketSortState.noteEl.textContent !== marketSortState.defaultNote) {
        marketSortState.noteEl.textContent = marketSortState.defaultNote;
      }
      marketSortState.noteEl = null;
      marketSortState.defaultNote = '';
    }
  }

  function marketSortResetDom(results) {
    if (!results) return;
    results.classList.remove('tianji-market-sorted');
    results.style.removeProperty('display');
    results.style.removeProperty('flex-direction');
    results.querySelectorAll(':scope > .exchange-row.market-product').forEach((row) => row.style.removeProperty('order'));
  }

  /**
   * 只调整 CSS order，不移动 React 管理的 DOM 节点；无报价的行无论升降序都排在最后，
   * 相同价格保持游戏默认顺序。React 重绘列表后由定时 tick 自动补回排序。
   */
  function marketSortTick() {
    const win = document.querySelector('.market-window');
    if (!win) return;
    const columns = win.querySelector('.exchange-columns');
    const results = win.querySelector('.exchange-results');
    if (!columns || !results) return;
    vaultEnsureStyle();
    marketSortEnsureHeaders(columns);
    marketDecoratePills(win);

    const state = marketSortState;
    const rows = Array.from(results.querySelectorAll(':scope > .exchange-row.market-product'));
    if (!state.key || !rows.length) {
      if (state.domActive) {
        marketSortResetDom(results);
        state.domActive = false;
      }
      state.lastSignature = '';
      state.lastFirst = null;
      marketSortUpdateNote(win);
      return;
    }

    const prices = rows.map((row) => marketPriceOf(row, state.key));
    const signature = `${state.key}:${state.dir}|${rows.map((row, index) => `${row.dataset.itemId}=${prices[index]}`).join(';')}`;
    if (state.domActive && state.lastSignature === signature && state.lastFirst === rows[0] && results.classList.contains('tianji-market-sorted')) {
      marketSortUpdateNote(win);
      return;
    }

    const sign = state.dir === 'asc' ? 1 : -1;
    const ordered = rows.map((row, index) => ({ row, index, price: prices[index] }));
    ordered.sort((a, b) => {
      const aMissing = a.price == null;
      const bMissing = b.price == null;
      if (aMissing || bMissing) {
        if (aMissing && bMissing) return a.index - b.index;
        return aMissing ? 1 : -1;
      }
      if (a.price !== b.price) return (a.price - b.price) * sign;
      return a.index - b.index;
    });
    results.classList.add('tianji-market-sorted');
    ordered.forEach((entry, rank) => { entry.row.style.order = String(rank + 1); });
    state.lastSignature = signature;
    state.lastFirst = rows[0];
    state.domActive = true;
    marketSortUpdateNote(win);
  }

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button.tianji-market-sort-arrow') : null;
    if (!target) return;
    const key = target.getAttribute('data-tianji-market-sort');
    const dir = target.getAttribute('data-tianji-market-dir');
    if (!MARKET_SORT_COLUMNS[key] || (dir !== 'asc' && dir !== 'desc')) return;
    event.preventDefault();
    event.stopPropagation();
    if (marketSortState.key === key && marketSortState.dir === dir) {
      marketSortState.key = '';
      marketSortState.dir = '';
    } else {
      marketSortState.key = key;
      marketSortState.dir = dir;
    }
    marketSortTick();
  }, true);

  // ── 舆图：队友坐标 ─────────────────────────────────────────────
  // 队友位置来自客户端已经下发的同屏 enter / move 运动帧；按客户端
  // world.poseAt 的同一插值方式计算当前位置，不额外发包请求。
  const TEAM_MAP_BASE_SIZE = 1024;
  const TEAM_MAP_MARKER_COLORS = ['#63c7ff', '#ff8a70', '#8ed977', '#d7a0ff'];
  const teamMapView = {
    positions: new Map(),
    watch: new Map(),
    layer: null,
    panel: null,
    lastLayerHtml: '',
    lastPanelHtml: '',
  };

  function teamMapReset() {
    teamMapView.positions.clear();
    teamMapView.watch.clear();
    teamMapView.layer = null;
    teamMapView.panel = null;
    teamMapView.lastLayerHtml = '';
    teamMapView.lastPanelHtml = '';
  }

  function teamMapNow() {
    return Date.now();
  }

  /** 与客户端 island-chores 的 motion poseAt 相同：按速度沿 waypoints 插值。 */
  function teamMapPoseAt(motion, time) {
    if (!motion || typeof motion !== 'object') return null;
    let x = Number(motion.x);
    let y = Number(motion.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const waypoints = Array.isArray(motion.waypoints) ? motion.waypoints : [];
    const speed = Number(motion.speed) || 0;
    if (!waypoints.length || speed <= 0) return { x, y, moving: false };
    let remaining = Math.max(0, (Number(time) - (Number(motion.startAt) || 0)) / 1000 * speed);
    for (let index = 0; index + 1 < waypoints.length; index += 2) {
      const tx = Number(waypoints[index]);
      const ty = Number(waypoints[index + 1]);
      if (!Number.isFinite(tx) || !Number.isFinite(ty)) break;
      const dx = tx - x;
      const dy = ty - y;
      const length = Math.sqrt(dx * dx + dy * dy);
      if (length > 0) {
        if (remaining < length) {
          const ratio = remaining / length;
          return { x: x + dx * ratio, y: y + dy * ratio, moving: true };
        }
        remaining -= length;
      }
      x = tx;
      y = ty;
    }
    return { x, y, moving: false };
  }

  /** 记录刚收到位置或离开同屏时的最后已知点；实时位置由 tick 直接对最新 motion 求值。 */
  function teamMapRememberEntity(entry, live) {
    if (!entry || !entry.motion || typeof entry.name !== 'string' || !entry.name) return;
    const pose = teamMapPoseAt(entry.motion, teamMapNow());
    if (!pose) return;
    teamMapView.positions.set(entry.name, {
      id: entry.id,
      x: pose.x,
      y: pose.y,
      at: Date.now(),
      live: live === true,
    });
  }

  function teamMapMembers() {
    const party = teamTracker.party;
    if (!teamTracker.partyLoaded || !party || !Array.isArray(party.members)) return [];
    return party.members
      .filter((member) => member && typeof member.name === 'string' && teamTracker.teammateNames.has(member.name))
      .map((member) => ({ name: member.name, online: member.online !== false, primary: member.primary || '' }));
  }

  function teamMapMemberStates(now) {
    const members = teamMapMembers();
    if (!members.length) return [];
    const live = new Map();
    for (const entry of teamTracker.entities.values()) {
      if (!entry || !entry.motion || !entry.name || !teamTracker.teammateNames.has(entry.name)) continue;
      const previous = live.get(entry.name);
      if (!previous || teamNewerMotion(previous.motion, entry.motion) === entry.motion) live.set(entry.name, entry);
    }
    return members.map((member, index) => {
      const state = {
        name: member.name,
        primary: member.primary,
        online: member.online,
        color: TEAM_MAP_MARKER_COLORS[index % TEAM_MAP_MARKER_COLORS.length],
        status: 'unknown',
        x: null,
        y: null,
        at: 0,
      };
      if (!member.online) {
        state.status = 'offline';
        return state;
      }
      const entry = live.get(member.name);
      const pose = entry ? teamMapPoseAt(entry.motion, now) : null;
      if (pose) {
        state.status = 'live';
        state.x = pose.x;
        state.y = pose.y;
        return state;
      }
      const seen = teamMapView.positions.get(member.name);
      if (seen && Number.isFinite(seen.x) && Number.isFinite(seen.y)) {
        state.status = 'last';
        state.x = seen.x;
        state.y = seen.y;
        state.at = seen.at;
      }
      return state;
    });
  }

  function teamMapCoord(x, y) {
    return `(${Math.round(x)}, ${Math.round(y)})`;
  }

  /**
   * 队友离线通知：每名队友从首次加入队伍 / 上次实时坐标起计时；超过设置分钟数仍无实时坐标
   * （live）时发送一次 Windows 通知。重新获得坐标后解除标记，下次再超时会重新提醒。
   */
  function notifyCheckTeammateOffline(now) {
    const states = teamMapMemberStates(now);
    const names = new Set();
    const timeoutMs = Math.max(1, Number(notifySettings.teammateOfflineMinutes) || 10) * 60000;
    for (const state of states) {
      names.add(state.name);
      let watch = teamMapView.watch.get(state.name);
      if (!watch) {
        watch = { since: now, lastCoordAt: 0, notified: false };
        teamMapView.watch.set(state.name, watch);
      }
      const cached = teamMapView.positions.get(state.name);
      if (state.status === 'live') {
        watch.since = now;
        watch.lastCoordAt = now;
        watch.notified = false;
        continue;
      }
      if (cached && Number.isFinite(cached.at)) watch.lastCoordAt = Math.max(watch.lastCoordAt, cached.at);
      if (!notifySettings.teammateOffline || watch.notified) continue;
      const sinceCoord = watch.lastCoordAt || watch.since;
      if (now - sinceCoord < timeoutMs) continue;
      const minutes = Number(notifySettings.teammateOfflineMinutes) || 10;
      const last = cached && Number.isFinite(cached.x) && Number.isFinite(cached.y)
        ? `最后已知坐标 ${teamMapCoord(cached.x, cached.y)}。`
        : '尚未获取到过坐标。';
      const sent = notifySend(
        '天机阁 · 队友离线',
        `队友「${state.name}」已超过 ${minutes} 分钟没有获取到坐标，可能已离线。${last}`,
        `teammate-offline-${state.name}`,
      );
      if (sent) watch.notified = true;
    }
    for (const name of teamMapView.watch.keys()) {
      if (!names.has(name)) teamMapView.watch.delete(name);
    }
  }

  function teamMapAge(at) {
    const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000));
    if (seconds < 3) return '刚刚';
    if (seconds < 60) return `${seconds}秒前`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}分钟前`;
    return `${Math.floor(seconds / 3600)}小时前`;
  }

  function teamMapClearDom() {
    if (teamMapView.layer && teamMapView.layer.isConnected) teamMapView.layer.remove();
    if (teamMapView.panel && teamMapView.panel.isConnected) teamMapView.panel.remove();
    teamMapView.layer = null;
    teamMapView.panel = null;
    teamMapView.lastLayerHtml = '';
    teamMapView.lastPanelHtml = '';
  }

  function teamMapTick() {
    const win = document.querySelector('.world-map-window');
    if (!win) {
      if (teamMapView.layer || teamMapView.panel) teamMapClearDom();
      return;
    }
    const stage = win.querySelector('.world-map-stage');
    const surface = win.querySelector('.world-map-surface');
    if (!stage || !surface) return;
    const worldOverview = !surface.classList.contains('local-map-surface');
    for (const name of teamMapView.positions.keys()) {
      if (!teamTracker.teammateNames.has(name)) teamMapView.positions.delete(name);
    }
    const now = teamMapNow();
    const states = worldOverview ? teamMapMemberStates(now) : [];
    if (!states.length) {
      if (teamMapView.layer || teamMapView.panel) teamMapClearDom();
      return;
    }
    vaultEnsureStyle();
    const zoom = surface.getBoundingClientRect().width / TEAM_MAP_BASE_SIZE;
    if (!Number.isFinite(zoom) || zoom <= 0) return;

    let layer = teamMapView.layer;
    if (!layer || !layer.isConnected || layer.parentElement !== surface) {
      layer = surface.querySelector(':scope > .tianji-map-team-layer');
      if (!layer) {
        layer = document.createElement('div');
        layer.className = 'tianji-map-team-layer';
        surface.appendChild(layer);
      }
      teamMapView.layer = layer;
      teamMapView.lastLayerHtml = '';
    }
    let markers = '';
    for (const state of states) {
      if ((state.status !== 'live' && state.status !== 'last') || !Number.isFinite(state.x) || !Number.isFinite(state.y)) continue;
      const left = ((state.x + 0.5) * zoom).toFixed(2);
      const top = ((state.y + 0.5) * zoom).toFixed(2);
      const name = gearEscapeHtml(state.name);
      const coord = teamMapCoord(state.x, state.y);
      const initial = gearEscapeHtml(Array.from(state.name.trim())[0] || '队');
      const title = `${name} ${coord}${state.status === 'last' ? ' · 上次位置' : ''}`;
      markers += `<span class="tianji-map-mate-marker is-${state.status}" data-tianji-map-mate="${name}" data-tianji-map-x="${Math.round(state.x)}" data-tianji-map-y="${Math.round(state.y)}" style="left:${left}px;top:${top}px;--mate-color:${state.color}" title="${title}"><span class="tianji-map-mate-dot">${initial}</span></span>`;
    }
    if (teamMapView.lastLayerHtml !== markers) {
      layer.innerHTML = markers;
      teamMapView.lastLayerHtml = markers;
    }

    let panel = teamMapView.panel;
    if (!panel || !panel.isConnected || panel.parentElement !== stage) {
      panel = stage.querySelector(':scope > .tianji-map-team-panel');
      if (!panel) {
        panel = document.createElement('div');
        panel.className = 'tianji-map-team-panel';
        panel.setAttribute('role', 'region');
        panel.setAttribute('aria-label', '队友坐标');
        stage.appendChild(panel);
      }
      teamMapView.panel = panel;
      teamMapView.lastPanelHtml = '';
    }
    let rows = '';
    for (const state of states) {
      let position = '坐标未获取';
      if (state.status === 'live') position = teamMapCoord(state.x, state.y);
      else if (state.status === 'last') position = `上次 ${teamMapCoord(state.x, state.y)} · ${teamMapAge(state.at)}`;
      else if (state.status === 'offline') position = '离线';
      const name = gearEscapeHtml(state.name);
      rows += `<li class="tianji-map-team-row is-${state.status}" data-tianji-map-member="${name}" data-tianji-map-status="${state.status}" style="--mate-color:${state.color}"><span class="tianji-map-team-dot"></span><span class="tianji-map-team-name">${name}</span><span class="tianji-map-team-pos">${position}</span></li>`;
    }
    const html = `<div class="tianji-map-team-title">队友坐标</div><ul class="tianji-map-team-list">${rows}</ul>`;
    if (teamMapView.lastPanelHtml !== html) {
      panel.innerHTML = html;
      teamMapView.lastPanelHtml = html;
    }
  }

  function teamMapDebug() {
    const now = teamMapNow();
    return {
      serverNow: now,
      mapOpen: !!document.querySelector('.world-map-window'),
      members: teamMapMemberStates(now).map((state) => ({
        ...state,
        ageSeconds: state.at ? Math.max(0, Math.floor((Date.now() - state.at) / 1000)) : null,
      })),
      offlineWatch: Array.from(teamMapView.watch.entries()).map(([name, watch]) => ({
        name,
        since: watch.since,
        lastCoordAt: watch.lastCoordAt,
        missingSeconds: Math.max(0, Math.floor((now - (watch.lastCoordAt || watch.since)) / 1000)),
        notified: watch.notified,
      })),
      markers: teamMapView.layer ? teamMapView.layer.querySelectorAll('.tianji-map-mate-marker').length : 0,
      panelText: teamMapView.panel ? teamMapView.panel.innerText : '',
    };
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

  // 动作栏剩余时间：250ms 刷新一次；标签页切回来时立即补算。
  setInterval(scanGameBonuses, 2500);
  setInterval(etaRender, 250);
  setInterval(etaSkillRender, 300);
  setInterval(notifyEnsureTab, 800);
  setInterval(notifyCheckEvents, 2000);
  setInterval(checkCelebrations, 30000);
  setInterval(vaultTick, 800);
  setInterval(bestiaryTick, 500);
  setInterval(vaultTooltipTick, 400);
  setInterval(gearCompareTick, 180);
  setInterval(marketSortTick, 300);
  setInterval(teamMapTick, 250);
  setInterval(teamTelemetryTick, 1000);
  if (gmWatch) {
    gmWatch(GAME_DATA_REQUEST_KEY, (_name, _oldValue, newValue, remote) => {
      if (remote && newValue) void ensureGameData(true);
    });
  }
  window.setTimeout(() => { void ensureGameData(false); }, 1200);
  void restoreCachedMarketQuotes();
  vaultLoadPrices();
  setTimeout(() => void checkCelebrations(), 4000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) etaRender();
  });

  // Debug API.
  window.__TIANJI__ = {
    state,
    buildPayload,
    ingest: onFrame,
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
        teammates: Array.from(teamTracker.teammateNames),
        party: teamTracker.party,
        partyLoaded: teamTracker.partyLoaded,
        entities: teamTracker.entities.size,
        known: Array.from(teamTracker.entities.values()).map((entry) => ({
          id: entry.id,
          name: entry.name,
        })),
      };
    },
    get mapTeam() {
      return teamMapDebug();
    },
    get teamHistory() {
      return teamTelemetryDebug();
    },
    get marketCache() {
      return {
        marketQuotesAt: state.marketQuotesAt,
        marketCachedAt: state.marketCachedAt,
        marketMessages: state.marketMessages,
        marketAt: state.marketAt,
        quoteAgeMs: state.marketQuotesAt ? Date.now() - state.marketQuotesAt : null,
        stale: marketQuotesStale(),
        cachedOnly: !!(state.marketCachedAt && state.marketCachedAt === state.marketQuotesAt),
        itemCount: state.marketItems.size,
      };
    },
    get bossReminders() {
      const now = notifyBossClockNow(Date.now());
      return {
        enabled: !!notifySettings.boss,
        minutes: notifySettings.bossMinutes,
        selectedAll: notifySettings.bossIds === null,
        selected: Array.isArray(notifySettings.bossIds) ? notifySettings.bossIds.slice() : null,
        now,
        grounds: dynamicBossData.grounds.map((ground) => {
          const event = bossReminderEvent(ground, now);
          return {
            id: ground.id,
            bossName: ground.bossName,
            groundName: ground.groundName,
            selected: notifyBossSelected(ground),
            startsAt: event ? event.startsAt : null,
            endsAt: event ? event.endsAt : null,
            active: event ? event.active : false,
            notifiedAt: bossNotified[ground.id] ?? null,
          };
        }),
      };
    },
  };
  try {
    page.__TIANJI__ = window.__TIANJI__;
  } catch (e) {}
})();
