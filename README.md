# Airports Observatory

机场套餐、条款与采集复核三服务单仓库（API + Collector + 同源公开目录/管理后台）。

仓库根目录即为唯一项目根与 Docker build 上下文。旧版 2026-11-02 纯静态站点产物及早期 `system/web/`、`system/public-site/`、`system/server.js` 已归档清理，不再保留。

## 仓库目录结构

```text
.
├── .github/ISSUE_TEMPLATE/evidence-correction.yml   # 社区公开证据更正模板
├── catalog/                                         # 公开种子目录与溯源基线（无私有归档）
├── collection/                                      # 逐站采集配置、配方、契约与解析器
├── deploy-service/                                  # 三服务容器编排、API、网关、public/ 前后台
│   ├── compose.three-services.yaml                  # 推荐：api / collector / web 三服务隔离拓扑
│   ├── compose.public-gateway.yaml                  # 公开前端/只读API/受鉴权后台网关叠加配置
│   ├── Dockerfile                                   # 基于仓库根目录构建，/app 运行期只读
│   ├── Caddyfile                                    # 同源前端与三服务反代加固模板
│   ├── three-services/                              # web.cjs、public-gateway.cjs、healthcheck 等
│   └── public/                                      # 同源公开目录（index.*）与管理控制台（console.*）
├── hosting/                                         # 部署防呆脚本（磁盘与镜像层预检）
├── lib/                                             # 公共领域库（含迁入的 core-view.mjs）
├── scripts/                                         # 采集计划、审计与校验工具
├── vigorai-site/                                    # 伴生工程技术站（vigorai.top，npm run build:vigorai）
└── tests/                                           # 单元测试与前端/网关安全回归测试
```

## 快速运行与构建

使用 Node.js 22.13+（推荐 Node 24）：

```powershell
npm ci
npm --prefix deploy-service ci
npm run check
node --test tests/three-services-web.test.cjs tests/public-gateway.test.cjs tests/three-services-packaging.test.cjs
```

以仓库根目录为 Docker build 上下文构建镜像，并查看三服务部署文档 [deploy-service/three-services/README.md](deploy-service/three-services/README.md) 与 [deploy-service/PRODUCT_SYSTEM.md](deploy-service/PRODUCT_SYSTEM.md)：

```powershell
docker build -f deploy-service/Dockerfile -t airports-observatory:local .
$env:MEASUREMENT_PROXY_PORT = '7890'
$env:WEBSITE_CREDENTIALS_FILE = './data/three-services/website-credentials.json'
docker compose -f deploy-service/compose.three-services.yaml config --services
node scripts/verify-deploy-catalog.cjs
```

Compose 示例值用于配置解析（相对 secret 挂载路径以 `deploy-service/` 目录为准）。启动前按三服务文档提供实际配置与私有挂载路径。离线目录检查使用临时 SQLite，比对原始目录与归档规则。

## 回归测试与历史原件

执行 `npm test` 前安装根目录和 `deploy-service` 的锁定依赖。需要真实 Chromium 的用例还需要本地浏览器：`npm --prefix deploy-service exec -- playwright install chromium`。

合成用例和仓库中的种子目录校验直接运行。历史重放用例需要测试指明的原件，通常位于 `work/`、`catalog/refresh/<日期>/`，或指定的 `deploy-service/data/` 历史数据库。缺件会显式标为跳过并列出具体路径，不能算作原件验证通过。使用获准的同版本归档恢复原件，不要提交正文、凭据或 SQLite 文件；输入存在时，原有内容和哈希断言仍然执行。

## 网关与安全隔离模式

- **公开前端域名（`PUBLIC_WEB_HOSTS`）**：仅同源提供公开只读页面与只读 `/api/*`（`/api/stats`、`/api/catalog`、`/api/search`、`/api/airports/Axxx` 等），支持 SSR SEO/GEO 页面（`/airports/:id`、`/guides/*`、`/methodology`、`/privacy`、`/terms`、`/contact`、`/robots.txt`、`/sitemap.xml`、`/llms.txt`、`/ads.txt`、可选 IndexNow/AdSense 与深浅色切换 `/theme-toggle.js`），强制剥离请求 `Authorization` 头，并拦截 `/console*`、`/assistance*`、`/api/admin/*`、`/internal/*`、`/collector-health*`。
- **公开只读 API 域名（`PUBLIC_API_HOST`）**：仅开放白名单只读接口并按 `FRONTEND_ORIGIN` 返回精确 CORS。
- **独立管理域名（`ADMIN_HOST`）**：需要高强度 `ADMIN_TOKEN`（Bearer/Basic）鉴权，拒绝跨站写请求，继续屏蔽 `/internal/*`。

## 脱敏与数据边界

- 所有个人邮箱占位常量已替换为 `collector@example.invalid`，文档中私有目录与后台示例域名均已脱敏；真实账号凭据、会话状态、代理配置与令牌须通过容器只读 secret 挂载或私有环境变量传入，严禁提交进源码或镜像。
- 公开目录展示仅反映已复核且保留来源边界的数据，材料更新不等于付费可用，未提供统一可比实测时不展示速度或稳定性排名。
- 如发现公开记录与原始来源存在偏差，请通过 `.github/ISSUE_TEMPLATE/evidence-correction.yml` 提交可公开复核的来源 URL 与观察时间（禁止提交账号、订阅链接、密码或付款资料）。

## 新增运营与选购能力

- **跨币种比价与快捷筛选**：公开目录支持 `currency=ALL`（按静态参考汇率折算 CNY 排序）、最低月流量（`minQuotaGB`）与支付方式（`payment`）筛选，套餐行与对比弹窗均提供直达外链按钮。
- **推荐链接自动提取与跳转统计**：公开外链经 `GET /go/:siteId` 跳转至已核验推荐链接（或官网回退）并记录脱敏日维度点击量；采集器登录后回传 `authorized_account_page` 证据时自动提取同源推荐链接，后台支持一键巡检死链（`POST /api/admin/referrals/check`）与覆盖率告警。
- **前台投稿与新机场自动发现**：公开首页提供限流投稿表单（`POST /api/submissions`，自动剥离第三方 AFF 参数），配合 `npm run discover:new`（`scripts/discover-new-airports.cjs`）将候选机场写入 `candidate_airports`，可在 `/console` 一键转正收录。
- **高效复核与主动告警**：支持 `POST /api/admin/review/batch` 批量批准、`POST /api/admin/review/auto-low-risk` 低风险价差自动放行，以及配置 `OPS_ALERT_WEBHOOK_URL` 推送去重 HTTPS 运维告警。
