import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(fs.readFileSync(path.join(root, 'src/data/game-data.json'), 'utf8'));
const fail = (message) => { console.error(`数据校验失败：${message}`); process.exitCode = 1; };

if (!Array.isArray(data.items) || data.items.length !== 365) fail(`基础物品数量异常：${data.items?.length}`);
if (!Array.isArray(data.works) || data.works.length !== 283) fail(`工作数量异常：${data.works?.length}`);
if (!Array.isArray(data.monsters) || data.monsters.length !== 63) fail(`妖兽数量异常：${data.monsters?.length}`);
if (!Array.isArray(data.skills) || data.skills.length !== 17) fail(`百艺数量异常：${data.skills?.length}`);
if (!Array.isArray(data.xpTable) || data.xpTable.length !== 241) fail(`经验表长度异常：${data.xpTable?.length}`);

const crafted = data.works.filter((work) => work.kind === 'crafting');
const withVariants = crafted.filter((work) => work.qualityVariants && Object.keys(work.qualityVariants).length > 1);
if (crafted.length !== 231) fail(`制作工作数量异常：${crafted.length}`);
if (withVariants.length !== 167) fail(`带品质变体的制作工作数量异常：${withVariants.length}`);
withVariants.forEach((work) => {
  ['ordinary', 'uncommon', 'rare', 'epic', 'legendary'].forEach((quality) => {
    if (!work.qualityVariants?.[quality]?.outputs || !Object.keys(work.qualityVariants[quality].outputs).length) {
      fail(`${work.id} 缺少 ${quality} 变体产出`);
    }
  });
});

if (!process.exitCode) {
  console.log(`数据校验通过：${data.items.length} 物品 / ${crafted.length} 制作工作 / ${withVariants.length} 组品质变体`);
}
