// LAN 真机验收专用 dev 配置（不进常规构建）：HTTPS 自签 + /api 全量代理（含 WS）。
// 起服：scripts/dev-lan.sh（生成证书、起 uvicorn 127.0.0.1:8000、本文件 0.0.0.0:8443）。
// 手机访问 https://<LAN-IP>:8443/?taka_voice_asr=1（首次；自签证书需手动信任一次）。
// 麦克风 getUserMedia 必须 secure context——纯 http 局域网地址会被 voiceCapable 判 unsupported。
import { defineConfig } from 'vite';
import { compressedAssets } from '../../scripts/vite-build';

export default defineConfig({
    base: './',
    server: {
        fs: { allow: ['../..'] },
        https: {
            key: '/tmp/taka-lan.key',
            cert: '/tmp/taka-lan.crt',
        },
        host: '0.0.0.0',
        port: 8443,
        strictPort: true,
        proxy: {
            // ASR 流式端点是 WS，必须 ws:true；其余 /api 原样转发到本机 API。
            // 8030：本 worktree 专用 API 端口——8000 常年被主检出 dev 栈占用（不带 asr.py）。
            '/api': { target: 'http://127.0.0.1:8030', changeOrigin: true, ws: true },
        },
    },
    plugins: [compressedAssets()],
});
