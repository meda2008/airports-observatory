'use strict';

module.exports = [
  {
    slug: 'core-web-vitals-lcp-cls',
    category: 'web-seo-perf',
    date: '2026-12-12',
    title: 'Core Web Vitals 实战优化：消除 CLS 布局偏移与压缩 LCP 首屏时间',
    summary: '以真实 Web 页面排障为例，拆解 LCP、CLS、INP 三大核心网页指标的量化标准、常见元凶（广告位占位、无尺寸图片、阻塞脚本）与 CSS 修复代码。',
    sections: [
      {
        heading: '为什么 Core Web Vitals 既影响用户体验又影响搜索排名',
        html: `<p>Google 搜索与 Chrome 用户体验报告（CrUX）使用三项核心指标衡量页面真实加载体验：<strong>LCP（最大内容绘制，目标 ≤ 2.5 秒）</strong>、<strong>INP（交互到下一次绘制，目标 ≤ 200ms）</strong> 以及 <strong>CLS（累积布局偏移，目标 ≤ 0.1）</strong>。对内容站与工具站而言，哪怕后端接口很快，只要前端图片没写宽高、字体闪烁重排或第三方广告脚本把正文猛地往下顶，用户就会产生明显的卡顿与误触感。</p>`
      },
      {
        heading: '压缩 LCP 首屏时间的四个最高杠杆动作',
        html: `<p>优化 LCP 的核心是让浏览器在拿到 HTML 的第一毫秒就知道“首屏最重要的元素是什么”，并消除渲染阻塞链：</p>
<ul>
  <li><strong>服务端直出首屏关键内容</strong>：不要让首屏标题和核心段落等待前端 <code>fetch()</code> 回来才渲染。</li>
  <li><strong>给首屏主图加高优先级</strong>：为 Hero 图片显式标注 <code>fetchpriority="high"</code> 且不要加 <code>loading="lazy"</code>（懒加载只用于首屏以下图片）。</li>
  <li><strong>精简关键 CSS、推迟非必要脚本</strong>：统计、广告和辅助交互脚本统一使用 <code>async</code> 或 <code>defer</code>。</li>
  <li><strong>开启 Zstd/Brotli 压缩与 HTTP/2+</strong>：通常可将 HTML/CSS/JS 传输体积压缩 65%~80%。</li>
</ul>`
      },
      {
        heading: '彻底治理 CLS 布局偏移的实用 CSS 写法',
        html: `<p>CLS 飙升最常见的元凶是“未预设尺寸的媒体元素”和“异步加载后突然撑开的广告/横幅容器”。对所有 <code>&lt;img&gt;</code> 标签务必同时写上 <code>width</code> 与 <code>height</code> 属性，让浏览器在图片下载前就通过 <code>aspect-ratio</code> 预留出精确空间；对于第三方动态组件或未填充广告位，则应避免在深色模式下渲染出突兀的白底空框：</p>
<pre><code>/* 预留媒体比例避免重排 */
img { max-width: 100%; height: auto; }

/* 未填充的异步广告位平滑折叠，避免空白断层 */
ins.adsbygoogle[data-ad-status="unfilled"] {
  display: none !important;
}
</code></pre>`
      },
      {
        heading: '用 Chrome DevTools 做改动前后量化对比',
        html: `<p>每次发布前端改动后，建议在 Chrome 无痕模式下打开 DevTools → Performance / Lighthouse，选择 Mobile 模拟慢速 4G 网络复测 LCP 与 CLS。切记不要在装满浏览器插件的常规窗口里跑分，否则扩展注入脚本会严重扭曲测试结果。</p>
<p>同时在上线后持续观察 Google Search Console 的「核心网页指标」真实用户数据（CrUX）：实验室分数（Lighthouse）只反映单次模拟环境，而 CrUX 汇总的是过去 28 天真实访客在第 75 百分位（P75）的体验，二者结合排查才能确保线上体验稳步提升。</p>`
      }
    ]
  },
  {
    slug: 'structured-data-jsonld-guide',
    category: 'web-seo-perf',
    date: '2026-12-09',
    title: 'Schema.org JSON-LD 结构化数据实战：Article、Breadcrumb 与安全转义',
    summary: '讲解如何为技术内容站与目录站正确编写 JSON-LD 结构化数据，涵盖 Article、WebSite、BreadcrumbList 字段规范、防 XSS 转义与在线校验流程。',
    sections: [
      {
        heading: '结构化数据如何帮助搜索引擎与 AI 理解页面',
        html: `<p>普通 HTML 标签只能告诉爬虫视觉层级（哪里是标题、哪里是段落），而嵌入在 <code>&lt;script type="application/ld+json"&gt;</code> 中的 Schema.org 结构化数据，则用机器可直接解析的图谱格式明确声明：“这是一篇由谁在何时发布的原创技术文章”、“它在网站面包屑中的位置是什么”、“对应哪个组织实体”。这不仅有助于在 Google/Bing 触发富媒体摘要，也能显著提升生成式搜索（GEO）对权威来源的实体识别准确率。</p>`
      },
      {
        heading: '技术文章页最实用的双 Schema 组合',
        html: `<p>不要盲目堆砌与页面无关的 Schema 类型（Google 明确禁止标记页面上不可见的虚假评分或内容）。对原创技术文章页而言，<code>Article</code> 搭配 <code>BreadcrumbList</code> 是最干净、最稳妥的组合：</p>
<pre><code>{
  "@context": "https://schema.org",
  "@type": "Article",
  "headline": "文章标题",
  "datePublished": "2026-12-09",
  "dateModified": "2026-12-09",
  "inLanguage": "zh-CN",
  "author": { "@type": "Organization", "name": "VigorAI Tech" },
  "publisher": { "@type": "Organization", "name": "VigorAI Tech" }
}
</code></pre>`
      },
      {
        heading: '服务端拼装 JSON-LD 时绝对不能漏掉的安全转义',
        html: `<p>很多开发者直接写 <code>&lt;script type="application/ld+json"&gt;\${JSON.stringify(data)}&lt;/script&gt;</code>，这存在一个隐蔽的高危 XSS 漏洞：如果文章标题或描述里恰好包含 <code>&lt;/script&gt;</code> 字符串，浏览器 HTML 解析器会提前闭合脚本标签并执行后续任意脚本。正确做法是在序列化后统一把 <code>&lt;</code>、<code>&gt;</code> 与 <code>&amp;</code> 转义为 Unicode 序列：</p>
<pre><code>function safeJsonLd(data) {
  return JSON.stringify(data)
    .replace(/&lt;/g, '\\u003c')
    .replace(/&gt;/g, '\\u003e')
    .replace(/&amp;/g, '\\u0026');
}
</code></pre>`
      },
      {
        heading: '上线后的校验与维护原则',
        html: `<p>部署完成后，使用 Google Rich Results Test 与 Schema Markup Validator 抽检首页、栏目页与文章页，确保零语法错误且所有 <code>url</code>、<code>canonical</code> 与页面可见内容严格一致。每当文章发生实质性技术修订，同步更新页面可见的修改日期与 <code>dateModified</code> 字段。</p>
<p>建议将结构化数据断言直接写入项目的自动化单测（例如校验所有生成页面均包含合法 JSON、必需字段非空且无未转义标签），这样每次发版前就能自动拦住回归错误。</p>`
      }
    ]
  },
  {
    slug: 'ssr-vs-csr-crawlability',
    category: 'web-seo-perf',
    date: '2026-12-06',
    title: 'SSR 与 CSR 对搜索引擎抓取的影响：为什么纯前端渲染容易丢收录',
    summary: '深入对比服务端渲染（SSR/SSG）与客户端渲染（CSR）在 Googlebot、Bingbot 与 AI 爬虫中的抓取队列差异，给出渐进式架构改造方案。',
    sections: [
      {
        heading: '搜索引擎确实能执行 JS，但为什么 CSR 依然吃亏',
        html: `<p>很多前端开发者以为“Googlebot 和 Bingbot 现在都内置了 Chromium，所以纯单页应用（CSR）和静态 HTML 没区别”。在实际抓取流程中，搜索引擎普遍采用<strong>两阶段索引（Two-Wave Indexing）</strong>：第一阶段先抓原始 HTML 并立即解析正文、标题和链接；如果发现页面只是空壳 <code>&lt;div id="root"&gt;&lt;/div&gt;</code>，就需要把该 URL 塞进昂贵的无头浏览器渲染队列排队等待第二阶段执行。</p>
<p>对于权重尚低的新站，渲染队列预算非常紧张，轻则延迟数周才收录，重则因为接口超时或超时截断被直接判为“软 404”或“薄弱内容”。更关键的是，许多轻量化 AI 检索爬虫与社交媒体预览抓手（如 X、Telegram、Slack）根本不执行页面 JavaScript。</p>`
      },
      {
        heading: 'SSG、SSR 与 CSR 适用场景对比',
        html: `<table>
  <thead><tr><th>渲染模式</th><th>首包 HTML 内容</th><th>最适合的页面类型</th></tr></thead>
  <tbody>
    <tr><td>SSG（构建期静态生成）</td><td>完整正文、Meta 与 Schema</td><td>技术博客、文档站、帮助中心、合规页（速度最快、零后端故障）</td></tr>
    <tr><td>SSR（请求期服务端渲染）</td><td>实时数据库驱动的完整 HTML</td><td>高频变动的价格目录、详情页、动态专题榜单</td></tr>
    <tr><td>CSR（纯客户端渲染）</td><td>仅应用壳，数据靠异步 API</td><td>需要登录态的后台控制台、复杂交互式工作台</td></tr>
  </tbody>
</table>`
      },
      {
        heading: '排查页面对爬虫是否友好的两个 10 秒检查法',
        html: `<p>想快速确认你的站点在无 JS 环境下长什么样，不需要复杂工具，直接用 <code>curl</code> 拉取原始源码检查核心文本、唯一 <code>&lt;h1&gt;</code> 与 <code>&lt;title&gt;</code> 长度即可：</p>
<pre><code>curl -s https://vigorai.top/ | grep -iE "&lt;title|&lt;h1|canonical"
</code></pre>
<p>如果连主标题和核心段落都在原始 HTML 里看不到，或者前端 JS 在启动后把 <code>document.title</code> 改写成了过短的默认标题，就很容易在 Bing Webmaster Tools 或 Google Search Console 中触发索引警告。</p>`
      },
      {
        heading: '用 Sitemap 与 IndexNow 加速新页面发现',
        html: `<p>完成静态化或 SSR 改造后，把所有公开文章与栏目页汇总进标准的 <code>sitemap.xml</code>，并在 <code>robots.txt</code> 中显式声明 Sitemap 地址。针对必应等支持 <strong>IndexNow</strong> 协议的搜索引擎，可在每次发版后主动 POST 更新列表，将新文章的发现周期从数周缩短至数小时内。</p>
<p>同时注意保持内链结构清晰：首页直达栏目页，栏目页与文章底部的同栏目延伸阅读形成闭环，确保任意一篇新文章在 3 次点击之内即可被用户与爬虫触达，避免产生孤岛页面。</p>`
      }
    ]
  },
  {
    slug: 'web-security-headers-csp',
    category: 'web-seo-perf',
    date: '2026-12-02',
    title: '现代网站安全响应头配置指南：CSP、HSTS 与防点击劫持实操',
    summary: '逐项拆解 HSTS、Content-Security-Policy、X-Content-Type-Options、Referrer-Policy 的安全作用，并演示如何在严格 CSP 下兼容第三方脚本。',
    sections: [
      {
        heading: '安全响应头是成本最低的纵深防御层',
        html: `<p>即使后端业务逻辑写得再严谨，只要浏览器端缺少必要的 HTTP 安全响应头，站点依然容易受到 XSS 注入、MIME 类型嗅探、中间人降级和 iframe 点击劫持等攻击。配置安全响应头不需要改动业务代码，只需在反向代理（如 Caddy、Nginx）或应用网关层统一添加几行规则，就能显著抬高攻击门槛。</p>`
      },
      {
        heading: '生产站点推荐的基础安全响应头清单',
        html: `<table>
  <thead><tr><th>响应头</th><th>推荐值</th><th>防御目标</th></tr></thead>
  <tbody>
    <tr><td><code>Strict-Transport-Security</code></td><td><code>max-age=31536000; includeSubDomains</code></td><td>强制浏览器在一年内仅通过 HTTPS 访问，阻断 SSL 剥离降级攻击。</td></tr>
    <tr><td><code>X-Content-Type-Options</code></td><td><code>nosniff</code></td><td>禁止浏览器猜测响应 MIME 类型，防止伪装成图片的脚本被执行。</td></tr>
    <tr><td><code>X-Frame-Options</code></td><td><code>SAMEORIGIN</code></td><td>禁止第三方陌生站点将你的页面嵌进隐藏 iframe 实施点击劫持。</td></tr>
    <tr><td><code>Referrer-Policy</code></td><td><code>strict-origin-when-cross-origin</code></td><td>跨域跳转时仅传来源域名而不泄露完整路径与敏感查询参数。</td></tr>
  </tbody>
</table>`
      },
      {
        heading: '如何给静态站和含第三方脚本的页面配好 CSP',
        html: `<p><code>Content-Security-Policy（CSP）</code> 是防御 XSS 最强但也最容易“误杀自己”的响应头。如果你在后台管理台使用极严的 <code>script-src 'self'</code>，同时又在公开前台接入了第三方统计或广告脚本，千万不要把两套策略混为一谈——<strong>最佳做法是按路由/主机名分域隔离 CSP</strong>：管理台坚持零外部脚本，公开内容页只精确放行必需的受信任域名，并先用 <code>Content-Security-Policy-Report-Only</code> 观察控制台无拦截后再正式切换为强制模式。</p>`
      },
      {
        heading: '上线后用 curl 一键核验响应头',
        html: `<p>部署完网关或代理配置后，务必用 <code>curl -sI</code> 直接核对公网真实返回的响应头，确认没有被上层 CDN 覆盖或重复拼接出相互冲突的策略：</p>
<pre><code>curl -sI https://vigorai.top/ | grep -iE "strict-transport|content-security|x-content-type|x-frame|referrer-policy"
</code></pre>
<p>同时建议打开 Chrome DevTools 的 Console 与 Network 面板，检查是否存在 <code>Refused to load the script because it violates the following Content Security Policy directive</code> 报错，确保安全策略与合法前端功能（如字体、统计或广告脚本）完全兼容，不出现静默拦截。</p>`
      }
    ]
  }
];
