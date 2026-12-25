# Agent 开发指南

> 面向在本仓库内工作的编码智能体。先读本文件，再按需读 [README.md](README.md) 了解产品功能与用户操作。
> 文档与代码冲突时，以当前代码和可复现行为为准。

当前基线（以 `src/version.ts` 和用户脚本头为准）：

- 站点版本：`0.3.17`
- 用户脚本版本：`0.8.48`
- 桥接协议：`1`

## 1. 先做这三件事

1. 读本文件，以及你要改的那部分代码；涉及游戏数据/计算时同时读 `README.md` 的「数据与计算说明」。
2. 运行一次 `npm run check`，确认起始状态。
3. 改完后必须运行 `npm run check && npm run build`。改到用户脚本、游戏 DOM 或通知时，还必须到真实页面回归（见第 11 节），构建通过不代表功能可用。

## 2. 项目是什么

- 一个**纯静态、本地优先**的 React 18 + TypeScript + Vite 4 单页应用，无后端、无账号、无统计。
- 一个**单文件用户脚本** `public/xxidle-tianji.user.js`。它同时注入游戏页和本站页：
  - 游戏页：只读旁路捕获游戏 WebSocket 帧并写入 GM 存储；队伍追踪只记录队友列表与实体的进入、移动、离开，供舆图队友坐标、离线提醒和队伍近1小时战斗统计使用，不改写原帧或玩家显示设置。同时注入动作计时、百艺预计、通知设置、仓库排序、悬浮市场价、坊市排序与丹药性价比、舆图队友坐标等 UI。
  - 本站页：作为桥，让站点通过页面事件读取 GM 存储中的快照、写入刷新请求。
- 游戏静态数据（物品、商人价、工作/配方、灵田、妖兽定义、百艺、经验表）在游戏页由用户脚本从当前数据模块导出按结构识别，写入 GM 键 `tianji-game-data-v1`；天机阁在 `src/data/runtimeGameData.ts` 启动时读取 localStorage/GM 缓存并交给 `real.ts` 构建。2026-12-24 游戏拆分 chunk 后，`island-chores-*.js` 只剩工作逻辑函数，数据移到 `/assets/src-*.js`；脚本优先导入 `src-*`，旧版本没有该 chunk 时回退 `island-chores`。仓库里的 `src/data/game-data.json` 只是无动态数据时的兜底快照；`monsters` 只供脚本妖兽志增强，不进入站点计算。
- 用户数据（角色、价格簿、历史快照、设置）只保存在浏览器 `localStorage`，用户脚本自己的设置保存在 GM/本机。
- 仓库里没有测试框架、lint 或 e2e；自动化检查只有类型检查和数据校验。

## 3. 硬性约束

违反以下约束通常会造成真实故障或用户数据问题。

1. **不要模拟或自动化游戏操作。** 用户脚本只读取页面已经收到的 WebSocket 帧；不得自动点击游戏 UI（包括坊市、仓库、收获记录等），也不得自动关闭或恢复游戏面板。行情缺失或过期时只提示用户手动打开游戏自己的「坊市」，再只读捕获客户端随后发出的帧。不要拦截、改写或伪造下发给游戏的帧，不要修改玩家显示设置，不要发送原始操作包或自动执行玩法动作。
2. **绝对不要再直接向服务器发送原始 `market` 包**（`{t:'market', cmd:...}` 或 `market view`），也不要自动点击游戏按钮。新版服务器会因原始包断开游戏 WebSocket；行情缺失时只提示用户手动打开坊市，由客户端自己发合法请求。这是已修复的线上掉线事故，不能回退。
3. **网页端通知保持在游戏内「设置」的注入页签里。** 不要在站点设置中新增通知配置；主要使用浏览器 `Notification`（Windows 站点通知），`GM_notification` 只是浏览器不支持时的兜底。这是用户明确要求。
4. **不要增加后端或把数据上传到第三方。** 任何新的网络请求都要先说明用途并尽量放在用户脚本内；现有例外只有游戏自己的 `/api/jade/celebrations`（使用页面会话 token）、读取站点的 `item-prices.json`，以及为同步静态游戏数据用 `GM_xmlhttpRequest` 只读获取 `https://xxidle.com/` HTML 并在游戏页 `import()` 当前数据模块（`src-*.js`，旧版本 `island-chores`）。
5. **价格语义不能互换。**
   - `marketItem.buy` = 卖方最低价（market ask，你买入要付的价格）。
   - `marketItem.sell` = 买方最高价（market bid，你卖出的税前毛收入）。
   - `trade` = 最近 7 日成交中位数；`custom` = 手动价。
   - 界面文案和计算都按这一约定；修改前先确认两端一致。
6. **品质配方不能只保留普通品质。** 必须保留 `ordinaryOnly`、`fuel`、`ordinaryInputs`、`qualityCount`、`grade` 的规则，详见第 7 节。制作页退回「只有普通配方」是已经修过的回归。
7. **不要用静态数据覆盖用户导入/手动维护的数据。** 普通/低品质静态价只作缺失行情兜底；用户导入的价格优先级更高。
8. **持久化数据结构变化必须升 `persist.version` 并写 `migrate`。** 不要为了方便重置用户角色、价格簿、收藏或设置；不要自动清除用户数据。
9. **版本号独立维护，脚本三处版本要一致。** 只在真正改动对应发版物时升级，不能只改其中一处。
10. **不要编辑 `dist/`、`node_modules/` 或 `.idea/`。** `dist/` 与 `node_modules/` 是生成物/依赖。
11. **界面、提示和文档用中文。** 代码标识符可按现有风格使用英文；不要随手翻译已有术语（坊市、灵石、百艺等）。
12. **只在用户要求时执行 git commit**；提交信息用中文简述改动。

## 4. 命令

```bash
npm install
npm run dev             # http://127.0.0.1:5173，端口占用时 Vite 会自动换端口
npm run typecheck       # tsc --noEmit，strict + noUnused*
npm run validate:data   # 数据数量、产物字段、脚本版本一致性
npm run check           # typecheck + validate:data（提交前必跑）
npm run build           # tsc + vite build，产物在 dist/
npm run preview         # http://127.0.0.1:4173
```

- 当前 `npm run check` 通过时输出：`数据校验通过：527 物品 / 292 制作工作`。
- 没有 `test`、`lint` 脚本；不要声称测试通过，只能描述实际运行了哪些命令和手工验证。
- 用户脚本**不会经过 Vite 构建**，也不在 `src` 里；改脚本后需要把脚本重新安装/更新到脚本管理器，并刷新游戏和站点标签页才能验证。

## 5. 两种运行形态

### 站点（`src/` → `dist/`）

- 入口 `src/main.tsx` → `src/App.tsx`（路由、导航、同步/导入弹窗挂载、脚本版本探测）。
- 页面按路由懒加载：`Overview`、`Market`、`Crafting`、`Gathering`、`Loadout`、`DataPage`。战斗页及其计算/数据已于 2026-12-23 删除，不要再恢复 `Combat` 页面或路由。
- Tailwind 负责样式；`src/components/ui.tsx` 放通用 UI 与价格设置。
- 状态在 `src/store/useStore.ts`（Zustand + persist，key `tianji-store-v1`，当前 version 10）；UI 临时状态在 `src/store/useUIStore.ts`。

### 用户脚本（`public/xxidle-tianji.user.js`）

- 单个 IIFE，从 `@run-at document-start` 开始注入；`@match` 覆盖游戏、线上站和本地站（`127.0.0.1` / `localhost`）。
- 文件很长，用注释分区定位：WebSocket capture、build payload、UI (shadow DOM)、动作剩余时间、通知设置、仓库排序/悬浮窗等。用搜索找函数，不要依赖行号。
- 游戏页使用 Shadow DOM 挂载悬浮按钮和设置面板；站点页只初始化桥接逻辑，不注入游戏 UI。
- 调试入口：`window.__TIANJI__`（以及游戏页的 `page.__TIANJI__`）暴露 `state`、`buildPayload`、`ingest`、`ingestMarketView`、`scanGameBonuses`、`market`、`marketCache`、`timer` 等，可在控制台排查。GM 中的快照 key 是 `tianji-snapshot-v1`，刷新请求 key 是 `tianji-refresh-request`。脚本没有自动点击坊市的入口。

