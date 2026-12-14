# 安全运行指南 — Airports Observatory

本文档描述 Airports Observatory 当前三服务架构（`web` / `api` / `collector`）的安全设计、运行规范与检查要点。

> **历史凭据脱敏说明**：早期诊断文档中曾残留的历史明文密码与实时验证码均已彻底移除并替换为脱敏占位说明（`[密码已脱敏]`、`[验证码已脱敏]`）。任何密码、令牌、Cookie 或一次性验证码严禁以明文形式提交至代码库、文档或日志中。

---

## 1. 三服务架构与容器隔离

系统采用职责分离的三服务架构运行：

- **`web`（前端与反向代理入口）**：对外暴露入口端口，负责静态资源托管与请求转发，不直接持有后端数据库或采集器凭据。
- **`api`（核心业务与状态服务）**：仅在内网监听并处理来自 `web` 与 `collector` 的受控请求，执行令牌校验与状态管理。
- **`collector`（浏览器采集运行时）**：独立运行采集任务，通过受控出站策略访问目标站点，并通过内部令牌向 `api` 上报结果。

### Docker Compose 安全基线
- **网络隔离**：`api` 与 `collector` 部署在内部隔离网络中，仅 `web` 暴露必要的对外端口，避免内部管理接口直接暴露于公网。
- **最小权限容器**：所有服务容器均配置 `cap_drop: [ALL]`，剥夺不必要的 Linux Capabilities，并结合非特权用户与最小文件系统权限运行。

---

## 2. 凭据挂载与令牌校验

- **`/run/secrets/*` 凭据挂载**：生产与容器化环境中，敏感凭据（如管理员令牌、内部服务令牌、采集所需密钥）统一通过 Docker Secrets 挂载至 `/run/secrets/*` 读取，避免通过明文环境变量或硬编码配置文件注入。
- **`adminToken !== internalToken` 强校验**：服务启动与请求鉴权阶段强制校验管理员令牌（`adminToken`）与内部服务间通信令牌（`internalToken`）必须互不相同。若两者相等或缺失，服务应拒绝启动或拒绝请求，防止内部采集通道被越权用于管理员操作。

---

## 3. 反向代理请求头剥离（Caddy）

- `Caddy` 与 `web.cjs` / `public-gateway.cjs` 在转发请求至上游 `api` 前，统一剥离客户端传入的不可信内部认证头或代理伪造头（`oai-authenticated-user-*`、`X-Forwarded-User`、`X-Remote-User` 以及公开域名的 `Authorization`），并在公开域名拦截 `/console*`、`/assistance*`、`/api/admin/*`、`/internal/*` 与 `/collector-health*`，防止请求头走私与越权访问。

---

## 4. 采集器出站防护（`browser-egress.cjs`）

- `collector` 通过 `browser-egress.cjs` 对浏览器与网络出站请求实施严格校验，防范 **DNS Rebinding** 与 **SSRF（服务端请求伪造）** 攻击：
  - 解析目标域名并校验实际解析出的 IP 地址，阻断对回环地址（`127.0.0.0/8`、`::1`）、私有内网网段（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`fc00::/7`）及链路本地/元数据地址（`169.254.0.0/16`、`fe80::/10`）的访问。
  - 在建立连接前完成地址安全判定，防止利用 DNS 重绑定绕过域名白名单。

---

## 5. 前端安全（防 XSS 与 HttpOnly 会话 Cookie）

- **使用 `textContent` 防 XSS**：前端渲染动态数据与用户输入时，统一使用 `textContent`（而非 `innerHTML`）写入 DOM 节点，阻断存储型与反射型 XSS 注入路径。
- **`HttpOnly` 会话 Cookie 与鉴权限流**：管理后台（`/console`）通过 `POST /api/admin/auth/login` 换取 `HttpOnly; SameSite=Strict`（HTTPS 下附加 `Secure`）会话 Cookie，令牌不写入 `localStorage` 或 `sessionStorage`；修改密码后立即轮换会话，并在网关 Basic Auth 与后台鉴权前实施 IP 失败限流（返回 `429` 与 `Retry-After`）。

---

## 6. 日常安全核查清单

1. 确认仓库与提交历史中不包含任何明文密码、API Key、Cookie 或验证码。
2. 确认 Compose 部署启用了网络隔离、`cap_drop: [ALL]` 以及 `/run/secrets/*` 凭据挂载。
3. 确认 `adminToken` 与 `internalToken` 独立生成且满足 `adminToken !== internalToken`。
4. 变更代码或文档后，执行 `npm run check` 与 `npm test` 验证语法与安全测试全部通过。

## 新增接口安全边界

- **后台会话与限流**：所有 `/api/admin/*`（含三服务自定义路由）统一支持 `Authorization: Bearer` 与 8 小时 `HttpOnly; SameSite=Strict` 会话 Cookie（`POST /api/admin/auth/login` / `logout`），并共享认证失败 `429` 限流保护。
- **公开写入与跳转收敛**：公开域名仅额外放行限流的 `POST /api/submissions`（每 IP 每小时 10 次、仅允许公开 HTTPS 域名、自动剥离第三方推广参数）和 `GET /go/:siteId`（仅允许跳转至目录已核验目标，杜绝开放重定向，附 `Referrer-Policy: no-referrer`）。
