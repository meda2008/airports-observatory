'use strict';

module.exports = [
  {
    slug: 'caddy-reverse-proxy-https',
    category: 'linux-selfhost',
    date: '2026-12-11',
    title: 'Caddy 2 生产级反向代理实战：自动 HTTPS、安全响应头与多站点隔离',
    summary: '分享在单台 Linux 云主机上用 Caddy 2 托管静态站与多容器后端的配置模板，涵盖自动续签证书、安全响应头与热重载零中断流程。',
    sections: [
      {
        heading: '为什么越来越多自托管服务从 Nginx 转向 Caddy 2',
        html: `<p>在传统 Nginx 方案中，为了配齐自动 HTTPS、HTTP/2、HTTP/3 与合理的安全参数，往往需要同时维护 Certbot 定时任务、几十行 TLS 模板以及繁琐的站点配置文件。Caddy 2 把 ACME 证书自动申请与续签、TLS 1.3、HTTP/3 与 OCSP Stapling 全部做成开箱即用的默认能力，配置行数通常只有 Nginx 的四分之一，大大降低了人工改错导致的证书过期或停机风险。</p>`
      },
      {
        heading: '生产可用的多站点 Caddyfile 模板',
        html: `<p>在同一台服务器上同时托管静态内容站与反代容器服务时，强烈建议用 <code>handle</code> 分流不同路径，并统一注入基础安全响应头：</p>
<pre><code>(security_headers) {
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        X-Frame-Options "SAMEORIGIN"
        Referrer-Policy "strict-origin-when-cross-origin"
        -Server
    }
}

vigorai.top {
    import security_headers
    encode zstd gzip
    root * /srv/vigorai-site
    file_server
    try_files {path} {path}.html {path}/index.html =404
}
</code></pre>
<p>上述配置启用了 Zstd 与 Gzip 实时压缩，通过 <code>-Server</code> 隐藏版本标识，并利用 <code>try_files</code> 优雅支持无后缀或静态 HTML 路由。</p>`
      },
      {
        heading: '变更配置的零停机验证与热重载习惯',
        html: `<p>生产环境切忌改完 <code>Caddyfile</code> 就直接重启容器。规范的变更顺序是：先备份旧文件，再用 <code>caddy validate</code> 做静态语法校验，最后执行 <code>caddy reload</code> 实现毫秒级无感热加载：</p>
<pre><code>sudo cp /opt/caddy/Caddyfile /opt/caddy/Caddyfile.bak
sudo docker exec caddy caddy validate --config /etc/caddy/Caddyfile
sudo docker exec caddy caddy reload --config /etc/caddy/Caddyfile
</code></pre>`
      },
      {
        heading: '排查自动签发证书失败的三个常见原因',
        html: `<p>如果新加域名迟迟签不出 Let's Encrypt 或 ZeroSSL 证书，90% 集中在三类问题：第一，DNS A/AAAA 记录尚未生效或错误指向了旧 IP；第二，云主机安全组或系统防火墙未放行 TCP 80 端口（HTTP-01 校验必需）；第三，短时间内反复删除数据卷重签触发了 CA 速率限制。因此务必把 Caddy 的 <code>/data</code> 目录持久化挂载到宿主机，切勿随意清空。</p>`
      }
    ]
  },
  {
    slug: 'docker-compose-security-hardening',
    category: 'linux-selfhost',
    date: '2026-12-08',
    title: 'Docker Compose 生产安全加固清单：非 Root、能力裁剪与内网隔离',
    summary: '整理中小规模自托管项目最容易落地的 6 项 Docker 安全加固措施：非特权用户、cap_drop ALL、只读密钥挂载与前后端双网络隔离。',
    sections: [
      {
        heading: '默认 Docker 配置为什么在生产环境风险偏高',
        html: `<p>很多开发阶段随手写好的 <code>docker-compose.yml</code> 直接带到了生产环境：容器以 <code>root</code> 身份运行、所有服务挂在同一个默认桥接网络、数据库端口直接映射到 <code>0.0.0.0</code>、敏感令牌明文写在 <code>environment</code> 里。一旦面向公网的 Web 进程存在 RCE 或 SSRF 漏洞，攻击者几乎可以毫无阻力地横向访问内网数据库和宿主机元数据接口。</p>`
      },
      {
        heading: '核心容器加固配置范例',
        html: `<p>不需要引入复杂的 Kubernetes，仅在标准 Docker Compose 中加上下面几行声明，就能堵住绝大多数常见横向渗透路径：</p>
<pre><code>services:
  api:
    image: app:prod
    user: "1000:1000"
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    networks:
      - backend
    volumes:
      - app-data:/data
      - type: bind
        source: ./secrets/api-token
        target: /run/secrets/api-token
        read_only: true

networks:
  backend:
    internal: true
  egress:
</code></pre>`
      },
      {
        heading: '为什么把 API 放进 internal 网络极其有效',
        html: `<p>注意上面 <code>backend</code> 网络中的 <code>internal: true</code>。将持有核心数据库与凭据的 API 容器放在纯内网中，彻底断绝其主动发起外网连接的能力，即使应用层出现 SSRF 漏洞，攻击者也无法把数据外带到外部服务器。只有明确需要访问公网的独立 Worker（如定时采集器或 Webhook 推送进程）才额外接入 <code>egress</code> 网络，并通过带内部令牌的 HTTP 接口与 API 通信。</p>`
      },
      {
        heading: '日志轮转与端口绑定两个容易遗忘的细节',
        html: `<p>除了权限裁剪，生产 Compose 还要守住两条底线：一是把 Web 反代入口严格绑定在 <code>127.0.0.1:18080:8080</code>，仅允许宿主机上的 Caddy 转发，避免绕过 TLS 与 WAF 直打容器端口；二是给每个服务配置 <code>driver: local</code> 与 <code>max-size: 20m / max-file: 5</code> 的日志轮转策略，防止某天报错刷屏把云主机磁盘直接打满。</p>
<p>最后，为容器设置 <code>read_only: true</code> 根文件系统（仅对 <code>/tmp</code> 挂载 <code>tmpfs</code>）并显式配置 <code>healthcheck</code>，既能阻止攻击者向容器镜像内写入持久化木马，又能让 <code>depends_on: condition: service_healthy</code> 确保依赖服务真正就绪后再对外放量。</p>`
      }
    ]
  },
  {
    slug: 'sqlite-production-tuning',
    category: 'linux-selfhost',
    date: '2026-12-04',
    title: 'SQLite 生产环境调优指南：WAL 模式、并发锁处理与零停机备份',
    summary: '面向单机 Web 应用的 SQLite 生产实战：解析 WAL 日志模式、busy_timeout 防锁表、Node.js 原生 node:sqlite 用法与在线一致性热备。',
    sections: [
      {
        heading: '什么时候单机生产可以直接用 SQLite，而不是重型数据库',
        html: `<p>对于日活在数千到数万、读多写少、部署在单台云主机上的目录站、内容站或内部运营系统，独立维护 PostgreSQL 或 MySQL 往往带来额外的内存占用、连接池调优与升级负担。只要按生产规范开启 WAL 模式并管好写入事务，SQLite 完全可以提供亚毫秒级本地读取性能，且整个数据库就是单一文件，迁移与灾备极其轻量。</p>`
      },
      {
        heading: '上线前必设的四条 PRAGMA 调优参数',
        html: `<p>SQLite 默认的 <code>DELETE</code> 日志模式在写入时会阻塞所有并发读取，极易触发 <code>SQLITE_BUSY</code>。生产连接建立后，应第一时间执行以下四条初始化语句：</p>
<pre><code>PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
</code></pre>
<ul>
  <li><strong>journal_mode = WAL</strong>：允许多个读连接与单个写连接并行执行，读操作不再被写入阻塞。</li>
  <li><strong>synchronous = NORMAL</strong>：在 WAL 模式下兼顾崩溃安全性与磁盘写入吞吐，大幅降低 fsync 延迟。</li>
  <li><strong>busy_timeout = 5000</strong>：遇到瞬时写锁竞争时自动等待最多 5 秒重试，而不是立刻抛错。</li>
  <li><strong>foreign_keys = ON</strong>：SQLite 默认关闭外键约束，必须显式开启以保证引用完整性。</li>
</ul>`
      },
      {
        heading: '避免长事务与嵌套事务的两个常见编码坑',
        html: `<p>在 Node.js（如 Node 24 内置的 <code>node:sqlite</code> 的 <code>DatabaseSync</code>）中使用 SQLite 时，要牢记两点：第一，绝不要在 <code>BEGIN ... COMMIT</code> 事务内部发起网络请求（如 <code>fetch</code>）或执行耗时加密计算，事务只应包裹纯内存整理与 SQL 读写，保持在数毫秒内结束；第二，封装的写方法如果内部自带 <code>BEGIN</code>，外层批量调用时切忌再次包裹 <code>BEGIN</code>，否则会立刻抛出事务嵌套异常，需要改用 <code>SAVEPOINT</code> 或把事务边界统一上提到最外层。</p>`
      },
      {
        heading: '如何做在线零停机热备份（严禁直接 cp）',
        html: `<p>在 WAL 模式下，最新提交的数据可能还留在 <code>app.sqlite-wal</code> 文件里。直接用 <code>cp app.sqlite backup.sqlite</code> 极容易拷出一份损坏或缺失近期数据的库文件。正确做法是使用 SQLite 官方的在线热备命令 <code>VACUUM INTO</code> 或 <code>.backup</code>，生成完全一致的单文件快照后再压缩归档至对象存储：</p>
<pre><code>sqlite3 /data/app.sqlite "VACUUM INTO '/backups/app-$(date +%F).sqlite';"
sqlite3 /backups/app-$(date +%F).sqlite "PRAGMA integrity_check;"
</code></pre>
<p>定期对备份文件执行 <code>PRAGMA integrity_check;</code> 并在独立临时目录做恢复演练，才能确认备份在真正发生故障时拿得出来、用得上。</p>`
      }
    ]
  },
  {
    slug: 'tailscale-wireguard-mesh',
    category: 'linux-selfhost',
    date: '2026-12-01',
    title: 'WireGuard 与 Tailscale 组网实战：低延迟私有管理平面搭建指南',
    summary: '讲解如何用 Tailscale（基于 WireGuard）把云服务器 SSH 与后台管理口从公网彻底隐藏，实现点对点直连、ACL 隔离与密钥零暴露运维。',
    sections: [
      {
        heading: '为什么不应该把 22 端口和管理后台直接暴露给公网',
        html: `<p>任何一台新买的公网云主机，上线不到十分钟就会在 <code>/var/log/auth.log</code> 里出现成百上千次自动化 SSH 暴力扫描。即使关闭了密码登录、只保留公钥认证，开放公网管理端口仍然会暴露 SSH 版本指纹与后台登录接口。更现代的做法是<strong>把数据平面（公网 80/443 业务）与管理平面（SSH、数据库、内部监控）彻底分离</strong>。</p>`
      },
      {
        heading: 'WireGuard 内核态加密与 Tailscale 自动化穿透优势',
        html: `<p>原生 WireGuard 代码精简、运行在 Linux 内核态，相比传统 OpenVPN 延迟更低、CPU 占用更小且支持漫游重连。Tailscale 在 WireGuard 之上补齐了自动密钥轮换、NAT 打洞（直连失败时自动回退至就近 DERP 中继）与基于身份的 ACL 访问控制，让个人与小团队在几分钟内就能把家里开发机与多台云主机组成一张加密私有内网（<code>100.64.0.0/10</code>）。</p>`
      },
      {
        heading: '将云主机 SSH 收敛到私有网段的最小操作步骤',
        html: `<p>在确保 Tailscale 已经稳定连通且能通过 <code>100.x.y.z</code> 正常 SSH 登录后，再按以下步骤收紧防火墙，避免把自己锁在服务器外：</p>
<pre><code># 1. 在本地 ~/.ssh/config 配置稳定的内网别名与保活参数
Host oracle-prod
  HostName 100.x.y.z
  User ubuntu
  ServerAliveInterval 15
  ServerAliveCountMax 3

# 2. 在服务器仅允许 tailscale0 网卡访问 SSH 22 端口
sudo ufw allow in on tailscale0 to any port 22 proto tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
</code></pre>`
      },
      {
        heading: '日常运维中的保活与容灾建议',
        html: `<p>在跨国或不稳定 Wi-Fi 下通过私有网段执行长时间部署脚本时，建议在 SSH 客户端默认开启 <code>ServerAliveInterval</code> 与 <code>ConnectTimeout=10</code>，避免半开连接假死；同时保留云服务商自带的网页串口控制台（Serial Console）作为最后一道应急通道，确保即使网络配置失误也能在几分钟内恢复访问。</p>
<p>对于多人协作的小团队，还可以在 Tailscale 控制台中配置基于 Tag 的 ACL 规则：例如仅允许带有 <code>tag:ops</code> 的运维设备访问生产服务器的 22 与 8443 管理端口，而普通测试设备只能访问预发环境，将内网权限收敛到最小集合。</p>`
      }
    ]
  }
];