## 6. 数据流

```
xxidle.com 游戏标签页
  ├─ 游戏 WebSocket 帧
  │    → onFrame：welcome / game / game_patch / sect_state / notice /
  │      chat_message / market_summary / market_depth / market_result ...
  │    → state.save / state.sect / state.marketItems ...
  └─ 用户脚本（游戏侧）
       → 行情缺失/过期时只显示提示，由用户手动打开「坊市」（禁止自动点击/发原始包）
       → 刷新后从 GM 快照恢复上次 marketItems 作为缓存
       → 定时/去抖写入 GM：tianji-snapshot-v1 = { at, payload }
       → 监听 GM：tianji-refresh-request（只提示，不点击）

天机阁站点标签页
  ├─ 用户脚本（站点侧）桥：
  │    tianji-sync-request {action:'probe'|'read', id} → 读取 GM 快照
  │    tianji-refresh-request → 写 GM 刷新请求
  │    回复事件：tianji-sync-response / tianji-refresh-response
  └─ React App：
       同步按钮 → 请求刷新 → probe/read 桥 → parseSnapshot()
       → useStore.importSnapshot() → localStorage tianji-store-v1
       → 各页面读取 profiles / prices / snapshots / settings
```

- 站点导入的数据格式由 `src/lib/importer.ts` 用 Zod 校验并规范化，最终必须仍是 `{ kind:'xxidle-tianji', version, character?, market? }` 结构。
- 用户脚本发送的 `character.skills` 是等级、`character.skillXp` 是原始累计经验；静态导入只给原始 `skills` 且任一值超过 241 时，站点会按经验表换算（见 `src/lib/skills.ts`）。
- 用户脚本的 `game_patch` 用 `mergeSave` 深度合并到 `state.save`；不要改成直接覆盖，否则会丢字段。
- 市场行情是**个人快照**，不是全服实时 API。价格历史来自本地导入快照。

## 7. 数据契约与不变量

### 7.1 原始数据

`src/data/game-data.json` 顶层至少包含：

| 字段 | 当前含义 |
| --- | --- |
| `items` | 527 个基础物品；含 `id/name/category/salePrice` 等 |
| `works` | 315 个工作；其中 `kind === 'crafting'` 的 292 个是制作工作，含 `durationMs/inputs/outputs/degradedOutputs/ordinaryOnly/ordinaryInputs/qualityCount/grade/fuel` 等 |
| `farms` | 8 种灵田 |
| `skills` | 17 项百艺 |
| `xpTable` | 241 级经验表 |

- `scripts/validate-data.mjs` 写死了当前数量并检查制作工作必须有 `outputs`、至少存在 `degradedOutputs`。数据更新后要同步改校验数字与 README，不要为了通过校验而造假数据。
- `src/data/real.ts` 是原始 JSON → 站点类型的唯一映射层；新增客户端分类/字段应在这里补。未映射分类会落到 `other`，未映射的 `kind` 可能不会进入工作列表。
- `src/data/seed.ts` 提供境界、17 项技能元数据、分类等；战斗页和静态 `MONSTERS` 已删除。
- `REAL_TASKS` 从非制作工作映射，`FARM_TASKS` = 8 个客户端灵田 + 2 个硬编码栏舍任务。灵田数据更新时会自动进采集页，栏舍仍需手工维护。

### 7.2 品质配方

- 客户端物品品质 ID 形如 `cloud_flower_q_rare`；品质顺序固定为 `ordinary / uncommon / rare / epic / legendary`（`src/lib/items.ts`）。
- 原始抽取数据只保留基础配方。制作页配方由 `real.ts` 的 `buildQualityVariants()` 还原；如果未来原始 JSON 明确带 `qualityVariants`，则优先使用它。
- 还原规则：
  - 只有普通品质的 work（带 `ordinaryOnly` 字段）不展开；
  - 非普通品质的材料改用 `_q_<品质>`，但 `fuel` 和 `ordinaryInputs` 中列出的材料保持普通；
  - `qualityCount` 指定数量的材料保持普通，其余为品质变体；
  - 产物改用 `_q_<品质>`；降级产物在 work 有 `grade` 时保持基础 ID，否则也按品质变体；
  - 配方 ID：普通用基础 work ID，其他品质为 `${work.id}_q_${quality}`。
- 当前数据：292 个制作工作，其中 79 个 `ordinaryOnly`，展开后 **1144 条配方**（292×5 − 79×4）。
- 品质物品 alias 由 `src/lib/catalog.ts` 的 `buildItemMap()` 从配方输入/输出自动补全；商人价优先取动态数据里的 `variantPrices[itemId]`（当前游戏品质变体不额外加价），没有动态数据时回退基础物品 `basePrice`，不再按品质 +10%。品质行情缺失时走该兜底价；导入对应品质行情后以行情为准。
- 修改品质逻辑必须同时检查制作页数量、筛选、成本计算、物品映射和品质行情。
- 配方名 `Recipe.name` 只保留基础名称：去掉开头表示技能动作的文字（熔炼/锻造/烹饪/炼制/制作/熬制/缝制/炼化/磨制/绘制/制/绘/拓/铸/抽 等，如「锻造玄冥药镰」→「玄冥药镰」）和品质前缀；`·材料` 后缀保留。以材料名开头的特殊配方（「以…炼…」「丹渣制灵肥」「粪肥制灵肥」）不改。品质保存在 `Recipe.quality`，界面用 `QUALITY_COLOR` 给配方名着色。制作页搜索框仍可用 `QUALITY_LABEL` 搜到品质词，品质筛选项保留标签。

### 7.3 价格与计算

