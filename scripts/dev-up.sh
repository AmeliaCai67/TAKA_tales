#!/bin/bash
# TAKA 本地开发一键起服：API(8000) + 播放器(8017) + 家长后台(5173)
# 用法：scripts/dev-up.sh [rebuild|restart-api]
# restart-api 只重启本仓库的 API；不会结束端口上的客户端或其他项目服务。
# ⚠️ 内测专属脚本：依赖 apps/api（FastAPI 后端）与 apps/parent（家长后台），
#    这两个是私有目录，**release-public.sh 发布的公开版不含**。公开版请直接用
#    demo/taka.html 体验，或 clone 私有库并自行配置后端。
set -e
cd "$(dirname "$0")/.."

# 公开版存在性检查：apps/api 与 apps/parent 缺失时明确提示，而不是在中途莫名失败
[ -d apps/api ] && [ -d apps/parent ] || {
    echo "✗ 这是内测脚本：apps/api 与 apps/parent 为私有目录，公开版不含。"
    echo "  公开版请直接打开 demo/taka.html 体验，或部署自己的后端。"
    exit 1
}

VENV="$PWD/packages/tts-pipeline/.venv/bin/python"

if [ "${1:-}" = "restart-api" ]; then
    api_pids=$(lsof -nP -tiTCP:8000 -sTCP:LISTEN 2>/dev/null || true)
    # Check every owner before stopping any process.
    for api_pid in $api_pids; do
        api_cwd=$(lsof -a -p "$api_pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
        api_command=$(ps -p "$api_pid" -o command=)
        if [ "$api_cwd" != "$PWD/apps/api" ] || [[ "$api_command" != *"uvicorn app.main:app"* ]]; then
            echo "✗ 8000 由非本仓库 API 占用，未停止任何服务。"
            exit 1
        fi
    done
    for api_pid in $api_pids; do kill -TERM "$api_pid"; done
    for api_wait in {1..50}; do
        lsof -nP -tiTCP:8000 -sTCP:LISTEN >/dev/null 2>&1 || break
        sleep 0.2
    done
    if lsof -nP -tiTCP:8000 -sTCP:LISTEN >/dev/null 2>&1; then
        echo "✗ API 未及时退出；未强制终止进程。"
        exit 1
    fi
fi

if [ "${1:-}" = "rebuild" ]; then
    # rebuild 先行：放早退检查之前，否则服务都在跑时 rebuild 参数被吞（2026-10-10 踩过）
    # player 走静态 dist（http.server 托管），改动需重建；parent 是 vite dev 实时编译，无需构建
    (cd apps/player && TAKA_LOCAL_PREVIEW=1 VITE_API_BASE=http://localhost:8000 VITE_TTS_ENDPOINT=http://localhost:8000/api/tts VITE_PARENT_URL=http://localhost:5173/parent/ npm run build)
fi

# 已起则直接报告
if lsof -nP -tiTCP:8000 -sTCP:LISTEN >/dev/null 2>&1 && lsof -nP -tiTCP:8017 -sTCP:LISTEN >/dev/null 2>&1 && lsof -nP -tiTCP:5173 -sTCP:LISTEN >/dev/null 2>&1; then
    echo "✓ 已在运行：API http://localhost:8000 | 播放器 http://localhost:8017 | 家长后台 http://localhost:5173/parent/"
    exit 0
fi

lsof -nP -tiTCP:8000 -sTCP:LISTEN >/dev/null 2>&1 || {
    # LLM_API_KEY 等在根 .env（gitignored）；source 后传给 uvicorn 子进程
    # A separate session survives a short-lived tool/terminal process group.
    (set -a; [ -f .env ] && . ./.env; set +a; "$VENV" - <<'PY'
import os
from pathlib import Path
import subprocess
import sys
root = Path.cwd()
(root / 'logs').mkdir(exist_ok=True)
env = dict(os.environ, PYTHONPATH=str(root / 'packages/tts-pipeline'))
with (root / 'logs/taka_api.log').open('a') as log:
    subprocess.Popen([sys.executable, '-m', 'uvicorn', 'app.main:app', '--port', '8000'],
                     cwd=root / 'apps/api', env=env, stdin=subprocess.DEVNULL,
                     stdout=log, stderr=log, start_new_session=True)
PY
    )
}
lsof -nP -tiTCP:8017 -sTCP:LISTEN >/dev/null 2>&1 || {
    (nohup python3 scripts/serve-player.py > /tmp/taka_player.log 2>&1 &)
}
lsof -nP -tiTCP:5173 -sTCP:LISTEN >/dev/null 2>&1 || {
    # 家长后台：vite dev（源码实时编译；/api 已由 vite.config.ts 代理到 8000，与生产 nginx 反代一致）。
    # 与 API 相同的 Popen 完全脱离方式（stdin=DEVNULL + 日志重定向 + start_new_session=True）：
    # 之前 nohup 后台子壳的进程组跟着宿主终端走，宿主任务一收尾端口 10-15 秒后就消失（验收实录）。
    # VITE_PLAYER_URL：「← 回到故事」的落点（生产同源 "/"，dev 是另一端口的播放器）
    "$VENV" - <<'PY'
import os
from pathlib import Path
import subprocess
root = Path.cwd()
env = dict(os.environ, VITE_PLAYER_URL='http://localhost:8017/')
with Path('/tmp/taka_parent.log').open('a') as log:
    subprocess.Popen(['npm', 'run', 'dev'], cwd=root / 'apps/parent', env=env,
                     stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                     start_new_session=True)
PY
}
sleep 3
curl -sf http://localhost:8000/health >/dev/null && echo "✓ API       http://localhost:8000  (日志 logs/taka_api.log)" || { echo "✗ API 启动失败，看 logs/taka_api.log"; exit 1; }
curl -s -o /dev/null http://localhost:8017/ && echo "✓ 播放器    http://localhost:8017  (日志 /tmp/taka_player.log)"
curl -s -o /dev/null http://localhost:5173/parent/ && echo "✓ 家长后台  http://localhost:5173/parent/  (日志 /tmp/taka_parent.log)"
echo
echo "重启 API：scripts/dev-up.sh restart-api"
