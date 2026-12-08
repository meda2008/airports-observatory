# 运行指南 — Airports Observatory

从项目根目录执行以下命令。原生运行需要 Node.js 22.13+（推荐 Node.js 24）。以下本地示例使用 Bash，并避开旧服务的 `8080`、`8081` 和数据库。

```bash
npm ci
```

## 1. 原生三服务

先创建一个新的私有临时目录及三个不同的随机令牌文件；不要使用现有生产 SQLite 或令牌。将输出的 `OBS_STATE` 路径复制到后续每个终端，保留引号（Windows 上也要限制目录和文件 ACL）。

```bash
OBS_STATE="$(node -e 'const fs=require("node:fs"), path=require("node:path"), os=require("node:os"), crypto=require("node:crypto"); const dir=fs.mkdtempSync(path.join(os.tmpdir(),"airports-native-")); for(const name of ["admin-token","internal-token","proxy-token"]) fs.writeFileSync(path.join(dir,name),crypto.randomBytes(32).toString("base64url"),{flag:"wx",mode:0o600}); process.stdout.write(dir)')"
printf '%s\n' "$OBS_STATE"
```

分别在不同终端，从项目根目录启动 API 和 Web。先等 API 的 `/ready` 返回 `200`，再启动 Web。独立 API 监听 `127.0.0.1:18080`，页面和同源 `/api/*` 访问 `127.0.0.1:18081`；不能让二者都用默认的 `8080`。

```bash
# 终端 1：内部 API；启动前设置 OBS_STATE 为上面输出的目录。
AIRPORTS_STARTUP_MODE=local-seed HOST=127.0.0.1 PORT=18080 STORE_FILE="$OBS_STATE/airports.sqlite" \
  ADMIN_TOKEN_FILE="$OBS_STATE/admin-token" INTERNAL_TOKEN_FILE="$OBS_STATE/internal-token" \
  PROXY_TOKEN_FILE="$OBS_STATE/proxy-token" \
  npm run start:api
```

```bash
# 终端 2：先检查 API，再启动 Web。
curl -fsS http://127.0.0.1:18080/ready
HOST=127.0.0.1 PORT=18081 API_ORIGIN=http://127.0.0.1:18080 PROXY_TOKEN_FILE="$OBS_STATE/proxy-token" npm start
```

只验证页面与 API 不需要启动采集器。若已经准备经批准的账号文件和独立测速代理，可在第三个终端安装并启动采集器；将 `CREDENTIALS_FILE`、`MIHOMO_BINARY`、`MIHOMO_CONFIG`、`MEASUREMENT_SECRET_DIR` 和 `MEASUREMENT_PROXY_PORT` 设置为对应的私有输入与已验证的本机代理端口。缺少测速运行时会降级，启动进程不等于允许采集或测速。

```bash
npm ci --prefix deploy-service
npm --prefix deploy-service exec -- playwright install chromium
INTERNAL_API_URL=http://127.0.0.1:18080 INTERNAL_TOKEN_FILE="$OBS_STATE/internal-token" \
  STANDALONE_OUTPUT_DIR="$OBS_STATE/web-evidence" STANDALONE_SESSION_DIR="$OBS_STATE/browser-sessions" \
  COLLECTOR_OUTBOX_DIR="$OBS_STATE/outbox" npm run start:collector
```

旧的单进程 Web/API 入口仅供兼容，使用单独的临时数据库路径（不要与三服务共用），并在旧进程未占用的端口运行：

```bash
HOST=127.0.0.1 PORT=18082 STORE_FILE="$OBS_STATE/legacy.sqlite" npm run start:standalone
```

## 2. Docker Compose

根目录没有默认 Compose 文件。每次显式指定 `-f deploy-service/compose.three-services.yaml`；不要与旧的 `deploy-service/compose.yaml` 叠加。API 只在容器 `backend` 网络监听 `8080`，采集器不发布端口，只有 Web 发布宿主机回环端口（默认 `127.0.0.1:8081`）。

从项目根目录构建独立标签；完整三服务需要包含 Chromium 及其依赖的 `collector-full`。只验证 API/Web 可改用 `runtime-lite` 并只启动 `api web`。构建完整镜像需要获取基础镜像和锁定的运行依赖，不会采集机场站点。

```bash
export AIRPORTS_IMAGE=airports-observatory:local-check
export WEB_PORT=18081
# 仅本地空库演练；不要用于恢复库。-p 将两个卷分别限定在该项目。
export AIRPORTS_STARTUP_MODE=local-seed

docker build -f deploy-service/Dockerfile --target collector-full -t "$AIRPORTS_IMAGE" .
```

启动前配置 `ADMIN_TOKEN_FILE`、`INTERNAL_TOKEN_FILE`、`PROXY_TOKEN_FILE`、`WEBSITE_CREDENTIALS_FILE`、`MEASUREMENT_AUTH_DIR`、`MEASUREMENT_PROXY_CONFIG`、`MIHOMO_BINARY_FILE` 的私有主机路径（容器 UID/GID `1000:1000` 必须可读），以及 `MEASUREMENT_PROXY_PORT`。相对绑定路径以 Compose 文件目录 `deploy-service/` 为准；即使只启动 `api web`，Compose 插值仍要求设置 `WEBSITE_CREDENTIALS_FILE` 和 `MEASUREMENT_PROXY_PORT`，但不会挂载采集器输入。生产恢复应先准备并验证规范 SQLite 备份，不能用仓库目录基线替代原生产数据。权限及恢复说明见 [三服务部署说明](deploy-service/three-services/README.md)。