- 价格记录在 `useStore.prices: Record<itemId, PricePoint>`；默认 `source` 为 `merchant` 时取自物品 `basePrice`，导入/手动来源优先级更高。
- 设置里的取价口径在 `settings.priceRules`：产出默认 `sell`、消耗默认 `buy`、制作材料默认 `buy`、缺失时默认回退 `merchant`。`settings.taxRate` 默认 3%，`fee` 默认 0。不要静默改动这些默认值；用户手动改过的值必须保留。
- 计算入口在 `src/lib/calc.ts`（`marketUnitPrice`、`recipeEconomics`、`taskEconomics`），价格回退判断在 `src/lib/prices.ts`。改公式要在页面上体现口径和结果，不要只改其中一处。
- 动态游戏数据：游戏页脚本 `ensureGameData()` 通过 GM_xmlhttpRequest 拉取 `https://xxidle.com/` HTML，取 `/assets/index-*.js` 和实际数据模块文件名生成指纹（2026-12-24 起优先 `/assets/src-*.js`，旧版本回退 `/assets/island-chores-*.js`；`parseGameFingerprintFromHtml` 返回 `index/dataChunk/fingerprint`，`ensureGameData` 用 `info.dataChunk` 拼 URL）；用注入的 module script `import()` 当前数据 chunk，按字段结构（不是压缩后的导出变量名）识别 `items/works/farms/monsters/skills/xpTable/variantPrices/bossGrounds`（`extractorVersion: 3`），写 GM `tianji-game-data-v1`。新 `src` chunk 当前导出 546 个基础物品（`xo`）、4130 项品质/五行变体（`Eo`，`variantPrices` 为 `Lo`）、419 个工作（`S`，含 `byProducts/randomOutputs`）、106 个妖兽（`Xi`）、8 个 farm、17 个技能和 241 项经验表；`Ho/h/J_` 满足妖兽志对打估算的 realms/gears/计算函数引用扫描。天机阁打开时 `checkSiteGameDataVersion()` 比对指纹；变化则删除 localStorage 旧缓存、清 GM 旧数据并写 `tianji-game-data-request` 请求游戏页重读；新数据经 GM_addValueChangeListener 写回 localStorage 并刷新页面。`src/data/runtimeGameData.ts` 必须在 App/seed 动态 import 前加载（见 `main.tsx`），`real.ts` 的构建函数接收 RawGameData；本地无数据才用 `game-data.json` 兜底。
- 首领出现提醒（0.8.47）：`tianjiExtractGameExports` 增加 `bossGrounds`（当前 `src` chunk 导出 `Vi`，19 条；检测数组每项含 `kinds` + `boss.schedule`），`extractorVersion: 3`；`applyDynamicMerchantData()` 用 `monstersById[kind].name` 生成 `dynamicBossData.grounds`（id/groundName/bossName/kind/band/offsetMs/schedule），`ensureGameData` 缓存缺 `bossGrounds` 时重新读取，旧配置无需迁移。`bossScheduleStarts` 复刻客户端 `uw()`：`everyMs` 时取 `floor((now+utcOffsetMs-offsetMs)/everyMs)` 前后若干场 `index*everyMs-utcOffsetMs+offsetMs`（带 `hours` 回退）；`bossReminderEvent` 若现在处于 `windowMs` 内返回 active/endsAt，否则返回下一 startsAt。使用 `state.welcome.serverTime + (Date.now()-state.welcomeAt)` 对齐游戏时间（无则本地时间）；`notifyCheckEvents` 每 2 秒调 `notifyCheckBosses`，只提醒 `notifySettings.bossIds` 选中的首领（`null` 表示全选，`[]` 表示全不选）。提前 `bossMinutes`（默认 5，0–600 分钟，0 为出现时）到达阈值发「首领即将出现」；正处于现身窗口且该场未提醒过则发「首领出现」；按 `bossNotified[groundId] === startsAt` 去重并写 localStorage `tianji-boss-notified-v1`，`notifySend` 失败不记，tag `boss-${groundId}-${startsAt}`。通知页签新增 checkbox `data-notify="boss"`、分钟输入 `data-boss-minutes`、动态首领列表 `[data-boss-notify-list]`（每项 `data-boss-id`；`notifySyncBossChecks` 在数据到达或设置变更时重绘，新首领默认全选）、全选 / 清空按钮 `data-boss-select`、计数 `data-boss-count`；`notifyBindPanel` 需单独绑定首领勾选和分钟输入，因为 `data-notify` 通用处理不包含这些子控件。`notifyReadSettings` 对旧配置默认 boss=true / bossMinutes=5 / bossIds=null；不改站点、不发游戏操作、不判断今日是否已讨伐或角色是否在战场内，纯只读时间表提醒。首领名单在弹窗中用 `bossRealmName(band)` 分组：band 1–3 炼气、4–5 筑基、6 金丹、7 元婴（对应客户端 band→realm 映射 `{1:ningqi1-3,2:ningqi4-6,3:ningqi7-9,4:zhuji1-4,5:zhuji5-9,6:jindan1-12,7:yuanying1-15}`），每组前插 `.tianji-boss-group-head` 标题并显示组内数量；`notifySyncBossChecks` 的 signature 包含 band，数据更新会重绘。
- 完整行情清理：脚本只在收到 `market_summary.full === true` 时置 `state.marketFull=true`，`buildPayload().market.full` 随快照传给站点；Zod 的 `marketSchema`/`normalizeMarket` 保留该标记。`useStore.importSnapshot` 仅在 `market.full===true` 时删除本次未出现、来源为 `import` 的旧价格（`custom` 手动价转成 manual 条目保留）；局部导入、旧脚本（无 full 标记）和手动价格不清理。`market.full` 是快照可选字段，不改变桥接协议版本。
- 行情快照时间与新鲜度：脚本 `buildPayload().market.capturedAt` 取 `state.marketQuotesAt`（回退 `state.marketAt`），`at` 同步为捕获时间；站点 `marketSchema` / `normalizeMarket` 保留 `capturedAt`，`useStore.marketCapturedAt` 保存最近一次行情导入的捕获时间（旧数据在 version 10 迁移时从 `source==='import'` 的最新 `updatedAt` 推导）。TTL 为 1 小时：`src/lib/prices.ts` 的 `isMarketSnapshotStale` / `effectiveMarketPrices` 让过期导入价不参与计算（保留手动价和自定义价），所有计算页面统一用 `useMarketPrices()` 取价，禁止再从 `useStore.prices` 直接取；Shell 顶部、侧栏、Overview、DataPage 显示快照时间并在过期时提示手动打开坊市后同步。脚本所有读取 `state.marketItems` 的业务路径必须走 `marketRowFor()`（默认只返回新鲜行情；`vaultMarketLine` 允许显示过期值但必须带提示）；`vaultUpdateBar` 也会显示过期/暂无行情提示。
- 装备类成品（`category === 'equip'` 且没有 `tool` 字段；**不含工具**）没有稳定成品价：`recipeEconomics` 返回 `costOnly: true`，产出价值与税费为 0，制作页只展示材料成本，不参与利润排行；坊市最佳产出路线会跳过 `costOnly` 配方。工具类（`item.tool` 存在）不在此规则内，仍按成品价格计算利润。不要再用装备类成品的旧价格记录计算利润。
- 采集/种植的仓库往返、移速、工具强化、百艺加成等逻辑分散在 `src/pages/Gathering.tsx`、`src/lib/bonuses.ts`、`src/lib/sect.ts` 和脚本的 ETA 代码中；改一处要确认另一处期望一致。
- 升级与备料计算：`src/lib/upgradePlan.ts` 的 `estimateUpgrade()` 用 `profile.skillXp[skill]`（缺失时回退 `xpForLevel(level)`）计算到目标等级还需的累计经验，再按当前每次经验（采集取 `econ.xpPerRun`，制作取已含巧工/百艺堂加成的 `econ.xpPerHour * recipe.time / 3600`）向上取整得到次数；时间按采集 `econ.cycleTime`（含仓库往返）或制作 `recipe.time` 乘以次数。备料按配方 `econ.inputs` 的实际物品 ID 精确匹配 `profile.storage`（仓库；`inventory`/`carried` 不是仓库），缺料 `max(0, 需求 - 库存)`，购买成本按材料取价口径的 `unit` 计算；库存只减少购买份数，总成本仍按当前价计入全部材料。采集任务不消耗原料，显示无需备料。`src/components/UpgradePlanCard.tsx` 在采集/制作右栏用默认收起的 `<details>` 展示（按技能 `key` 切换时重置目标），输入目标等级后显示次数、预计耗时、仓库/缺料/购买成本、总成本、税后收益和净利润；`costOnly` 的装备配方只显示成本，收益显示「成品不估价」。
- 仓库排序、总价、商人更优提醒、物品悬浮窗市场价的实现都在用户脚本的仓库分区：排序按**总价**（单价 × 数量），按买方最高价时用净价（买方最高价 × (1 − 税率)）与商人价比较；悬浮窗优先定位可见的原生 `.item-popup.item-tooltip:not(.tianji-worn-tooltip)`：有「商人收购 + 灵石」行时插在该行之后；没有这行的物品（如 ape_core / 赤岩妖核，商人不收）追加到 `.item-card-foot` 或 `.item-summary.item-card` 底部，不能因找不到商人价行而整段不显示。税率取捕获到的 `marketTaxPercent`，缺失时回落 5。改 DOM 选择器时用真实仓库结构回归。
- 仓库总价值（0.8.45）：`vaultTick` 每次调用 `vaultUpdateTotals(win)`。只在真实仓库分类 shelf（有 `.vault-shelf-head` + `.vault-shelf-title`，排除 `.vault-escrow` 托管、`aria-label=储物袋` 和 `.vault-bag`）的 `.vault-shelf-count` 后插入/更新 `.tianji-vault-total`（`总价值 {vaultFormatPrice}`）；在窗口标题 `.window-title-entry` 末尾追加 `.tianji-vault-grand-total`（`仓库总价值 {vaultFormatPrice}`）；title 存精确值和估值口径。估值优先用**新鲜行情**的买方最高价（`marketRowFor`/`row.sell`），没有有效行情或过期时回退商人收购价（`vaultMerchantUnitPrice`，先 `dynamicMerchantPriceForId`，再 `vaultPrices[id|base]` × 品质加成）。总价值取 `state.save.storage` 的仓库物品数量，分类值按同一 storage 数量计算槽位（`vaultSlotValue` 优先用 storage 数量而非 DOM stale 数量），因此分类之和与总价值一致；托管/储物袋不计入。卖价估值未扣市场税，也不要用卖方最低价；没有商人价时该物品记 0。只读 DOM 注入，不改游戏状态；游戏重渲染删掉节点时下一 tick 会补回。
- 妖兽志增强（2026-12-23）：`.bestiary-shelf` 出现时脚本每 500ms（`bestiaryTick`）确保样式、搜索条和额外属性已注入；搜索条 `.tianji-bestiary-search-wrap` 插在 `.bestiary-filter` 后，按空格分词匹配妖兽名、`data-kind`、当前条目全部 `textContent` 与所在 `.bestiary-group h4`（地点）。用 `.tianji-bestiary-hidden` 隐藏不匹配的 `.bestiary-kind` 与空 `.bestiary-group`；需同时兼容游戏自身「只看未精通」重渲染，不能改 React 状态。额外属性只在游戏已显示数值的「气血」行 (`dt` = 气血，`dd` 以数字开头) 时追加 7 对带 `data-tianji-bestiary` 的 `<dt>/<dd>`：攻击/防御、攻击间隔+前摇、攻击距离、移动/追击速度、命中/闪避、脱困距离与停战秒数、重生。计算来自重新提取的 `monsters`（106 条，`extractorVersion: 3`）与 `works` 中含 `enemy.stats` 的战斗工作；`applyDynamicMerchantData()` 建立 `dynamicBestiaryData.monstersById/worksById`。`workId = fight_${element}${band 后缀}`（band 1: '',2:'_3',3:'_6',4:'_z1',5:'_z5',6:'_j1',7:'_y1'），基础 stats 按怪物 `scale`（叠加 `state.monsterTuning.kinds[id].scale`）缩放；`attack.intervalMs = round(enemy.intervalMs*0.6*scale.interval)`、windup = 有 `boss` 700 / ranged 450 / 否则 350；boss 的 `leashRange = boss.detect+4`、不重生，普通怪 12/15000ms；游荡速度 `1.2*scale.speed`、追击 `min(3*scale.speed,3.6)`。领地加成（`See` 的 might.stats）不存于脚本数据，因此用条目实际显示的「气血 ÷ 计算基础气血」推导同一倍率后作用于攻击/防御，结果与客户端基础数值对齐（106 条无 tuning 时逐项核对 0 差异）。`ensureGameData` 缓存不再只看指纹，旧缓存缺少 `data.monsters` 或少字段时会重新提取一次；`state.monsterTuning` 从 `welcome.monsters` 和 `monsters` 帧（`data.tuning`）恢复，不写回站点快照。属性是近似展示，真实战斗伤害还取决于玩家攻防、五行克制、减伤与 boss 技能；不要把额外行当成确定性战斗模拟。
- 妖兽志对打估算（0.8.43）：注入的 module script 把 module 命名空间挂在 `window.__TIANJI_BESTIARY_MODULE__`（`ensureGameData` 命中缓存但缺该引用时会重新 import/提取一次）。`bestiaryGetPlayerStats()` 从 module 结构识别 realms（`maxStage/initial/growth`）、gears（`slot/stats/realmId`，至少 500 项）与玩家属性计算函数（函数源码含 `maxStage/intervalMs/bossSets/total`，兜底 `module.ix`），调用 `(state.save, realms, gears, Date.now(), 'pve')` 得到 `total/affixes/intervalMs`；玩家 ward 与攻击五行取 `save.roots.primary`，realm 索引取 `realms` 的 key 顺序。`bestiaryPlayerMatch()` 按当前客户端公式：命中率 clamp(accuracy/(accuracy+evasion), .1,.95)；对玩家伤害 = round2(怪物攻击 × 境界压制倍率（[1,1.3,1.6,2]/[1,.6,.3,.1]，boss 用 1）× `ht(怪物五行, 玩家主灵根)` × 防御常数/(防御常数+玩家防御))，防御常数按怪物 realm（`[50,75,120,200,400,800,1600,3200,6400]`）。玩家普攻输出 = 玩家攻击 ×(1+主灵根元素伤/1000+首领伤/1000 若 boss)× `mt(主灵根, 怪物五行)`（1.25/.85）× 同一防御常数/(常数+怪物防御×(1-破甲))，暴击率 `affixes.crit/1000`、暴伤 1.35×；命中率用玩家命中 vs 怪物闪避。额外追加第 8 对 `对打估算`，包括我方暴击率、约几次攻击击杀（含命中/暴击期望）、约能承受几次攻击（含怪物命中）；攻击/防御、攻击间隔、命中/闪避行也会追加对打数字。**仅为静态普攻估算**：未计 `perks.guard` 护体、护盾/减伤、技能、精英/稀有强化、怪物狂暴/减攻等战内变化；这些都要在文案中说明。旧角色或缺少 `state.save`/module 引用时自动省略对打数字，只保留怪物基础属性。
- 精通助手（2026-12-24，站点 0.3.17）：新增路由 `/mastery`、侧栏「精通」入口与 `src/pages/Mastery.tsx`，计算集中在 `src/lib/mastery.ts`。数据直接从现有快照 `profile.collection`（`counts`/`spent`，导入层已透传 `unknown`）和 `profile.bestiary` 读取，无需改桥接协议或用户脚本。收藏积分按客户端 2026-12-24 的档位 `[1,10,100,1000,10000,100000,1000000,10000000]`、积分 `[1,1,2,3,5,8,12,18]` 和品质倍率 ordinary1/uncommon2/rare3/epic4/legendary5 计算；妖兽志按已有条目初见 1 点与 5/20/50/100/300 击杀档位 `[1,1,2,3,5,8]` 累加；已获 = 收藏积分 + 妖兽志奖励，可用 = 已获 − `collection.spent`。`buildMasteryTargets` 遍历基础物品 × 五品质，只取 `nextCollectionTarget()` 的下一档，分数差为 `pointsGain`；制作来源按配方输出精确匹配（含 `_q_` 品质变体）并用 `recipeEconomics` 的输入成本 + 固定费用计一次性全价，来源次数 `ceil(缺少数量 / 每次产出)`；采集来源匹配 `GATHER_TASKS` 的输出（优先支持 `qualityWeights`，缺省只按普通基础产物），耗时 = 次数 × 任务 time，工具/种子/饲料消耗未计。`rankMasteryTargets` 按每点补款 / 每点材料成本 / 每点耗时选每个目标的最省可用来源并排序；`planMastery` 按选中的排序指标做贪心队列，每目标最多选一次，受目标点数 / 采购预算（已扣库存后的现金）/ 可用时间 / 每点全成本上限约束，可能超额完成目标；`materialNeeds` 按初始库存合并聚合配方输入，`totalCash = 材料补款 + 固定费用`。页面含规划条件、可折叠口径说明、队列、候选排行、显示更多与「精通材料」页；库存 = `storage + inventory + carried`，输入价格走 `useMarketPrices()` + 当前 `settings.priceRules`。明确文案限制：不是全局最优、只计下一档、不包含战斗掉落/购买成品/其他随机来源，不自动采购或操作游戏。新增导航项后 `src/index.css` 手机底栏列数从 6 改为 7。`summary.totalEntries` 为原始 count 键数，`collectedEntries` 为数量 > 0 的条目数；当前真实样本已核对：`collection` 220 条、已获 1641（收藏 1073 + 妖兽志 568）、spent 1542、可用 99，与游戏导出函数一致。

