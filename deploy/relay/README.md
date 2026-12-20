# Linux 上的独立 HTTPS 中继

适用于有独立域名、可以直达 TCP 443 的 Linux 主机。已在 Ubuntu 24.04 上用 Caddy 2.11.9 和本机测试 CA 验证。中继只监听回环地址。独立的 Caddy 进程负责 HTTPS，使用 TLS-ALPN-01 申请和续期证书，不监听 80。仅转发 `GET /link/wait` 和 `GET /link/join`。

如果已有 HTTPS 反向代理或隧道可用，只需运行中继并按[配对指南](../../docs/pairing.md#自建公网中继)设置转发，不要再启动第二个代理占用同一地址。

## 准备

1. 选用空闲子域名，添加指向主机公网 IP 的 A 记录。只有 IPv6 也可直达时才添加 AAAA。直连会公开服务器地址。优先使用固定公网 IP。
2. 确认入站 TCP 443 仅对目标主机放行。用 `ip -br address` 和 `sudo ss -ltnp 'sport = :443'` 核对本地网卡及端口。云平台做地址转换时，绑定网卡实际持有的内网地址。若其他服务已绑定通配地址或同一网卡的 443，先解决冲突，保留既有服务。
3. 在服务器的同一目录准备与平台匹配的 `lifeagent`、经官方校验的 `caddy`、本目录中的 Caddyfile 和两个 service 文件。首次启动代理前确认接受所用证书机构的服务条款。

## 首次安装

以下命令仅用于全新部署。先检查是否有同名目录或服务。已有部署升级前备份二进制和配置，复用注册密钥和证书目录。

```sh
sudo install -d -m 755 /opt/lifeagent-relay /etc/lifeagent-relay
sudo install -m 755 lifeagent caddy /opt/lifeagent-relay/
sudo install -m 644 Caddyfile /etc/lifeagent-relay/
sudo install -m 644 lifeagent-relay.service lifeagent-relay-https.service /etc/systemd/system/
sudo sh -ec 'umask 077
  set -C
  key=$(openssl rand -hex 32)
  printf "LIFEAGENT_RELAY_SECRET=%s\n" "$key" > /etc/lifeagent-relay/relay.env'
sudoedit /etc/lifeagent-relay/domain.env
```

在 `domain.env` 中替换以下示例域名与本地网卡地址。只填域名，不含协议或路径。注册密钥只放在 `relay.env`，仅分发给受信任的 Hub 管理员。

```ini
LIFEAGENT_RELAY_HOST=relay.example.org
LIFEAGENT_RELAY_BIND=192.0.2.10
```

```sh
sudo systemctl daemon-reload
sudo systemctl start lifeagent-relay lifeagent-relay-https
sudo systemctl is-active lifeagent-relay lifeagent-relay-https
sudo journalctl -u lifeagent-relay-https -n 30 --no-pager
```

## 验收和回退

从外网用实际域名检查证书，保留 curl 默认的证书验证。管理页面预期返回 404，缺少注册密钥的请求预期返回 403。

```sh
url=https://relay.example.org
curl -sS -o /dev/null -w '%{http_code}\n' "$url/pairing"
curl -sS -o /dev/null -w '%{http_code}\n' -H 'X-Pair-Route: 123456789' "$url/link/wait"
```

从[工作台设备配对](../../docs/pairing.md#自建公网中继)完成注册、两端核对和连接。确认目标 Hub 能读取测试记录并在撤销后失去访问。仅在需要长期运行且验收通过后执行 `sudo systemctl enable lifeagent-relay lifeagent-relay-https`。

停用时执行 `sudo systemctl disable --now lifeagent-relay-https lifeagent-relay`。保留 `/etc/lifeagent-relay` 和 `/var/lib/lifeagent-relay-https` 供恢复。永久撤下主机前移除专用 DNS 记录和防火墙规则，避免公网 IP 被重新分配后仍收到请求。