```bash
docker compose -p airports-local-check -f deploy-service/compose.three-services.yaml config --services
docker compose -p airports-local-check -f deploy-service/compose.three-services.yaml up -d
docker compose -p airports-local-check -f deploy-service/compose.three-services.yaml ps
docker compose -p airports-local-check -f deploy-service/compose.three-services.yaml exec -T api node deploy-service/three-services/healthcheck.cjs /ready
# 完成本地验证后只停这组容器，不删除其卷。
docker compose -p airports-local-check -f deploy-service/compose.three-services.yaml down
```

容器入口是部署运行时，不包括依赖完整源码、`scripts/`、`work/` 及注入浏览器的旧 `collection/workflow.mjs`。目录基线来自版本管理中的 `catalog/` 与归档规则，不使用备用压缩包。旧 Compose 和 Caddy TLS 见 [兼容部署](deploy-service/README.md)。

## 3. 本地检查

```bash
npm run check
npm test
```

已在本机构建 `runtime-lite` 时，可用该镜像运行隔离验收。测试容器不联网、不映射端口、不挂载宿主机文件；数据只写入临时内存文件系统。

```bash
D04_TEST_IMAGE="$AIRPORTS_IMAGE" RUN_MEASUREMENT_COMPOSE_VALIDATION=1 \
  node --test tests/three-services-packaging.test.cjs tests/measurement-sidecar-compose.test.cjs
```

## 4. 常用只读接口

下列路径通过 Web 或直接访问内部 API。生产目录由已验证恢复的 SQLite 快照及后续复核事实生成；仓库中的发布基线仅供本地空库显式初始化。私有原文不直接公开下载。

- `GET /health`：响应进程存活；不代表目录或采集已就绪。
- `GET /ready`：API 检查目录发布，Web 另检查公共静态资源和 API 就绪；未准备好时返回 `503`。
- `GET /collector-health`：仅内部 API 且需要采集器令牌，区分采集开关与心跳；采集器容器还会以 Chromium 离线渲染测试页。暂停时也可健康，不表示已获准采集。
- `GET /api/stats`：目录及证据统计。
- `GET /api/catalog?scope=all&view=card&page=1&limit=12`：分页目录；可选 `q`、`payment`、`refund`、`price` 等筛选条件。
- `GET /api/airports/:id`：单条目录详情与公开证据字段（`id` 形如 `A001`）。
- `GET /api/search?criterion=cheap&view=plans&page=1`：按已核实报价查询套餐。
- `GET /api/changes?page=1&limit=50`：已复核事实变更（`limit` 最大 `200`）。
- `GET /api/measurement-status`：独立测速模块状态，不代表已有可比较实测。
- `GET /airports/:id` 和 `GET /guides`：服务端渲染的机场档案与选购专题。
- `GET /robots.txt`、`GET /sitemap.xml` 和 `GET /llms.txt`：公开索引。可在 API 进程中设置 `PUBLIC_ORIGIN` 指定这些索引和页面的规范网址。

## 5. 管理发现任务和候选入库

三服务管理接口 `GET /api/admin/discovery/tasks/:jobId` 使用发现任务创建响应中的 `jobId`，需要管理员认证。它只读已有任务状态（排队、运行、完成或阻塞）、检查点及已保存结果，不重跑任务，不返回原文或租约令牌。未知任务返回 `404`。

新机场候选发现脚本只在操作员显式运行时工作，不随 API、Web 或采集器启动。`npm run discover:new` 单次试跑默认公共仓库搜索；需要已配置且可联网的 `gh`。离线试跑使用本地文本：`npm run discover:new -- --file /path/to/retained.txt`。候选只进入待审核池，不会自动批准或发布。

需要定时入库时，在具有数据目录访问权限的受信主机上运行以下命令，并将路径替换为**已经初始化的应用 SQLite 文件**。也可去掉 `--interval-minutes` 交给已有的系统定时器执行单次入库；不要同时启用两种调度。容器 API 本身不需要安装 `gh` 或开放外网。

```bash
node scripts/discover-new-airports.cjs --db /path/to/airports.sqlite --interval-minutes 1440
# 可另加 --file /path/to/retained.txt，仅重复导入本地文本，不进行外部搜索。
```

定时进程立即运行一次，随后按指定分钟数执行（范围 `1`–`10080`），停止进程即可停调度。每次结果写标准输出，失败写标准错误并在下一周期重试；单次运行遇到参数错误返回 `2`，遇到搜索、输入、存储故障或候选入库拒绝返回 `1`。成功但无新候选仍返回 `0`。

## 采集器运行边界（后台托管 vs 手工运维 CLI）

- **后台托管主干（`/console` + `standalone-worker` + `standalone-collector.cjs`）**：生产常规采集与定时巡检入口，逐站读取 `collection/site-collectors/<siteId>.json` 与后台配置（支持 `fields` 中启用 `referral`、`referralRoute` 与 `useMasterAccountFallback`），遇 Cloudflare / 验证码按断点停机不绕过。
- **手工运维 CLI（`scripts/collect-referrals.cjs`、`scripts/admit-harvested-referrals.cjs`、`scripts/backfill-missing-fields.cjs`）**：仅用于批量排查、离线留存证据挖掘或专项补齐，不替代后台托管调度。