### 7.4 持久化

- Zustand key：`tianji-store-v1`，当前 `version: 10`。结构变更时升 version、补 `migrate`，并核对 `partialize`（profiles、activeProfileId、prices、snapshots、favorites、settings、customItems、lastImport、marketCapturedAt）。
- 价格历史最多保留最近 24 个快照；导入来源会生成快照。
- 添加设置项时给默认值并写迁移，不要依赖旧用户一定有该字段。

## 8. 代码地图

| 位置 | 职责 |
| --- | --- |
| `src/App.tsx` | 路由、导航、脚本版本探测、导入/同步入口；不要在此塞业务计算 |
| `src/version.ts` | `SITE_VERSION` / `SCRIPT_VERSION` / `BRIDGE_PROTOCOL` / `SITE_URL` |
| `src/types.ts` | 站点类型契约（Item、Recipe、CharacterProfile、Settings、PriceRules 等） |
| `src/data/game-data.json` | 无动态数据/离线时的兜底快照，正常不由这里更新 |
| `src/data/runtimeGameData.ts` | 读取/校验 localStorage 与 GM 桥的动态游戏数据 envelope，必须在 seed 前初始化 |
| `src/data/real.ts` | 接收 RawGameData 的构建函数：原始→站点映射、品质展开、任务/灵田映射 |
| `src/data/seed.ts` | 启动时用当前 RawGameData 计算 ITEMS/RECIPES/GATHER_TASKS；境界、技能、分类等 |
| `src/lib/catalog.ts` | 物品目录与品质 alias、商人兜底价 |
| `src/lib/items.ts` | 品质常量、`_q_` 解析、品质名称 |
| `src/lib/calc.ts` | 配方/采集经济计算 |
| `src/lib/upgradePlan.ts` | 目标等级升级次数、备料缺料与购买成本、耗时格式化 |
| `src/lib/mastery.ts` | 精通助手：收藏积分与妖兽志奖励、下一档收藏目标、制作/采集来源、贪心队列与材料缺口 |
| `src/lib/prices.ts` | 价格基础与回退判断、7 日成交可靠性 |
| `src/lib/importer.ts` | 导入 JSON 的 Zod schema 与规范化 |
| `src/lib/skills.ts` | 经验表、经验↔等级换算 |
| `src/lib/bonuses.ts` / `sect.ts` | 游戏加成、宗门祈福映射 |
| `src/store/useStore.ts` | 持久化状态、导入/market 合并、迁移 |
| `src/pages/*` | 各计算/展示页 |
| `src/components/*` | 通用 UI、导入弹窗、Toast、错误边界 |
| `src/components/UpgradePlanCard.tsx` | 采集/制作右栏默认收起的升级与备料估算面板 |
| `public/xxidle-tianji.user.js` | 游戏捕获 + 站点桥 + 游戏内注入 UI（唯一脚本源码） |
| `public/item-prices.json` | 用户脚本可远程刷新的旧商人价表（仅动态数据不可用时的 fallback） |
| `scripts/validate-data.mjs` | 数据与版本一致性校验（无业务单测） |
| `README.md` | 产品说明、用户同步流程、数据说明、已知缺口、截图 |
| `preview/*.png` | README 截图，UI 明显变化时需更新相关图片 |

