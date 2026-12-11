import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(fs.readFileSync(path.join(root, 'src/data/game-data.json'), 'utf8'));
const fail = (message) => { console.error(`数据校验失败：${message}`); process.exitCode = 1; };

if (!Array.isArray(data.items) || data.items.length !== 527) fail(`基础物品数量异常：${data.items?.length}`);
if (!Array.isArray(data.works) || data.works.length !== 315) fail(`工作数量异常：${data.works?.length}`);
if (!Array.isArray(data.monsters) || data.monsters.length !== 106) fail(`妖兽数量异常：${data.monsters?.length}`);
if (!Array.isArray(data.skills) || data.skills.length !== 17) fail(`百艺数量异常：${data.skills?.length}`);
if (!Array.isArray(data.xpTable) || data.xpTable.length !== 241) fail(`经验表长度异常：${data.xpTable?.length}`);

const crafted = data.works.filter((work) => work.kind === 'crafting');
const withDegraded = crafted.filter((work) => work.degradedOutputs && Object.keys(work.degradedOutputs).length > 0);
if (crafted.length !== 292) fail(`制作工作数量异常：${crafted.length}`);
if (withDegraded.length === 0) fail('制作工作缺少降级产物定义');
crafted.forEach((work) => {
  if (!work.outputs || !Object.keys(work.outputs).length) fail(`${work.id} 缺少产物`);
});

const userScript = fs.readFileSync(path.join(root, 'public/xxidle-tianji.user.js'), 'utf8');
const userScriptVersion = /@version\s+([0-9.]+)/.exec(userScript)?.[1];
const versionSource = fs.readFileSync(path.join(root, 'src/version.ts'), 'utf8');
const siteScriptVersion = /export const SCRIPT_VERSION = '([0-9.]+)'/.exec(versionSource)?.[1];
if (!userScriptVersion) fail('用户脚本缺少 @version');
if (!siteScriptVersion) fail('src/version.ts 缺少 SCRIPT_VERSION');
if (userScriptVersion && siteScriptVersion && userScriptVersion !== siteScriptVersion) {
  fail(`用户脚本版本 ${userScriptVersion} 与站点 SCRIPT_VERSION ${siteScriptVersion} 不一致`);
}

if (!process.exitCode) {
  console.log(`数据校验通过：${data.items.length} 物品 / ${crafted.length} 制作工作 / ${data.monsters.length} 妖兽`);
}
