import { defineConfig } from 'vite';
import { compressedAssets } from '../../scripts/vite-build';

export default defineConfig({
    base: './',
    // fs.allow 放开到仓库根：src 直接引入 packages/login-ui（两端共用的发码冷却逻辑，阻塞-2）
    server: {
        fs: { allow: ['../..'] },
        ...(process.env.TAKA_CH05_PREVIEW === '1' ? {host:'127.0.0.1',port:8942,strictPort:true,proxy:{'/api/naming':'http://127.0.0.1:8943','/api/tts':'http://127.0.0.1:8943','/api':'http://127.0.0.1:8000'}} : {}),
    },
    plugins: [compressedAssets()],
    build: {
        target: 'es2020',
        cssCodeSplit: true,
        rollupOptions: {
            // 预览页只给本地 dev 用；生产包只打主站，避免 mock「阿禾」和未上线章节占位被公网打开。
            input: 'index.html',
            output: { manualChunks: id => id.includes('/node_modules/i18next/') ? 'i18n-vendor' : undefined },
        },
    },
});