## 9. 常见任务怎么做

### A. 改站点计算/页面

1. 先在 `src/types.ts` 定义清楚输入/输出；不确定的字段保持可选。
2. 计算放 `src/lib/calc.ts`（或其专用 lib），不要写进 JSX。
3. 页面只做选择状态和展示；筛选/排序沿用现有模式（如 `useSort.ts`、表头排序）。
4. 改动用户可见的功能/口径时更新 `README.md` 的功能描述与计算说明；页面上的公式说明也要同步。
5. 用真实导入 JSON 或手动建角色在浏览器验证，再跑 `npm run check && npm run build`。

### B. 适配游戏更新 / 更新数据

1. 正常情况下无需手动改数据：打开游戏页，`ensureGameData()` 会按当前 chunk 指纹自动从当前数据模块（`src-*.js`，旧版本 `island-chores`）导出重读 `items/works/farms/monsters/skills/xpTable/variantPrices`；天机阁页面会清旧缓存并请求重读。游戏导出若新增/改名顶层字段，要同时更新脚本 `tianjiExtractGameExports` 的结构识别和 `runtimeGameData.ts` 的校验。
2. `src/data/game-data.json` 现在只是内置兜底快照；若需要更新兜底，从当前数据模块导出重新生成，并同步 `scripts/validate-data.mjs` 的期望数量与 `README.md` 的数据行。**不要**用假数据凑通过。
3. 检查 `REALM_LEVEL`、`CATEGORY_MAP`、`TASK_KIND` 是否需要新条目；在 `real.ts` 补映射。游戏的 `qualityVariants` 已在新版 `works` 对象里，不能丢。
4. 运行 `npm run check`，处理类型/校验失败；再跑 `npm run build`。上线脚本后先用真实游戏页确认 GM `tianji-game-data-v1` 生成、天机阁 localStorage 拿到相同指纹，再刷新制作页核对物品/配方数量和商人价。
5. 旧副本 `public/item-prices.json`、`VAULT_ITEM_PRICES` 仅作没有动态游戏数据时的 fallback；仓库商人价已优先使用游戏导出的 `dynamicGameMerchant`（含 `variantPrices`），不要恢复品质 +10% 规则。
6. 若经验等级上限/经验公式变化，同时更新 `src/lib/skills.ts` 的 XP 表和脚本内的 `SKILL_XP_TABLE`（二者当前是同一公式的副本）以及 `xpTable`。
7. 游戏 DOM/WS 字段变化时按真实页面抓包/检查选择器修复；不要靠猜。行情只能由用户手动打开坊市后捕获，脚本不得代点按钮；当前没有 requestMarket 或自动补刷入口。

### C. 改同步 / 桥接协议

- 事件与请求约定见第 6 节；站点侧在 `src/App.tsx` 的 `requestSiteBridge()` / `requestSync()` 一带，脚本侧在 `initSiteBridge()`。
- 保持 `source: 'tianji-site'` 校验、请求 `id` 回传、probe/read 兼容；不要破坏旧版脚本的可用性。
- 只有通信契约真的变化才升 `BRIDGE_PROTOCOL`，并同步更新两处协议常量（站点 `src/version.ts` 与脚本内的 `const BRIDGE_PROTOCOL`）。
- 行情刷新只提示用户手动打开坊市；禁止自动点击任何游戏 UI，也禁止改回直接发原始 WS 包。
- 要测试两个标签页：游戏页与站点页同时加载最新脚本，点击站点同步，确认游戏不掉线、站点拿到新行情且刷新请求不会在无 GM 环境下卡死。

### D. 改游戏内注入 UI / 通知

- 注入 UI 在用户脚本的 Shadow DOM 中；游戏内「设置」新增的「通知」页签由脚本动态注入，默认设置、阈值、开关都在脚本的通知分区。「装备显示」里的「佩戴装备附窗」开关复用通知页签的 `data-notify="wornTooltip"` 复选框，与通知设置一起存 `localStorage` 的 `tianji-notify-settings-v1`，旧配置缺省为 `true`；关闭时 `gearCompareTick` 只隐藏附窗，不影响游戏原生浮窗。若调整通知页签布局，保留该开关分组在通知设置之后。
- 通知必须继续使用浏览器页面通知（`new Notification(...)` 风格，带 icon/tag/silent 等），仅在浏览器不支持时兜底；不要引入 `GM_notification` 作为主路径。
- 断线/隐身仓库/聊天折叠等场景会让 DOM 扫描拿不到事件；聊天使用 `chat_message` WebSocket 帧作为提醒来源，不要只依赖 `.chat-line`。
- 测试清单：脚本实际安装并刷新游戏；打开/关闭设置面板；发测试通知（需浏览器通知权限）；分别验证角色静候（默认 60 秒，可配置）、灵田成熟阈值、喜帖/礼花、队友离线。
- 喜帖/礼花提醒（2026-12-23 对齐客户端）：`GET /api/jade/celebrations`，token 读 `xiuxian.token`，没有时回退 `xiuxian.guest.token`；只有 `claimedToday < dailyLimit` 才继续筛选。与客户端 `yT()` 一致，待领条件为 `!claimed && expiresAt > now && packetsClaimed < packetsTotal && senderId !== 自己的 id`（self id 取 `state.welcome.selfId`，回退 `welcome.account.id` / `welcome.self.id`）。过期、已领完、今日次数已满和自己发的喜帖不提醒。每 30 秒轮询并监听 `notice.celebration`，通知发送成功后才把 claimable 的 ID 写入 `CELEBRATION_SEEN_KEY`。道友渡劫提醒与今日护法剩余/聊天扫描已在 0.8.39 删除，不要再恢复。
- UI 改动不要影响游戏自身点击；样式约束在 Shadow DOM 内，按钮位置记忆等现有行为要保留。

