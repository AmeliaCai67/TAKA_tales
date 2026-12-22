#!/bin/zsh
# LAN 真机验收一键起服（worktree 专用，与主检出 dev 栈并行不冲突）：
#   uvicorn 127.0.0.1:8030（带本 worktree 的 asr.py；密钥从主检出 .env 读，不落 worktree）
#   vite HTTPS 0.0.0.0:8443（自签证书 /tmp/taka-lan.{key,crt}，SAN 含 LAN IP）
# 手机访问：https://<LAN-IP>:8443/?taka_voice_asr=1（首次；证书手动信任 + 开关一次写好）
# 停服：kill $(cat /tmp/taka-lan-{api,web}.pid)
set -e
REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
API_PORT="${API_PORT:-8030}"
WEB_PORT="${WEB_PORT:-8443}"
PY="${PY:-/opt/homebrew/Caskroom/miniconda/base/bin/python}"
LAN_IP="${LAN_IP:-$(ifconfig 2>/dev/null | awk '/inet 192\.168\./{print $2; exit}')}"
: "${LAN_IP:?未找到 192.168.x.x 网卡}"

# 1) 自签证书（7 天；SAN 必须含手机将访问的 IP，否则部分内核直接拒）
if [[ ! -s /tmp/taka-lan.crt || $(find -t f /tmp/taka-lan.crt -mtime +6 2>/dev/null | wc -l) -gt 0 ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 7 \
    -keyout /tmp/taka-lan.key -out /tmp/taka-lan.crt \
    -subj "/CN=taka-lan" \
    -addext "subjectAltName=IP:${LAN_IP},DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1
fi

# 2) API（只绑回环：外部流量一律走 vite 代理，单源免 CORS）
cd "$REPO_ROOT/apps/api"
set -a; source "${TAKA_ENV:-$HOME/code/TAKA_tales/.env}"; set +a
PYTHONPATH="$REPO_ROOT/packages/tts-pipeline:$REPO_ROOT/apps/api" \
  nohup "$PY" -m uvicorn app.main:app --host 127.0.0.1 --port "$API_PORT" --log-level warning \
  >/tmp/taka-lan-api.log 2>&1 &
echo $! > /tmp/taka-lan-api.pid

# 3) 前端（HTTPS + /api 代理含 WS）；直起 vite 不走 npm predev，故事包同步必须手动补
cd "$REPO_ROOT/apps/player"
node scripts/sync-content.mjs >/dev/null
nohup "$REPO_ROOT/apps/player/node_modules/.bin/vite" \
  --config vite.config.lan.ts --port "$WEB_PORT" --logLevel warn \
  >/tmp/taka-lan-web.log 2>&1 &
echo $! > /tmp/taka-lan-web.pid

# 4) 就绪探测
for _ in {1..40}; do curl -sk -o /dev/null "https://127.0.0.1:$WEB_PORT/" && break; sleep 0.5; done
for _ in {1..40}; do curl -s -o /dev/null "http://127.0.0.1:$API_PORT/health" && break; sleep 0.5; done
echo "API:  http://127.0.0.1:$API_PORT  (pid $(cat /tmp/taka-lan-api.pid))"
echo "Web:  https://$LAN_IP:$WEB_PORT  (pid $(cat /tmp/taka-lan-web.pid))"
echo "手机: https://$LAN_IP:$WEB_PORT/?taka_voice_asr=1"
