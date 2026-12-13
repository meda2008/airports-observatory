'use strict';

module.exports = [
  {
    slug: 'tls13-handshake-deep-dive',
    category: 'network-protocols',
    date: '2026-12-11',
    title: 'TLS 1.3 握手过程与 0-RTT 性能原理详解：从抓包字段看懂加密提速',
    summary: '对比 TLS 1.2 与 TLS 1.3 的握手往返次数、前向保密密钥交换机制、SNI 与 ALPN 协商细节，以及启用 0-RTT 时的重放攻击防护边界。',
    sections: [
      {
        heading: 'TLS 1.3 为什么比 TLS 1.2 少了一次完整往返',
        html: `<p>在跨国或高延迟移动网络中，一次 TCP + TLS 建连的耗时往往决定页面首屏体验。TLS 1.2 标准握手需要 <strong>2-RTT</strong>：客户端先发 <code>ClientHello</code> 协商加密套件，收到服务端证书与参数后，再额外花一个 RTT 交换密钥参数并确认 <code>Finished</code>，之后才能发送第一个 HTTP 请求。</p>
<p>TLS 1.3（RFC 8446）大幅精简了历史遗留的弱算法（移除了静态 RSA 密钥交换、CBC 模式、RC4、SHA-1），让客户端在第一个 <code>ClientHello</code> 中就直接携带最常用椭圆曲线（如 <code>X25519</code>）的 <code>key_share</code> 公钥。服务端收到后立刻算出共享密钥，在一个回包内同时发回 <code>ServerHello</code>、加密的证书链与 <code>Finished</code>，从而实现 <strong>1-RTT 完整握手</strong>，跨洋场景通常可直接省下 120~250ms 的建连延迟。</p>`
      },
      {
        heading: '用 openssl 命令实测站点 TLS 1.3 握手参数',
        html: `<p>排查线上 HTTPS 性能或证书链配置问题时，最直观的工具是 <code>openssl s_client</code>。通过下面这条命令可以一眼确认协议版本、协商曲线、ALPN（是否成功开启 <code>h2</code>）与证书链完整性：</p>
<pre><code>openssl s_client -connect vigorai.top:443 -servername vigorai.top -tls1_3 -alpn h2,http/1.1 &lt;/dev/null 2&gt;/dev/null \
  | grep -E "Protocol|Cipher|Server Temp Key|ALPN|Verify return code"
</code></pre>
<p>健康的现代站点通常会返回 <code>Protocol : TLSv1.3</code>、<code>Cipher : TLS_AES_256_GCM_SHA384</code> 或 <code>TLS_CHACHA20_POLY1305_SHA256</code>、<code>Server Temp Key: X25519</code> 以及 <code>Verify return code: 0 (ok)</code>。如果缺少中间证书，移动端浏览器可能会触发额外的 AIA 证书下载，拖慢首屏数百毫秒。</p>`
      },
      {
        heading: 'TLS 1.3 0-RTT 会话恢复的提速原理与重放风险',
        html: `<p>当客户端之前连接过同一站点并缓存了 <code>PSK</code>（预共享密钥）票据时，TLS 1.3 允许在第二次建连的 <code>ClientHello</code> 里直接附带加密的应用层数据（Early Data），即 <strong>0-RTT</strong>。但 0-RTT 有一个必须严肃对待的安全边界：<strong>它不具备防重放保护</strong>。</p>
<table>
  <thead><tr><th>请求类型</th><th>是否适合放行 0-RTT</th><th>工程处理建议</th></tr></thead>
  <tbody>
    <tr><td>幂等只读请求（GET 静态页、图片、CSS/JS）</td><td>适合</td><td>可安全享受 0-RTT 延迟收益。</td></tr>
    <tr><td>状态变更请求（POST 下单、扣款、改密码）</td><td>严禁直接放行</td><td>反向代理检测 <code>Early-Data: 1</code> 请求头后返回 <code>425 Too Early</code> 要求客户端重发。</td></tr>
  </tbody>
</table>`
      },
      {
        heading: '生产环境 TLS 调优清单',
        html: `<p>在 Caddy 或 Nginx 中配置 HTTPS 时，优先保证三点：第一，同时开启 TLS 1.2 与 TLS 1.3（放弃早已淘汰的 TLS 1.0/1.1）；第二，优先采用 ECDSA P-256 证书，其签名体积比 RSA-2048 更小，能减少握手阶段的分片概率；第三，开启 OCSP Stapling，让服务器定期缓存吊销状态随握手一并下发，避免客户端额外查询 CA 节点。</p>`
      }
    ]
  },
  {
    slug: 'http3-quic-vs-tcp',
    category: 'network-protocols',
    date: '2026-12-09',
    title: 'HTTP/3 与 QUIC 协议深度对比：弱网丢包场景为何优于传统 TCP',
    summary: '从队头阻塞（HOL Blocking）、连接迁移（Connection Migration）到运营商 UDP 限速边界，全面拆解 HTTP/3 与 HTTP/2 的真实差异。',
    sections: [
      {
        heading: 'HTTP/2 已经多路复用了，为什么还需要 HTTP/3',
        html: `<p>HTTP/2 在应用层解决了 HTTP/1.1 的并发连接数限制，允许在一条 TCP 连接上并行交错传输几十个静态资源流。但它把所有流都塞进了<strong>同一条有序的 TCP 字节流</strong>里，于是引入了更底层的传输层队头阻塞（TCP Head-of-Line Blocking）。</p>
<p>一旦网络出现 1%~2% 的随机丢包，哪怕丢失的只是一个小图标的 TCP 分段，操作系统内核也必须把后面已经到达的 CSS、JS 与 API 数据全部卡在接收缓冲区里等待重传。QUIC（RFC 9000）把传输层搬到了用户态 UDP 之上，为每个流独立编号和重传：<strong>某个流丢包只会影响该流本身，其他并行流照常交付给浏览器渲染</strong>。</p>`
      },
      {
        heading: 'HTTP/2（TCP+TLS）与 HTTP/3（QUIC）核心指标对照',
        html: `<table>
  <thead><tr><th>对比维度</th><th>HTTP/2 (TCP + TLS 1.3)</th><th>HTTP/3 (QUIC over UDP)</th></tr></thead>
  <tbody>
    <tr><td>首次建连耗时</td><td>TCP 1-RTT + TLS 1-RTT = 2 RTT</td><td>内置 TLS 1.3，首次 1 RTT，复用可 0 RTT</td></tr>
    <tr><td>弱网丢包影响</td><td>单包丢失阻塞整条连接上的所有流</td><td>流级独立重传，无跨流队头阻塞</td></tr>
    <tr><td>网络切换（Wi-Fi 切 5G）</td><td>四元组变化导致 TCP 连接中断重连</td><td>基于 Connection ID 实现无缝连接迁移</td></tr>
    <tr><td>运营商兼容风险</td><td>极高，几乎所有网络放行 TCP 443</td><td>部分企业防火墙或运营商对 UDP 443 限速/丢弃</td></tr>
  </tbody>
</table>`
      },
      {
        heading: '生产开启 HTTP/3 时必须注意的两个现实坑',
        html: `<p>虽然 Caddy 2 默认同时开启 HTTP/2 与 HTTP/3，但真正在云主机上跑出效果，需要核查两项基础设施细节：</p>
<ol>
  <li><strong>防火墙必须同时放行 UDP 443</strong>：很多云平台安全组默认只开了 TCP 80/443。如果不放行 UDP 443，浏览器看到响应头 <code>Alt-Svc: h3=":443"</code> 后尝试连接 QUIC 会静默超时再回退到 HTTP/2。</li>
  <li><strong>调大 Linux UDP 缓冲区</strong>：QUIC 在高吞吐传输时对内核 UDP socket 缓冲敏感，默认 212KB 很容易触发本地丢包，建议在 <code>/etc/sysctl.conf</code> 中适当调大：</li>
</ol>
<pre><code># 提升 QUIC/HTTP3 高并发吞吐的内核建议值
net.core.rmem_max=7500000
net.core.wmem_max=7500000
</code></pre>`
      },
      {
        heading: '验证 HTTP/3 是否真实生效',
        html: `<p>在支持 HTTP/3 的 <code>curl</code> 或 Chrome DevTools 的 Network 面板勾选 <code>Protocol</code> 列，刷新两次页面（首次通过 HTTP/2 获取 <code>Alt-Svc</code> 提示，第二次浏览器会自动竞速升级到 <code>h3</code>）。记住，永远保持 HTTP/2 与 HTTP/3 并存，让客户端在 UDP 受限网络下自动无感回退。</p>`
      }
    ]
  },
  {
    slug: 'dns-doh-dot-guide',
    category: 'network-protocols',
    date: '2026-12-06',
    title: 'DoH、DoT 与 DoQ 加密 DNS 选型指南：延迟、隐私与运维排查实操',
    summary: '系统对比 DNS-over-HTTPS、DNS-over-TLS 与 DNS-over-QUIC 的协议栈特征、端口形态、CDN 调度（EDNS Client Subnet）影响与排查命令。',
    sections: [
      {
        heading: '传统 UDP 53 明文 DNS 的两大隐患',
        html: `<p>在绝大多数默认网络配置里，浏览器访问网站前的第一步域名解析仍然走明文 UDP 53 端口。这意味着传输路径上的任何中间设备都可以轻松窃听你访问的域名列表，甚至篡改返回 IP（DNS 劫持或广告注入）。加密 DNS 通过把查询报文封装进 TLS 或 QUIC 加密通道，从根源上保证了域名解析的机密性与完整性。</p>`
      },
      {
        heading: 'DoH、DoT 与 DoQ 三种协议的技术差异',
        html: `<table>
  <thead><tr><th>协议</th><th>传输层与默认端口</th><th>特征与适用场景</th></tr></thead>
  <tbody>
    <tr><td>DoT (RFC 7858)</td><td>TCP 853 + TLS</td><td>协议开销小、部署简单，Android/路由器原生支持好；但 853 独立端口在严格企业网中易被拦截。</td></tr>
    <tr><td>DoH (RFC 8484)</td><td>TCP/UDP 443 + HTTPS</td><td>与普通 HTTPS 网页流量共用 443 端口，穿透性最好；所有主流现代浏览器均已内置。</td></tr>
    <tr><td>DoQ (RFC 9250)</td><td>UDP 853 + QUIC</td><td>兼具 1-RTT 建连与无队头阻塞，弱网下多次并发解析延迟最低，生态正快速普及。</td></tr>
  </tbody>
</table>`
      },
      {
        heading: '为什么开了加密 DNS 后，有些网站反而变慢了',
        html: `<p>这是运维中最常被忽略的副作用：<strong>CDN 就近调度失效</strong>。传统本地运营商 DNS 离你的出口 IP 很近，权威 DNS 能据此把你调度到同城或同省的 CDN 边缘节点。当你改用海外公共 DoH 且该服务出于隐私保护关闭了 <code>ECS（EDNS Client Subnet）</code> 时，国内或本地化 CDN 只能看到公共 DNS 服务器的出口位置，可能把你调度到跨省甚至跨国机房，导致下载速度大打折扣。</p>
<p>稳妥的做法是在本地路由器或自建 <code>AdGuard Home / mosdns / SmartDNS</code> 中做分流缓存：常用国内域名交给支持 ECS 的国内加密 DNS（如阿里 <code>dns.alidns.com</code>、腾讯 <code>doh.pub</code>），海外域名再交由 Cloudflare 或 Google DoH 解析，并合理设置最小 TTL 缓存以减少重复往返。</p>`
      },
      {
        heading: '用命令行快速验证加密 DNS 解析结果',
        html: `<p>Linux 与 macOS 下可用 <code>dig</code>（BIND 9.18+）或 <code>kdig</code> 直接测试 DoH/DoT 响应耗时与返回记录，排查是否出现解析异常：</p>
<pre><code># 测试 DoT 解析耗时
kdig -d @1.1.1.1 +tls-ca +tls-host=cloudflare-dns.com vigorai.top A

# 测试 DoH (JSON API) 响应
curl -s -H "accept: application/dns-json" "https://cloudflare-dns.com/dns-query?name=vigorai.top&type=A"
</code></pre>`
      }
    ]
  },
  {
    slug: 'bgp-anycast-latency-analysis',
    category: 'network-protocols',
    date: '2026-12-03',
    title: 'BGP 路由、Anycast 与跨境网络延迟优化：从 mtr 看懂网络抖动',
    summary: '讲解自治系统（AS）、BGP 选路原则、Anycast 任播加速机制，以及如何用 mtr / traceroute 准确区分真实丢包与路由器限速假象。',
    sections: [
      {
        heading: '为什么物理距离很近，延迟却突然飙到 200ms',
        html: `<p>互联网并非按直线距离传输数据包，而是由全球数万个自治系统（AS）通过 <strong>BGP（边界网关协议）</strong> 协商路由。BGP 选路的首要驱动力往往不是“物理距离最短”，而是商业结算关系（Peering 对等互联 vs Transit 付费转接）与 AS Path 跳数。如果两家相邻地区的运营商没有本地 IXP 互联，数据包就可能绕道美国西海岸或欧洲转一圈再回来，造成明显的“绕路高延迟”。</p>`
      },
      {
        heading: 'Anycast（任播）如何把全球访问延迟压到最低',
        html: `<p>Cloudflare、Google DNS、大型 CDN 普遍采用 <strong>BGP Anycast</strong>：在全球上百个机房同时广播同一个 IP 段。当用户发起请求时，BGP 路由表会自动将流量牵引到拓扑距离最近的可用机房。除了显著降低首包延迟，Anycast 还能在单个机房故障或遭遇流量攻击时，通过撤销该节点路由实现秒级自动切换，把故障影响限制在局部区域。</p>`
      },
      {
        heading: '如何正确解读 mtr 报告，避免误判“中间节点丢包”',
        html: `<p>排查跨境接口超时或晚高峰卡顿时，<code>mtr</code> 是比单纯 <code>ping</code> 更有价值的诊断工具：</p>
<pre><code># 连续发包 50 次，关闭 DNS 反查并以宽表格输出
mtr -rwzc 50 -n vigorai.top
</code></pre>
<p>阅读 mtr 报告有一条黄金法则：<strong>只看“持续向后传递的丢包”，忽略单一中间跳的丢包</strong>。因为很多骨干网核心路由器为了保护控制平面 CPU，会对 ICMP 响应做严格限速（Control Plane Policing），导致第 5 跳显示 40% 丢包，但第 6 跳直到终点都是 0% 丢包——这说明转发平面完全健康。真正代表网络拥堵的信号，是从某一跳开始<strong>往后每一跳直至目标主机都伴随持续丢包或延迟阶跃上升</strong>。</p>`
      },
      {
        heading: '应用层缓解跨境网络抖动的实用手段',
        html: `<p>当底层 BGP 路由不受个人控制时，工程上仍可通过三项措施明显改善终端体验：其一，开启 TCP BBR 拥塞控制算法替代传统的 Cubic，在轻度丢包的高带宽高延迟链路（Long Fat Network）上吞吐提升显著；其二，合理启用长连接复用（HTTP Keep-Alive / HTTP/2 / HTTP/3），减少频繁建连的 RTT 叠加；其三，把静态资源下沉至边缘 CDN，仅将必要的动态 API 回源。</p>
<pre><code># 检查并开启 Linux TCP BBR 拥塞控制
sysctl net.ipv4.tcp_congestion_control
echo "net.core.default_qdisc=fq" | sudo tee -a /etc/sysctl.conf
echo "net.ipv4.tcp_congestion_control=bbr" | sudo tee -a /etc/sysctl.conf
sudo sysctl -p
</code></pre>
<p>开启 BBR 后，建议在晚高峰同一时段连续抓取 3 次 <code>mtr</code> 与 <code>curl -w</code> 的 <code>time_connect / time_starttransfer</code> 指标，用数据而非体感确认优化是否真正落地。</p>`
      }
    ]
  }
];