### E. 仓库/行情 UI 改造

- 百艺道图「按份数」预计时间（`etaSkillRender`）：模式控件在 `.work-plan` 里（`#work-mode-quantity.chosen`、`.quantity-row input`）；`.ledger-plan` 现在只是底部操作栏，不能到那里找模式或文本。采集的确认文案是「采满 N 份后停下」，制作的是「做满 N 份，成品回仓」，锚点必须同时匹配 `(?:采满|做满)`。工作周期优先从当前作品明细 `.ledger-detail-scroll .ledger-card` 的「每份 x 秒」读取（制作类左侧 `.ledger-info` 只列材料，没有周期），再回退 `.ledger-row.selected .ledger-info` / `.running.selected`。
- 真实结构：`.warehouse-window.vault-window`、`.vault-body`、`.vault-shelf`、`.vault-shelf-head`、`.vault-shelf-row.is-grid`、`button.vault-item[data-item-id]`（含 `data-item-quality`、`aria-label="… × N"`）。
- 排序通过 `style.order` 控制每个分类内的槽位；不要重排整个 DOM 导致游戏事件或选中态失效。
- 商人价优先取 `dynamicGameMerchant`（游戏导出的 `variantPrices`/`items`），旧 `VAULT_ITEM_PRICES` 只在无动态数据时兜底；悬浮窗市场价和商人比较依赖 `state.marketItems` 与税率。没有行情时显示「暂无行情」并提示手动打开坊市，不得显示 0 元行情。刷新页面后 `restoreCachedMarketQuotes()` 从 GM 快照恢复上次 `state.marketItems` 作为缓存（不恢复 `marketFull`，并标注缓存时间），新行情到达后自动覆盖。
- 行情缓存与手动刷新：`state.marketQuotesAt` 只在真正的 `market_summary` / `market_depth` / `market_result` 消息更新，不能用含义更宽的 `marketAt` 判断行情年龄。游戏页刷新后由 `restoreCachedMarketQuotes()` 从 GM 快照恢复上次 `state.marketItems`，恢复 `marketAt` / `marketQuotesAt` / `marketCachedAt`，但不恢复 `marketFull`（旧缓存不能参与完整行情清理）。`vaultMarketLine()` / `marketManualHint()` 在无行情、来自缓存或超过 `MARKET_QUOTES_TTL_MS=1h` 时附上「请手动打开一次坊市」提示。天机阁刷新请求只通过 `.tianji-market-refresh-toast` 提示用户手动打开坊市，首次 poll 只把旧请求记为 lastRefreshRequest 基线，避免刷新游戏页时重复提示；脚本不得自动点击、关闭或恢复游戏面板。调试读 `window.__TIANJI__.marketCache`（含 marketQuotesAt/marketCachedAt/stale/cachedOnly/itemCount）。测试至少覆盖：刷新后缓存恢复、缓存/过期提示、商人不收的物品（ape_core）仍显示市场行、缺失或过期行情只提示不点击、用户手动打开坊市后新行情自动覆盖缓存。收获记录坊市对比／实际利润展示已于 0.8.36 本地回滚，不再注入 `.activity-record`、不再轮询 `activityMarketTick`，也不再有 `activityMarket` 调试接口。
- 行情自动推送（2026-12-23，0.8.44）：`onFrame` 只有在 `market_summary.full === true`（打开/刷新坊市的完整行情）时才把 `marketPushArmed=true` 并调用 `scheduleMarketPush()`；armed 期间后续 `market_summary` / `market_depth` / `market_result` 只重置 900ms 去抖计时器，不额外推。计时器触发时先 `marketPushArmed=false`，这一轮只尝试推送一次；之后再点坊市里的条目不会重复推送，直到下一次完整 `market_summary`。`pushMarketSnapshot()` 等 `snapshotSaving` 结束，`saveSnapshot()` 成功时返回 payload（失败/忙时返回 null），写入 `MARKET_PUSH_KEY='tianji-market-push-v1'` 的值 `{at,payload}`；若 `siteTab`（游戏内「天机阁」按钮 `window.open` 的返回值，保留引用并仍设 `opener=null`）存在，再发一次现有 `XXIDLE_TIANJI_SNAPSHOT` `postMessage`。站点侧 `initSiteBridge()` 用 `gmWatch(MARKET_PUSH_KEY)`（只处理 remote 变更）读取 `newValue.payload` 并派发 `tianji-market-push` DOM 事件；`App.tsx` 的 `useEffect` 监听后 `parseSnapshot` + `importSnapshot`，提示「已从游戏推送最新行情」。两条通道可能同时到达，靠 `meta.importId` 的 `seenImportIds` 去重；不要重新给快照写随机 importId。这一推送只用已收到的行情状态，不发送任何原始 WS 包、不自动点击/打开/关闭坊市；站点没开时 GM 最新快照仍在，下次页面加载由现有自动同步读取。`MARKET_PUSH_KEY` 是可选桥接键，不修改 `BRIDGE_PROTOCOL`。
- 修改后到真实仓库悬停/切换排序按钮验证；必要时更新 `preview/warehouse-sort.png` 等截图。
- 仓库装备旁的附加浮窗只渲染「佩戴中装备」，必须复用游戏原生 `.game.item-overlay-theme .panel.item-popup.item-tooltip` 外壳与 `.item-summary.item-card` / `.item-card-stats` / `.gear-affix-list` / `.item-card-upkeep` / `.item-card-foot` 等类名，样式自动跟随游戏版本；不要恢复自定义对比表、差值列或词条增减标记。外层 `.game.item-overlay-theme.tianji-worn-layer` 与内层 `.panel.item-popup.item-tooltip.tianji-worn-tooltip` 必须保持父子两层，合并到同一节点会被 `.game` 的高度规则撑到整屏；内层必须还原为内容自适应高度。只有悬停 `.warehouse-window` 内带 `gear` 定义的物品、原生 `.item-popup.item-tooltip:not(.tianji-worn-tooltip)` 存在且 `save.battleEquipment[slot]` 可解析时才显示；该部位未装备时隐藏。`vaultTooltipTick` 扫描原生「商人收购」文本时必须排除 `.tianji-worn-tooltip`，避免市场行注入到副本。浮窗定位还要避让 `#tianji-host` 阴影根里可见的 `#open-site` 按钮（`z-index: 2147483647`），否则悬停右侧武器时附窗数值会被按钮盖住。物品串要按客户端格式解析品质/五行后缀、`~d` 耐久、`~e` 强化和 `i` 实例 ID；词条来自 `save.gearInstances[instanceId]`。`GEAR_ITEM_DATA`（含名称、说明、售价、掉落等阶等）、`GEAR_AFFIX_DEFS`、`GEAR_EFFECT_DEFS`、`GEAR_SET_DEFS` 是脚本内嵌数据，游戏更新装备、词条、特效或套装时要同步；品质白字倍率 `GEAR_QUALITY_STAT_MULTIPLIER`、强化每级 `GEAR_ENHANCE_PER_LEVEL` 与评分公式也以客户端当前实现为准：评分底分使用品质索引（`GEAR_QUALITY_ORDER`，普通0~传说4，公式 `(索引+1)*100`），**不要使用 `GEAR_ITEM_DATA` 的 `tier`**；那是装备等阶/掉落地阶，误用它会把非传说装备评分算高。首领遗宝等未渲染的原生字段不影响浮窗样式，改动展示内容时同步 README。
- 坊市「逛市」列表：React 渲染 `.market-window .exchange-results > .exchange-columns + .exchange-row.market-product`；行内前两个 `.exchange-pill` 分别为买入价、卖出价，无报价（无买单/无卖单）时没有 `.exchange-price`。`marketSortTick` 每 300ms 给两个价格列头补 `button.tianji-market-sort-arrow`（↑升序/↓降序，高亮当前方向，再点恢复默认），只给 `.exchange-results` 临时加 `.tianji-market-sorted`（纵向 flex + 子项 `flex:0 0 auto`，保持原生 44px 行高）并写行内 `style.order`，绝不能移动 React 管理的 DOM 节点；列表重绘后需自动补回箭头、排序和丹药后缀。回灵丹/回春丹（含品质、劣丹）的恢复量在 `MARKET_PILL_RESTORE`（16 个基础物品）；增加修为的聚气丹、养元丹、凝元丹、养婴丹（含劣丹与品质变体，共 40 个）单颗修为在 `MARKET_CULTIVATION_PILL_BASE`（8 个基础物品；注意劣丹的修为不折半）。两类共用 `MARKET_PILL_QUALITY_MULTIPLIER`（普通1/罕见1.2/稀有1.5/史诗2/传说3）。后缀用 `strong[data-tianji-market-cp]::after` 展示，只按当前可见**买入价** ÷ 单颗收益计算（灵石/点气血、灵力或修为），无买入价不显示。改市场 DOM 选择器、收益表或倍率时要同步真实页面回归。
- 舆图队友坐标：只在游戏的「世界舆图」（`.world-map-window .world-map-surface:not(.local-map-surface)`）叠加，宗门 / 空岛的本地舆图不显示。队伍成员取 `teamTracker.party.members` 中排除自己后的 `teammateNames`；实时位置取 `teamTracker.entities` 中队友的最新 `motion`，由 `teamMapPoseAt` 逐行复刻客户端 `oc`：从 `motion.x/y` 起按 `speed × (now - startAt)` 沿扁平 `waypoints` 插值。世界舆图逻辑宽 `1024`，`zoom = surface.getBoundingClientRect().width / 1024`，标记定位与原生 `.world-map-self` 一样是 `left=(x+0.5)*zoom`、`top=(y+0.5)*zoom`（已用自身标记实测，不要减去区块 origin，那是本地舆图的坐标）。标记层 `.tianji-map-team-layer` 注入 surface，坐标面板 `.tianji-map-team-panel` 注入 stage；`teamMapTick` 每 250ms 原子更新并可在 React 重绘后自愈，不移动、不包裹 React 节点。`teamRecordEnter` / `teamRecordMove` 把最新估算位置写入 `teamMapView.positions`，`leave` 冻结为最后位置；状态分 `live`（实时亮色）、`last`（上次位置与年龄）、`offline`（离线）、`unknown`（未在同屏帧中出现，严禁编造坐标）。信息只来自已收到的同屏帧，不额外发包；`welcome` 时清空位置缓存。改投影、插值或状态逻辑时要用真实组队帧及离线/未知样例回归。 离线提醒复用 `notifySend`（浏览器 Notification 显示为 Windows 通知）：`NOTIFY_DEFAULTS` / `notifyReadSettings` 中的 `teammateOffline:true`、`teammateOfflineMinutes:10`（1–1440 分钟，设置面板 `data-notify="teammateOffline"` 与 `data-teammate-timeout-minutes`）。`notifyCheckEvents` 每 2 秒调用 `notifyCheckTeammateOffline(now)`；`teamMapView.watch` 按队友名记录 `since / lastCoordAt / notified`，只有状态为 `live` 才刷新 `lastCoordAt` 并清除 `notified`，否则超过超时发一次「天机阁 · 队友离线」（含最后已知坐标或尚未获取提示，每名队友独立 tag）；发送成功才置 `notified`，同一缺失阶段不重复，重新获取坐标后再失联可重发；离开队伍即删除 watch，`welcome` 的 `teamMapReset` 清空缓存。

