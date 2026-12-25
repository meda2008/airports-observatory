# 国内晚高峰轻量探针部署指南

`scripts/domestic-probe.cjs` 是零外部依赖的 Node.js 探针脚本，适合跑在家里 NAS（群晖 / 绿联 / 飞牛）、软路由（OpenWrt / iStoreOS）或国内 NAT 小鸡上，定时通过本地代理通道实测各机场节点的**晚高峰可用率、延迟、小文件吞吐与出口 IP 纯净度/解锁**，并幂等上报到 OCI `api`。

## 1. 配置文件示例（`probe-config.json`）

### 模式 A：Clash / Mihomo 单端口自动切换（推荐）
如果你本地已经在跑 Mihomo/Clash（混合代理端口 `http://127.0.0.1:7890`，控制 API `http://127.0.0.1:9090`），建一个专用策略组（如 `ProbeSelect`），探针会自动逐个切换节点并测速：

```json
{
  "probeId": "cn-sh-ct-home01",
  "region": "CN-SH",
  "isp": "ChinaTelecom",
  "network": "上海电信家宽",
  "apiUrl": "http://127.0.0.1:18080/internal/probes/ingest",
  "tokenFile": "/etc/airports-probe/internal-token",
  "outboxDir": "/var/lib/airports-probe/outbox",
  "proxyUrl": "http://127.0.0.1:7890",
  "clashApiUrl": "http://127.0.0.1:9090",
  "clashSelector": "ProbeSelect",
  "speedBytes": 524288,
  "probeQuality": false,
  "targets": [
    {
      "siteId": "A001",
      "nodeLabel": "香港 IEPL 01",
      "declaredCountryCode": "HK",
      "clashNodeName": "WgetCloud-HK-01",
      "probeQuality": true
    },
    {
      "siteId": "A002",
      "nodeLabel": "日本 01",
      "declaredCountryCode": "JP",
      "clashNodeName": "Tag-JP-01"
    }
  ]
}
```

### 模式 B：每个机场独立本地代理端口
如果不使用 Clash API 切换，直接在每个 `target` 里写各自的 `proxyUrl` 即可（去掉 `clashApiUrl`/`clashSelector`/`clashNodeName`）。

> **流量控制说明**：默认 `speedBytes` 为 `524288`（512 KB），上限 4 MB；如果只想测连通性与延迟、不消耗测速流量，设为 `0`。

## 2. 安全回传到 OCI（任选其一）

`vpn.vigorai.top` 公开入口默认拦截 `/internal/*` 与 `/api/admin/*`。国内探针推荐以下两种回传通道：

1. **SSH 隧道 / Tailscale 直连 OCI `api`（推荐）**：
   - 将 OCI `api` 的内部端口通过 SSH 本地转发或 Tailscale 暴露给本机 `127.0.0.1:18080`。
   - `apiUrl` 填 `http://127.0.0.1:18080/internal/probes/ingest`，令牌使用 OCI 的 `internal-token`（`PROBE_TOKEN` 或 `tokenFile`）。
2. **通过独立管理域名（`adminHost`）HTTPS 上报**：
   - `apiUrl` 填 `https://<你的admin域名>/api/admin/measurements/remote-ingest`，令牌使用 `admin-token`。

## 3. 试跑与定时调度

```bash
# 1. 本地干跑验证（不上报，打印实测 JSON）
node scripts/domestic-probe.cjs --config /etc/airports-probe/probe-config.json --dry-run

# 2. 单次实测并上报
node scripts/domestic-probe.cjs --config /etc/airports-probe/probe-config.json --once
```

**推荐 Cron（重点覆盖国内晚高峰 20:00–23:45，每 15 分钟一次；其余时段每小时一次）**：

```cron
*/15 20-23 * * * node /opt/airports-observatory/scripts/domestic-probe.cjs --config /etc/airports-probe/probe-config.json --once >> /var/log/airports-probe.log 2>&1
10 0-19 * * * node /opt/airports-observatory/scripts/domestic-probe.cjs --config /etc/airports-probe/probe-config.json --once >> /var/log/airports-probe.log 2>&1
```

## 4. 查看上报状态

在管理端调用：
```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" "https://<你的admin域名>/api/admin/measurements/remote-probes?windowDays=7"
```
返回所有已注册探针的最近心跳时间，以及各机场 7 天全天/晚高峰可用率、延迟 P10/P50/P90、下载速率 P50 和 `eligibleForPeakRanking` 达标状态。
