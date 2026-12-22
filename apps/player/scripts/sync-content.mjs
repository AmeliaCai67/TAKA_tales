import { isPublishedName } from "./content-files.mjs";
// 构建/开发前把仓库级故事包同步进 public/（public/stories 不入库，单一事实源在 content/）
// 并生成书架索引 index.json（书架页列出全部故事；加新故事 = content/stories 下加目录）
// 规则：「_」开头的文件/目录不发布（母带/源文件，如 ch01-wind/_src/风声-钱塘江原录-2026.m4a）
import { cpSync, rmSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../../../content/stories/", import.meta.url));
const dst = fileURLToPath(new URL("../public/stories/", import.meta.url));

rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
cpSync(src, dst, { recursive: true, filter: (s) => isPublishedName(basename(s)) });

const stories = [];
for (const dir of readdirSync(dst)) {
    try {
        const j = JSON.parse(readFileSync(dst + dir + "/story.json", "utf-8"));
        // 多语言（2026-08-28 i18n）：探测 story.<lang>.json，内联各语言 title/summary（书架切换用）
        const langs = [];
        const alt = {};
        for (const f of readdirSync(dst + dir)) {
            const m = f.match(/^story\.([a-z-]+)\.json$/i);
            if (!m) continue;
            try {
                const tj = JSON.parse(readFileSync(`${dst}${dir}/${f}`, "utf-8"));
                langs.push(m[1]);
                alt[m[1]] = {
                    title: tj.title || j.title,
                    summary: tj.summary || "",
                    // 成就墙/记忆库面板的 en 文案（2026-08-28 修：面板按语言取 alt，不再只有中文）
                    achievements: (tj.achievements || []).map(a => ({ id: a.id, name: a.name, icon: a.icon, desc: a.desc })),
                    codexEntries: (tj.codex?.entries || []).map(e => ({ ...e, image: `stories/${dir}/${e.image}` })),
                };
            } catch { /* 坏译文包不阻塞主包 */ }
        }
        stories.push({
            id: j.id,
            title: j.title,
            summary: j.summary || "",
            cover: j.cover ? `stories/${dir}/${j.cover}` : "",
            achIds: (j.achievements || []).map(a => a.id),
            // 成就墙用：内联成就定义（id/图标/名称/描述），避免整包拉取
            achievements: (j.achievements || []).map(a => ({ id: a.id, name: a.name, icon: a.icon, desc: a.desc })),
            // 记忆库面板用：内联词条（图片路径拼完整），避免整包拉取
            codexEntries: (j.codex?.entries || []).map(e => ({ ...e, image: `stories/${dir}/${e.image}` })),
            langs,
            alt,
        });
    } catch { /* 非故事目录，跳过 */ }
}
writeFileSync(dst + "index.json", JSON.stringify({ stories }, null, 1));
console.log(`✓ content/stories → apps/player/public/stories（index.json：${stories.length} 个故事）`);

// 选项贴纸清单：只列真实存在的 .webp/.png，前端按清单请求，零 404 噪音（美术放图即自动收录）
const stickerDir = fileURLToPath(new URL("../public/assets/choice-stickers/", import.meta.url));
mkdirSync(stickerDir, { recursive: true });
const stickerFiles = readdirSync(stickerDir)
    .filter(name => /\.(webp|png)$/i.test(name) && isPublishedName(name))
    .sort();
writeFileSync(stickerDir + "manifest.json", JSON.stringify({ files: stickerFiles }, null, 2) + "\n");