- 队伍近1小时战斗统计：`teamTrackFrame` 捕获 `party_telemetry`，`teamTrackPartyTelemetry` 只接受与 `teamTracker.party.id` 相同的 partyId，并只为当前 `party.members` 里的账号累计。帧样例 `{t:'party_telemetry',partyId,at,members:{'<account>':{dps,dtps,hps,kills,…}}}`，约 2 秒一帧。每个账号用 `TEAM_HISTORY_CAPACITY = ceil(3600000/10000)+2 = 362` 个固定槽位的稀疏数组作环形桶；每桶只有 `start,count,sumDps,maxDps,sumDtps,maxDtps,sumHps,maxHps,kills` 数值，桶对象在槽位复用，严禁按帧往数组 push 或写 localStorage。最多 `TEAM_HISTORY_MAX_ACCOUNTS=8` 个账号，换队/离队/重新握手清空，所以内存上限固定。查询窗口按桶 `start >= Date.now()-3600000` 过滤；桶粒度 10 秒，边界最多约 10 秒。均伤/均承/均疗按收到帧数加权，峰值为单帧最大；`kills` 是「本趟击杀」累计，首帧只建 `lastKills` 基线，后续取正增量和，累计值下降视为新一趟直接取当前值。击杀占比是观测新增击杀份额，不能当收益分配。`teamTelemetryTick` 每秒把 `.tianji-party-history` 追加到 `.party-hud`（`.party-hud-actions` 前），React 重绘丢失后自愈；样式在 `vaultEnsureStyle`，仅在存在队伍及至少一条有效样本时显示。调试读 `window.__TIANJI__.teamHistory` 可检查 `capacityPerAccount/accounts/allocatedBuckets/retainedSamples/rows`；模拟一小时更新时验证槽位与桶对象数不随帧数增长、首帧不吞历史击杀、窗口外桶不参与统计。

## 10. 版本与发布

| 改动 | 需要更新 |
| --- | --- |
| 站点页面/数据/计算/文案 | `src/version.ts` 的 `SITE_VERSION`、`package.json` 与 `package-lock.json` 的 `version`（当前与站点同版）、`README.md` 中的版本描述、必要时截图 |
| 用户脚本行为/注入 UI/通知/仓库功能 | 脚本头 `// @version`、脚本内部 `const SCRIPT_VERSION`、`src/version.ts` 的 `SCRIPT_VERSION`、`README.md` 版本描述；`validate:data` 强制 `@version` 与 `src/version.ts` 一致 |
| 桥接事件/载荷契约 | 两处 `BRIDGE_PROTOCOL`（`src/version.ts` 与脚本）、阶段说明；通常还需升站点与脚本版本 |
| 仅文档/注释 | 不需要升版本；但若数据基线/用户行为描述变了，更新对应文档 |

- 版本号由 `src/version.ts` 与脚本头为权威；`validate:data` 强制脚本 `@version` 与 `SCRIPT_VERSION` 一致。不要只改 `package.json`。
- 发版前：`npm run check && npm run build`；git 状态确认没有 `dist/`、临时文件或调试脚本被带入。
- 站点与脚本独立发版：仅站点改动不要无故升脚本版本；脚本改动后用户需重新安装/更新脚本才能生效。

## 11. 验证与调试

### 自动化

```bash
npm run check      # 类型 + 数据/版本校验
npm run build      # 生产构建
```

- 当前没有单元测试/e2e；`validate:data` 只校验数据形状与数量、版本一致，不验证计算正确性或注入 UI 行为。
- `npm run build` 通过只能证明类型和打包通过，不能证明游戏内功能可用。

### 本机调试浏览器与 CDP 工具（不在仓库内）

本机还约定了两个仓库外目录，用于通过浏览器调试真实游戏页：

