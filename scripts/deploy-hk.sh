#!/usr/bin/env bash
# 核查镜 · 轻量服务器一键部署（Ubuntu 22.04 / 24.04，root 执行）
#
# 用法（在项目根目录）：
#   bash scripts/deploy-hk.sh                     仅 HTTP：http://<公网IP>:4173
#   bash scripts/deploy-hk.sh --sslip              应急 HTTPS：https://<ip-用横杠连接>.sslip.io
#   bash scripts/deploy-hk.sh demo.example.com     自有域名 + 自动 HTTPS 证书（Caddy）
#
# 说明：
#   - 需要项目根目录已有 .env.local（含 LLM_API_KEY 等变量），该文件不会进入镜像。
#   - 应用容器只监听本机 127.0.0.1:4173，公网流量由 Caddy 的 80/443 反向代理进入。
#   - 腾讯云轻量防火墙需放行 22；走 --sslip 或域名时放行 80、443；仅 HTTP 时放行 4173。
set -euo pipefail

MODE="${1:-}"
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

if [ ! -f .env.local ]; then
  echo "[x] 缺少 $ROOT/.env.local"
  echo "    先在本地把 .env.example 复制为 .env.local 填好 LLM_API_KEY 等变量，再 scp 到服务器项目根目录"
  exit 1
fi
if ! grep -qE '^LLM_API_KEY=.+' .env.local; then
  echo "[x] .env.local 里没有 LLM_API_KEY"
  exit 1
fi

# ---------- 1. Docker ----------
if ! command -v docker >/dev/null 2>&1; then
  echo "[1/4] 安装 Docker ..."
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
else
  echo "[1/4] Docker 已安装：$(docker --version)"
fi

# ---------- 2. 构建镜像 ----------
echo "[2/4] 构建镜像（首次约 2-4 分钟）..."
docker build -t hechajing:latest .

# ---------- 3. 启动应用容器 ----------
echo "[3/4] 启动应用容器 ..."
docker rm -f hechajing >/dev/null 2>&1 || true
docker run -d --name hechajing --restart unless-stopped \
  -p 127.0.0.1:4173:4173 \
  --env-file .env.local \
  hechajing:latest >/dev/null

for _ in $(seq 1 30); do
  if curl -fsS -m 2 http://127.0.0.1:4173/api/health >/dev/null 2>&1; then break; fi
  sleep 1
done
HEALTH="$(curl -fsS -m 3 http://127.0.0.1:4173/api/health || true)"
if [ -z "$HEALTH" ]; then
  echo "[x] 服务未就绪，查看日志：docker logs --tail 50 hechajing"
  exit 1
fi
echo "    健康检查：$HEALTH"

IP="$(curl -fsS -m 5 https://api.ipify.org 2>/dev/null || true)"

# ---------- 4. 对外入口 ----------
if [ -z "$MODE" ]; then
  echo "[4/4] 未指定域名：跳过 Caddy。"
  echo
  echo "访问地址（需在云控制台防火墙放行 4173/TCP）：http://${IP:-<公网IP>}:4173"
  echo "提示：语音输入需要 HTTPS；交材料前建议改用 --sslip 或绑域名。"
  exit 0
fi

if [ "$MODE" = "--sslip" ]; then
  if [ -z "$IP" ]; then echo "[x] 获取公网 IP 失败，请手动传入域名"; exit 1; fi
  DOMAIN="${IP//./-}.sslip.io"
else
  DOMAIN="$MODE"
fi

echo "[4/4] 启动 Caddy 反向代理：$DOMAIN ..."
cat > "$ROOT/Caddyfile.deploy" <<EOF
{
  admin off
  email admin@${DOMAIN}
}

${DOMAIN} {
  encode zstd gzip
  reverse_proxy 127.0.0.1:4173 {
    flush_interval -1
  }
  header {
    Strict-Transport-Security "max-age=31536000"
    -Server
  }
}
EOF

if ! command -v docker >/dev/null 2>&1; then echo "[x] docker 不可用"; exit 1; fi
docker rm -f caddy >/dev/null 2>&1 || true
docker run -d --name caddy --restart unless-stopped \
  --network host \
  -v "$ROOT/Caddyfile.deploy:/etc/caddy/Caddyfile:ro" \
  -v caddy_data:/data -v caddy_config:/config \
  caddy:2-alpine >/dev/null

echo "    等待证书签发（首次约 10-60 秒）..."
for _ in $(seq 1 20); do
  if curl -fsS -m 4 -o /dev/null "https://${DOMAIN}/" 2>/dev/null; then break; fi
  sleep 3
done

if curl -fsS -m 6 -o /dev/null "https://${DOMAIN}/" 2>/dev/null; then
  echo
  echo "上线成功：https://${DOMAIN}"
  echo "页面健康检查：$(curl -fsS -m 5 "https://${DOMAIN}/api/health" || true)"
else
  echo
  echo "[!] HTTPS 尚未探测成功。排查："
  echo "    1) 云控制台防火墙是否放行 80、443（sslip.io 证书走 80 端口验证）"
  echo "    2) docker logs --tail 30 caddy"
  echo "    3) http://${IP}:4173 此时仍可用（放行 4173 的前提下）"
  exit 1
fi

echo "记录：本次部署域名 ${DOMAIN}，提交材料前可用 curl -s https://${DOMAIN}/api/health 复核。"
