# collage 离线工具

这两份脚本不进默认测试，也不把 PNG 放进 `apps/player/public/assets/`。

故事包里的图片目录是 `content/stories/<包 id>/collage/`。播放器按 `baseUrl + collage/<id>.png` 加载。文件不在时，舞台留下色块。

## 自动走完前奏

`test/e2e/collage-pv.mjs` 打开已经跑着的播放器，地址带 `?taka_pre_sequence=1&taka_pv=1`。`taka_pv` 只对这一次页面加载生效，不写 `localStorage`，也不进 `flags.json`。

它在竖屏 1080×1920 里按 12fps 截图，存到 `test/e2e/.artifacts/collage-pv/`。这个目录已被忽略。合成命令写在脚本顶部，脚本自己不调用 FFmpeg。

```bash
TAKA_TEST_URL=http://127.0.0.1:5173/ node test/e2e/collage-pv.mjs
```

## 撕纸边

`paper_edge.py` 读取一张 PNG。没有输入文件，或没有 `rembg`，就打印「跳过」并退出 0。去底之后沿不透明边缘膨胀 3px 米白，写回该故事包的 `collage/`。

```bash
python3 scripts/collage/paper_edge.py content/stories/ch01-wind/collage/prop_coral_left.png
```