| 路径 | 用途 |
| --- | --- |
| `D:\Project\xxidle-debug-tools\cdp-eval.ps1` | 通过 CDP 的 `Runtime.evaluate` 在指定标签页执行 JavaScript（`-Expression` 或 `-ExpressionFile`） |
| `D:\Project\xxidle-debug-tools\cdp-screenshot.ps1` | 通过 CDP 截取指定标签页，支持裁剪区域与 `-Full` 整页 |
| `D:\Project\xxidle-debug-profile\` | 专用 Edge 用户数据目录（Cookie、localStorage、扩展如脚本管理器、页面登录状态都在这里） |

- 这两个目录**不是仓库源码**，不要复制进仓库或提交。`xxidle-debug-profile` 可能包含 xxidle 登录 token、脚本设置和浏览器扩展数据，属于本机敏感数据，不能作为交付物分享。
- 在其他机器上这两个目录可能不存在；没有时用下面的启动方式自建 profile，或者直接用浏览器 DevTools/自己的 CDP 工具。Edge 路径以本机为准，Chrome 同理可直接替换可执行文件。

**启动带调试端口的独立 Edge：**

```powershell
$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
Start-Process $edge -ArgumentList @(
  '--remote-debugging-port=9222',
  '--remote-allow-origins=*',
  '--user-data-dir=D:\Project\xxidle-debug-profile',
  '--profile-directory=Default',
  '--no-first-run',
  '--no-default-browser-check',
  'about:blank'
)
```

- 必须通过 `--user-data-dir` 使用独立数据目录，不要拿日常 Edge 的浏览器进程凑合：已有同 profile 进程时，新进程可能复用它，`9222` 端口不会按预期生效。
- 调试端口只在本机使用。不要暴露到局域网、不要给公网开放，也不要把 `--remote-allow-origins=*` 用于日常浏览器。验证完关闭这个调试实例，不要把常驻调试浏览器留给用户。
- 首次在这个 profile 里使用游戏需要手动登录并确认脚本管理器扩展处于启用状态（现有 profile 已带有扩展和 userscript 状态；若没有则安装 `public/xxidle-tianji.user.js`）。登录态和大版本更新由用户自己处理，智能体不要自动登录游戏或绕过验证。
- profile 里已安装的脚本可能落后于仓库当前版本；验证脚本改动前，先在脚本管理器里更新/重新安装 `public/xxidle-tianji.user.js`，再刷新游戏和站点页，避免把旧脚本的行为当成当前代码的结果。

**确认已连接：**

```powershell
Invoke-RestMethod 'http://127.0.0.1:9222/json/version'
(Invoke-RestMethod 'http://127.0.0.1:9222/json') |
  Where-Object type -eq 'page' |
  Select-Object title, url, webSocketDebuggerUrl
```

返回里有 `Browser`、`webSocketDebuggerUrl` 即端口可用。若连接被拒：确认 Edge 确实由上面的命令启动、确认没有端口冲突、检查是否有同 profile 的旧进程；修正后关闭调试实例重新启动。

**用 CDP 脚本操作标签页：**

```powershell
# 默认 TargetMatch='xxidle.com'，按页面 URL 子串选择第一个 page
powershell -NoProfile -ExecutionPolicy Bypass -File 'D:\Project\xxidle-debug-tools\cdp-eval.ps1' `
  -Expression "document.title"

# 本地站点（端口以实际 Vite 输出为准）
powershell -NoProfile -ExecutionPolicy Bypass -File 'D:\Project\xxidle-debug-tools\cdp-eval.ps1' `
  -TargetMatch '127.0.0.1:5173' -Expression "location.href"

# 复杂表达式或含引号的内容：先写入临时 .js（不要留在仓库），用完删除，再用文件传入
powershell -NoProfile -ExecutionPolicy Bypass -File 'D:\Project\xxidle-debug-tools\cdp-eval.ps1' `
  -TargetMatch 'xxidle.com' -ExpressionFile 'D:\Project\xxidle-debug-tools\probe.js'
```

- 本机系统默认禁止直接执行 `.ps1`（会报 `UnauthorizedAccess`/执行策略错误），因此使用 `powershell -NoProfile -ExecutionPolicy Bypass -File ...`；不要因此修改全局执行策略。
- `-TargetMatch` 是 URL 子串匹配并取第一个匹配的 `page`；同时打开游戏和站点时，用 `xxidle.com` 与 `127.0.0.1:5173` 区分。先看上面的 `/json` 列表确认目标，避免在错误的标签页上执行。
- 在游戏页可执行 `JSON.stringify(window.__TIANJI__.market)`、`window.__TIANJI__.state`、`window.__TIANJI__.timer` 做排查；`window.__TIANJI__` 是脚本特意暴露给页面的调试入口，URL 路由、点击按钮、切仓库排序等也可用它触发观察。
- 截图时指定输出路径，避免默认输出 `scripts/__shot.png` 在仓库里留下未跟踪文件：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File 'D:\Project\xxidle-debug-tools\cdp-screenshot.ps1' `
  -TargetMatch 'xxidle.com' -Full -Out 'D:\Project\xxidle-debug-shots\game.png'

# 局部裁剪：坐标单位是 CSS 像素
powershell -NoProfile -ExecutionPolicy Bypass -File 'D:\Project\xxidle-debug-tools\cdp-screenshot.ps1' `
  -TargetMatch '127.0.0.1:5173' -X 0 -Y 100 -Width 410 -Height 190 -Scale 2 `
  -Out 'D:\Project\xxidle-debug-shots\site.png'
```

验证完用同一调试 profile 的进程检查确认要关闭的只是这个实例，再关闭它；不要粗暴结束所有 `msedge.exe`。例如：

```powershell
Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
  Where-Object { $_.CommandLine -like '*D:\Project\xxidle-debug-profile*' } |
  Select-Object ProcessId, CommandLine
```

### 手工

- 站点：`npm run dev`，打开本地地址；用「数据」页导入测试 JSON 或手动新建角色。没有内置示例角色/价格，首次打开空数据是正常现象。
- 用户脚本：将 `public/xxidle-tianji.user.js` 安装/更新到 Tampermonkey（或 Violentmonkey/ScriptCat），刷新游戏和站点页。脚本在 `document-start` 注入，修改脚本后必须刷新页面。
- 控制台排查：
  - `window.__TIANJI__.state` / `.market` / `.buildPayload()` / `.marketCache` / `.timer`
  - 站点页检查 GM 快照 key `tianji-snapshot-v1`、桥事件是否收到回复
  - 游戏页检查 WebSocket 是否仍连接；出现掉线优先怀疑是否发了非法包
- 通知：需要授予站点通知权限；Windows 通知会以站点来源显示。通知设置保存在本机，清理浏览器数据会重置。
- 若只能做静态构建验证而无法打开游戏，要在交付说明中明确「已验证命令」与「尚未手工验证的真实页面」两部分，不要声称已完成真实页面回归。

不要为了调试启动常驻开发服务器或第二实例；需要时用短时进程，验证完关闭。

## 12. 交付前清单

- [ ] 明确改了什么、影响哪些文件、是否需要用户重新安装用户脚本。
- [ ] `npm run check` 与 `npm run build` 通过（或明确写出失败原因）。
- [ ] 涉及数据游戏更新：校验数量、README 数据行、脚本价格副本、品质展开和映射都核对过。
- [ ] 涉及用户脚本/DOM/通知：真实游戏页验证过，且没有新增原始 WS 包。
- [ ] 涉及持久化：升版本并写迁移，旧数据不丢。
- [ ] 涉及用户可见行为：README/截图/页面提示同步更新。
- [ ] 没有提交 `dist/`、调试产物或无关改动；没有在未要求时 commit。

## 13. 已知缺口与易错点

- **装备词条**：脚本附带 `gearInstances`、`gearWear`、`carried`、`storage` 等字段，但站点还没把装备词条换算成最终命中/闪避/攻击/防御。
- **行情是个人快照**：不要把它当作全服实时价格；按需手动打开坊市，不要发批量行情请求。
- **品质变体依赖还原规则**：直接改 `game-data.json` 或 `buildQualityVariants` 很容易让制作页只剩普通品质；用当前动态导出的配方数量与制作页筛选做回归。
- **行情只能手动刷新**：脚本不发送 `market view` 查询，也不自动点击坊市；只提示用户手动打开一次坊市，再只读捕获客户端随后发出的 WS 帧。刷新页面后先显示 GM 快照里的缓存行情并注明时间。
- **站点/脚本版本不一致**：`validate:data` 会报错，先同步版本再排查其他问题。
- **浏览器存储**：用户数据在 `localStorage`，脚本设置通过 GM；清站点数据/换浏览器会丢用户配置，测试时不要拿真实用户数据做破坏性验证。

## 14. 修改本文件

当数据基线、版本、桥接协议、命令或关键约束变化时更新本文件；不要重复 README 里的长功能列表。这份文件的目标是让智能体在最少上下文内知道：什么不能做、去哪改、怎么验证、交付什么。
