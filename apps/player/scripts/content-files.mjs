/** Source masters and iCloud conflict copies must never become public story assets. */
export function isPublishedName(name) {
    if (name.startsWith('_')) return false;
    if (name === '.DS_Store') return false;
    if (/ [2-9](?:\.|$)/.test(name)) return false;
    // 2026-11-10：内容包目录里的开发产物也不能进发布目录——章节目录下的 README、
    // Daisy 提示词（prompts.*.md，服务端从 content/ 读、前端不需要）、离线审核页、
    // 检查脚本、集成状态文件。过去只挡 `_` 前缀，ch05 因此把 9 个文件带进了 dist。
    if (/\.(md|py|html)$/i.test(name)) return false;
    if (name === 'integration.json') return false;
    return true;
}
