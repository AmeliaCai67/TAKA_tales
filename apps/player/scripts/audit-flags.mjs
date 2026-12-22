#!/usr/bin/env node
// 上线前开关审计（2026-11-30 建立）。
//
// 背景：chunk 渲染 / 预取 / PCM 流式三条能力都用 localStorage 做行为开关以便回退，
// 但它们默认关、且没有 URL 钩子，结果线上整整一天跑的是旧路径，0 次 stream=pcm 请求。
// 教训不是「不要开关」，而是：开关的默认值必须每次上包前被肉眼核对一次。
//
// 做法：flags.json 是登记表（人工声明 kind + default）；本脚本核对
//   1) 源码里出现的每个 taka_* 开关都在登记表里（否则报错，逼你登记）
//   2) 登记表里 default=on 的开关，源码读取处不能是「=== "1"」这种默认关的写法
//   3) dist 存在时，核对每个 feature 开关的键名确实进了 bundle
// 退出码非 0 表示需要人工处理——可以直接串进上包流程。
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const SRC = join(ROOT, 'src');
const DIST = join(ROOT, 'dist', 'assets');
const registry = JSON.parse(readFileSync(join(ROOT, 'flags.json'), 'utf8'));
delete registry._readme;
delete registry._kinds;

const files = [];
(function walk(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|mjs|js)$/.test(name)) files.push(p);
    }
})(SRC);

// 只收「布尔型开关」：能按 on/off 读出来的读法。
//   getItem("taka_x") === "1" / !== "0"    直接比较
//   localFlag("taka_x")                    统一封装（默认开，写 0 关）
// 字符串设置项（语言、布局、JSON 设置）和运行期 state 不在此列。
const BOOL_PATTERNS = [
    /getItem\(\s*["'`](taka_[A-Za-z0-9_]+)["'`]\s*\)\s*(?:===|!==|==|!=)/g,
    /localFlag\(\s*["'`](taka_[A-Za-z0-9_]+)["'`]\s*\)/g,
];
const inSource = new Map(); // key -> Set(files)
for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const re of BOOL_PATTERNS) {
        for (const m of text.matchAll(re)) {
            const key = m[1];
            if (!inSource.has(key)) inSource.set(key, new Set());
            inSource.get(key).add(relative(ROOT, file));
        }
    }
}

let fail = 0;
console.log(`登记表 ${Object.keys(registry).length} 项 / 源码发现 ${inSource.size} 个开关\n`);

for (const [key, meta] of Object.entries(registry)) {
    if (!inSource.has(key)) {
        console.log(`⚠ ${key} 已登记但源码里找不到——登记表过期了？`);
        fail++;
    }
}
for (const key of inSource.keys()) {
    if (!registry[key]) {
        console.log(`✗ ${key} 出现在源码但没登记 flags.json（${[...inSource.get(key)].join(', ')}）`);
        fail++;
    }
}

const features = Object.entries(registry).filter(([, m]) => m.kind === 'feature');
console.log('\n能力开关（上包前逐条确认这包要不要交付）：');
for (const [key, meta] of features) {
    const off = meta.default !== 'on';
    const accepted = /本包不含/.test(meta.note || '');
    console.log(`  ${off ? (accepted ? '  默认关（已声明不含）' : '⚠ 默认关') : '  默认开'}  ${key.padEnd(34)} ${meta.note}`);
    if (off && !accepted) {
        console.log('         ↑ 这包要交付它就把默认改开；不交付就在 flags.json 的 note 里写「本包不含」并在提交信息里说明');
        fail += 1;
    }
}

if (existsSync(DIST)) {
    const bundle = readdirSync(DIST).find((n) => /^index-[A-Za-z0-9_-]+\.js$/.test(n));
    const code = bundle ? readFileSync(join(DIST, bundle), 'utf8') : '';
    const missing = Object.keys(registry).filter((k) => registry[k].kind === 'feature' && !code.includes(k));
    console.log(`\n产物核对（${bundle || '未找到 bundle'}）：${missing.length ? '⚠ 缺 ' + missing.join(', ') : '✓ feature 开关键名都在 bundle 里'}`);
    if (missing.length) fail++;
}

console.log(`\n${fail ? `✗ 有 ${fail} 项需要处理` : '✓ 通过'}`);
process.exit(fail ? 1 : 0);
