'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ORIGIN = 'https://vigorai.top';
const ADSENSE_CLIENT = 'ca-pub-7838791321754720';
const ADSENSE_PUB = 'pub-7838791321754720';
const INDEXNOW_KEY = 'f4c8a9e2b7d14036a5e8c2f91b6d4a73';
const SITE_NAME = 'VigorAI Tech · 工程与网络技术专栏';
const AUTHOR_NAME = 'VigorAI 编辑部（后端与网络工程组）';

const CATEGORIES = [
  {slug: 'ai-engineering', name: 'AI 工程与效率', desc: '大模型本地部署、MCP 协议、多 Agent 协作与 AI API 网关架构实践。'},
  {slug: 'network-protocols', name: '网络协议与架构', desc: 'TLS 1.3、HTTP/3 QUIC、加密 DNS 与 BGP 跨境延迟排查原理解析。'},
  {slug: 'linux-selfhost', name: 'Linux 运维与自托管', desc: 'Caddy 2、Docker 安全加固、SQLite 生产调优与 WireGuard 内网组网。'},
  {slug: 'web-seo-perf', name: 'Web 性能与搜索技术', desc: 'Core Web Vitals、JSON-LD 结构化数据、SSR 抓取与安全响应头实战。'}
];

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeLd(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function countChars(html) {
  return String(html || '').replace(/<[^>]+>/g, '').replace(/\s+/g, '').length;
}

function layout({title, description, canonical, ogType = 'website', currentNav = '', jsonLd = [], bodyHtml}) {
  const ldHtml = jsonLd.map((d) => `  <script type="application/ld+json">${safeLd(d)}</script>`).join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="icon" href="/favicon.ico" sizes="any">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="${esc(canonical)}">
  <meta property="og:type" content="${esc(ogType)}">
  <meta property="og:site_name" content="${esc(SITE_NAME)}">
  <meta property="og:locale" content="zh_CN">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(canonical)}">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <meta name="google-adsense-account" content="${ADSENSE_CLIENT}">
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}" crossorigin="anonymous"></script>
  <link rel="alternate" type="application/rss+xml" title="${esc(SITE_NAME)} RSS" href="${ORIGIN}/rss.xml">
  <link rel="stylesheet" href="/styles.css">
  <script src="/theme.js"></script>
${ldHtml}
</head>
<body>
  <header class="site-header">
    <div class="wrap header-inner">
      <a class="brand" href="/"><span class="brand-mark" aria-hidden="true">V</span><span>VigorAI Tech</span></a>
      <nav class="main-nav" aria-label="主导航">
        <a href="/"${currentNav === 'home' ? ' aria-current="page"' : ''}>首页</a>
${CATEGORIES.map((c) => `        <a href="/category/${c.slug}.html"${currentNav === c.slug ? ' aria-current="page"' : ''}>${esc(c.name)}</a>`).join('\n')}
        <a href="/about.html"${currentNav === 'about' ? ' aria-current="page"' : ''}>关于</a>
        <a href="https://vpn.vigorai.top/" target="_blank" rel="noopener noreferrer">机场比价 ↗</a>
        <button id="theme-toggle" class="theme-toggle" type="button" aria-label="切换明暗主题">深色</button>
      </nav>
    </div>
  </header>
  <main>
${bodyHtml}
  </main>
  <footer class="site-footer">
    <div class="wrap footer-grid">
      <div>
        <strong>VigorAI Tech</strong> · 原创 AI 工程、网络协议与 Linux 自托管技术笔记。<br>
        <span>© 2026 VigorAI Tech · 所有文章均基于真实开发与生产运维实践整理。</span>
      </div>
      <div class="footer-right">
        <div class="footer-links">
          <a href="https://vpn.vigorai.top/" target="_blank" rel="noopener noreferrer">机场比价 ↗</a>
          <a href="/about.html">关于我们</a>
          <a href="/contact.html">联系方式</a>
          <a href="/privacy.html">隐私政策</a>
          <a href="/terms.html">使用条款</a>
          <a href="/rss.xml">RSS</a>
          <a href="/sitemap.xml">Sitemap</a>
        </div>
        <div class="footer-social" aria-label="关注我们">
          <a class="social-pill" href="https://x.com/willi29230" target="_blank" rel="noopener noreferrer" aria-label="X (@willi29230)"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg><span>X</span></a>
          <a class="social-pill" href="https://www.youtube.com/@vigor-gpt" target="_blank" rel="noopener noreferrer" aria-label="YouTube (@vigor-gpt)"><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="currentColor"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg><span>YouTube</span></a>
          <a class="social-pill" href="https://www.tiktok.com/@meda.williams" target="_blank" rel="noopener noreferrer" aria-label="TikTok (@meda.williams)"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="currentColor"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-2.88 2.5 2.89 2.89 0 0 1-2.89-2.89 2.89 2.89 0 0 1 2.89-2.89c.28 0 .54.04.79.1v-3.5a6.37 6.37 0 0 0-.79-.05A6.34 6.34 0 0 0 3.15 15a6.34 6.34 0 0 0 6.34 6.34 6.34 6.34 0 0 0 6.34-6.34V8.87a8.16 8.16 0 0 0 4.76 1.52v-3.4a4.85 4.85 0 0 1-1-.3z"/></svg><span>TikTok</span></a>
        </div>
      </div>
    </div>
  </footer>
</body>
</html>
`;
}

function renderCard(p, catMap) {
  const cat = catMap.get(p.category);
  return `        <a class="post-card" href="/posts/${esc(p.slug)}.html">
          <div class="post-meta"><span>${esc(cat?.name || p.category)}</span><span>·</span><span>${esc(p.date)}</span><span>·</span><span>约 ${p.readMin} 分钟</span></div>
          <h3>${esc(p.title)}</h3>
          <p>${esc(p.summary)}</p>
        </a>`;
}

function build() {
  const root = __dirname;
  const dist = path.join(root, 'dist');
  fs.rmSync(dist, {recursive: true, force: true});
  fs.mkdirSync(path.join(dist, 'posts'), {recursive: true});
  fs.mkdirSync(path.join(dist, 'category'), {recursive: true});

  fs.copyFileSync(path.join(root, 'styles.css'), path.join(dist, 'styles.css'));
  fs.copyFileSync(path.join(root, 'theme.js'), path.join(dist, 'theme.js'));

  const articleFiles = fs.readdirSync(path.join(root, 'articles')).filter((f) => f.endsWith('.cjs')).sort();
  const posts = [];
  for (const file of articleFiles) {
    const list = require(path.join(root, 'articles', file));
    for (const p of list) {
      const charCount = countChars(p.sections.map((s) => s.heading + s.html).join(''));
      if (charCount < 1000) {
        throw Error(`Article ${p.slug} is too short (${charCount} chars < 1000)`);
      }
      posts.push({...p, charCount, readMin: Math.max(4, Math.round(charCount / 320))});
    }
  }
  posts.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  const catMap = new Map(CATEGORIES.map((c) => [c.slug, c]));

  // 1. Homepage
  const homeLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: SITE_NAME,
      url: `${ORIGIN}/`,
      inLanguage: 'zh-CN',
      description: '专注 AI 工程化、现代网络协议、Linux 自托管运维与 Web 性能优化的原创中文技术专栏。'
    },
    {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'VigorAI Tech',
      url: `${ORIGIN}/`,
      sameAs: ['https://x.com/willi29230', 'https://www.youtube.com/@vigor-gpt', 'https://www.tiktok.com/@meda.williams']
    }
  ];
  const homeSections = CATEGORIES.map((cat) => {
    const list = posts.filter((p) => p.category === cat.slug);
    return `    <section class="section-block" id="${cat.slug}">
      <div class="wrap">
        <div class="section-head">
          <h2><a href="/category/${cat.slug}.html">${esc(cat.name)}</a></h2>
          <p>${esc(cat.desc)}</p>
        </div>
        <div class="card-grid">
${list.map((p) => renderCard(p, catMap)).join('\n')}
        </div>
      </div>
    </section>`;
  }).join('\n');

  const homeHtml = layout({
    title: `${SITE_NAME} — AI 开发、网络协议与 Linux 生产运维实战`,
    description: '专注 AI 工程化落地、TLS 1.3 / HTTP/3 网络协议原理、Caddy / Docker / SQLite 生产自托管与 Web 性能优化的原创中文技术专栏。',
    canonical: `${ORIGIN}/`,
    currentNav: 'home',
    jsonLd: homeLd,
    bodyHtml: `    <section class="hero">
      <div class="wrap">
        <p class="eyebrow">ORIGINAL ENGINEERING NOTES · ${posts.length} 篇深度实战指南</p>
        <h1>面向开发者的 AI 工程、现代网络协议与生产运维笔记</h1>
        <p class="hero-sub">拒绝搬运与洗稿。每篇文章围绕真实架构与排障场景展开，提供可验证的命令、配置清单与性能边界说明。</p>
        <div class="pillar-bar">
${CATEGORIES.map((c) => `          <a class="pillar-chip" href="/category/${c.slug}.html">${esc(c.name)} (${posts.filter((p) => p.category === c.slug).length})</a>`).join('\n')}
        </div>
      </div>
    </section>
${homeSections}`
  });
  fs.writeFileSync(path.join(dist, 'index.html'), homeHtml, 'utf8');

  // 2. Category pages
  for (const cat of CATEGORIES) {
    const list = posts.filter((p) => p.category === cat.slug);
    const canonical = `${ORIGIN}/category/${cat.slug}.html`;
    const html = layout({
      title: `${cat.name} · ${SITE_NAME}`,
      description: cat.desc,
      canonical,
      currentNav: cat.slug,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: `${cat.name} · VigorAI Tech`,
          description: cat.desc,
          url: canonical
        },
        {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            {'@type': 'ListItem', position: 1, name: '首页', item: `${ORIGIN}/`},
            {'@type': 'ListItem', position: 2, name: cat.name, item: canonical}
          ]
        }
      ],
      bodyHtml: `    <section class="hero">
      <div class="wrap">
        <div class="breadcrumb"><a href="/">首页</a> / ${esc(cat.name)}</div>
        <h1>${esc(cat.name)}</h1>
        <p class="hero-sub">${esc(cat.desc)}</p>
      </div>
    </section>
    <section class="section-block">
      <div class="wrap">
        <div class="card-grid">
${list.map((p) => renderCard(p, catMap)).join('\n')}
        </div>
      </div>
    </section>`
    });
    fs.writeFileSync(path.join(dist, 'category', `${cat.slug}.html`), html, 'utf8');
  }

  // 3. Article pages
  for (const p of posts) {
    const cat = catMap.get(p.category);
    const canonical = `${ORIGIN}/posts/${p.slug}.html`;
    const toc = p.sections.map((s, idx) => `          <li><a href="#sec-${idx + 1}">${esc(s.heading)}</a></li>`).join('\n');
    const prose = p.sections.map((s, idx) => `      <h2 id="sec-${idx + 1}">${esc(s.heading)}</h2>\n${s.html}`).join('\n');
    const related = posts.filter((x) => x.slug !== p.slug && x.category === p.category).slice(0, 3);
    const vpnCallout = (p.category === 'ai-engineering' || p.category === 'network-protocols')
      ? `      <aside class="author-box" style="margin-top:20px;border-left:3px solid var(--accent);">
        <strong>延伸工具 · 机场观察台（vpn.vigorai.top）</strong><br>
        如需对比海外 AI API 访问与跨境网络服务的公开套餐标价、多币种折算、流媒体与支付退款条款，可查看我们维护的独立目录：<a href="https://vpn.vigorai.top/" target="_blank" rel="noopener noreferrer">机场观察台 · vpn.vigorai.top ↗</a>。
      </aside>\n`
      : '';
    const html = layout({
      title: `${p.title} · VigorAI Tech`,
      description: p.summary,
      canonical,
      ogType: 'article',
      currentNav: p.category,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: p.title,
          description: p.summary,
          datePublished: p.date,
          dateModified: p.date,
          inLanguage: 'zh-CN',
          mainEntityOfPage: canonical,
          author: {'@type': 'Organization', name: AUTHOR_NAME, url: `${ORIGIN}/about.html`},
          publisher: {'@type': 'Organization', name: 'VigorAI Tech', url: `${ORIGIN}/`}
        },
        {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            {'@type': 'ListItem', position: 1, name: '首页', item: `${ORIGIN}/`},
            {'@type': 'ListItem', position: 2, name: cat.name, item: `${ORIGIN}/category/${cat.slug}.html`},
            {'@type': 'ListItem', position: 3, name: p.title, item: canonical}
          ]
        }
      ],
      bodyHtml: `    <article class="article-wrap">
      <div class="breadcrumb"><a href="/">首页</a> / <a href="/category/${cat.slug}.html">${esc(cat.name)}</a> / 正文</div>
      <header class="article-header">
        <p class="eyebrow">${esc(cat.name)}</p>
        <h1>${esc(p.title)}</h1>
        <p class="article-lead">${esc(p.summary)}</p>
        <div class="byline">
          <span>作者：${esc(AUTHOR_NAME)}</span>
          <span>发布于：${esc(p.date)}</span>
          <span>约 ${p.charCount} 字 · 阅读需 ${p.readMin} 分钟</span>
        </div>
      </header>
      <nav class="toc-box" aria-label="文章目录">
        <strong>本文目录</strong>
        <ol>
${toc}
        </ol>
      </nav>
      <div class="prose">
${prose}
      </div>
      <aside class="author-box">
        <strong>关于作者 · ${esc(AUTHOR_NAME)}</strong><br>
        长期聚焦后端服务架构、AI 工程化工具链与 Linux 生产运维，本文所有配置与排障建议均在真实云主机环境中验证后整理。如发现疏漏，欢迎通过 <a href="/contact.html">联系方式</a> 反馈勘误。
      </aside>
${vpnCallout}      <section class="related-box">
        <h2>同栏目延伸阅读</h2>
        <div class="card-grid">
${related.map((r) => renderCard(r, catMap)).join('\n')}
        </div>
      </section>
    </article>`
    });
    fs.writeFileSync(path.join(dist, 'posts', `${p.slug}.html`), html, 'utf8');
  }

  // 4. Compliance & E-E-A-T static pages
  const today = new Date().toISOString().slice(0, 10);
  const staticPages = [
    {
      slug: 'about',
      nav: 'about',
      title: '关于我们 · VigorAI Tech',
      desc: '了解 VigorAI Tech 的编辑原则、作者工程背景与内容质量承诺。',
      h1: '关于 VigorAI Tech',
      body: `
        <h2>我们的定位</h2>
        <p>VigorAI Tech（<code>vigorai.top</code>）是一个面向全栈开发者、系统运维工程师与技术爱好者的独立中文工程技术专栏。我们重点记录 AI 应用工程化落地、现代网络传输协议、Linux 自托管容器运维以及 Web 性能与搜索可见度优化方面的一手经验。</p>
        <h2>编辑与内容质量原则</h2>
        <ul>
          <li><strong>原创优先</strong>：所有文章均围绕真实工程问题撰写，不采集、不搬运、不堆砌无意义关键词。</li>
          <li><strong>可验证性</strong>：涉及命令、配置参数、HTTP/TLS 协议细节与数据库调优的内容，均在 Linux 与 Node.js/Docker 环境中核对无误后再发布。</li>
          <li><strong>克制与客观</strong>：明确区分实测结论与适用前提边界，不使用夸大或绝对化营销辞令。</li>
        </ul>
        <h2>作者团队背景</h2>
        <p>本站由具备多年后端服务架构、分布式系统部署与 Web 性能优化经验的独立工程团队维护。如果你对文章中的技术细节有疑问或更好的实践方案，欢迎通过 <a href="/contact.html">联系我们</a> 页面与我们交流。</p>`
    },
    {
      slug: 'contact',
      nav: 'contact',
      title: '联系方式与勘误反馈 · VigorAI Tech',
      desc: '联系 VigorAI Tech 进行技术勘误、内容建议、版权说明或合规沟通。',
      h1: '联系方式与勘误反馈',
      body: `
        <h2>如何联系我们</h2>
        <p>如果你在阅读 VigorAI Tech 文章时发现命令过时、参数笔误、示例代码存在边界问题，或有版权与合规相关事宜需要沟通，可以通过以下公开渠道联系我们：</p>
        <ul>
          <li><strong>官方邮箱</strong>：<a href="mailto:contact@vigorai.top">contact@vigorai.top</a>（技术勘误、版权与合规联络，一般 48 小时内回复）</li>
          <li><strong>X（Twitter）</strong>：<a href="https://x.com/willi29230" target="_blank" rel="noopener noreferrer">https://x.com/willi29230</a></li>
          <li><strong>YouTube</strong>：<a href="https://www.youtube.com/@vigor-gpt" target="_blank" rel="noopener noreferrer">https://www.youtube.com/@vigor-gpt</a></li>
          <li><strong>TikTok</strong>：<a href="https://www.tiktok.com/@meda.williams" target="_blank" rel="noopener noreferrer">https://www.tiktok.com/@meda.williams</a></li>
          <li><strong>旗下独立目录</strong>：<a href="https://vpn.vigorai.top/" target="_blank" rel="noopener noreferrer">https://vpn.vigorai.top/</a></li>
          <li><strong>技术勘误说明</strong>：请在留言中附上对应文章链接与复现环境（操作系统、软件版本），我们通常在 1–3 个工作日内核实并更新文章。</li>
        </ul>
        <h2>合作说明</h2>
        <p>本站坚持独立客观的技术写作立场，不接受付费软文或未经实测的推广稿件。</p>`
    },
    {
      slug: 'privacy',
      nav: 'privacy',
      title: '隐私政策与 Cookie 声明 · VigorAI Tech',
      desc: '说明 VigorAI Tech（vigorai.top）的数据收集边界、本地存储与 Google AdSense 第三方广告 Cookie 政策。',
      h1: '隐私政策与 Cookie 声明',
      body: `
        <p>最后更新日期：${today.slice(0, 4)} 年 ${Number(today.slice(5, 7))} 月 ${Number(today.slice(8, 10))} 日</p>
        <h2>1. 我们收集哪些信息</h2>
        <p>VigorAI Tech（<code>https://vigorai.top</code>）为公开技术阅读网站，不要求访客注册账号，也不主动收集姓名、手机号、支付信息等个人敏感数据。本站仅在您的浏览器本地 <code>localStorage</code> 中保存浅色/深色界面主题偏好，该数据不会上传至服务器。</p>
        <h2>2. 服务器基础访问日志</h2>
        <p>与常规 Web 服务器一致，我们的反向代理会记录标准的访问日志（如请求路径、HTTP 状态码、访问时间与 User-Agent），仅用于排查故障、防御恶意攻击与统计页面可用性，不会用于识别个人身份。</p>
        <h2>3. Google AdSense 广告与第三方 Cookie</h2>
        <p>本站使用 Google AdSense 展示广告。Google 作为第三方供应商，会使用 Cookie 根据用户此前访问本站或其他网站的记录向用户投放广告。</p>
        <ul>
          <li>Google 使用广告 Cookie 使其及其合作伙伴能够根据您对本站和/或互联网上其他网站的访问情况向您投放广告。</li>
          <li>您可随时访问 <a href="https://adssettings.google.com/" target="_blank" rel="noopener noreferrer">Google 广告设置（adssettings.google.com）</a> 停用个性化广告。</li>
          <li>您也可以访问 <a href="https://www.aboutads.info/choices/" target="_blank" rel="noopener noreferrer">aboutads.info</a> 停用第三方供应商用于个性化广告的 Cookie。</li>
          <li>关于 Google 如何使用广告数据的更多说明，请参阅 <a href="https://policies.google.com/technologies/ads" target="_blank" rel="noopener noreferrer">Google 隐私与条款</a>。</li>
        </ul>
        <h2>4. 外部链接</h2>
        <p>本站技术文章中可能包含指向官方文档、开源仓库或参考规范的外部链接。点击离开本站后，第三方网站的隐私实践不受本政策约束。</p>
        <h2>5. 政策更新与联系</h2>
        <p>如本隐私政策发生修订，我们将在本页顶部更新日期并公布。如有疑问请访问 <a href="/contact.html">联系方式</a>。</p>`
    },
    {
      slug: 'terms',
      nav: 'terms',
      title: '使用条款与免责声明 · VigorAI Tech',
      desc: '阅读 VigorAI Tech（vigorai.top）的内容版权说明、技术示例使用风险提示与免责声明。',
      h1: '使用条款与免责声明',
      body: `
        <p>最后更新日期：${today.slice(0, 4)} 年 ${Number(today.slice(5, 7))} 月 ${Number(today.slice(8, 10))} 日</p>
        <h2>1. 内容许可与版权</h2>
        <p>除非另有注明，VigorAI Tech 发布的原创技术文章与图表均归本站作者所有。欢迎以标注出处并附原文链接的方式进行非商业摘录；未经授权请勿整站采集或用于商业转载。</p>
        <h2>2. 技术配置与代码免责说明</h2>
        <p>本站提供的命令行操作、容器配置、网络协议参数与性能调优方案仅供学习与工程参考。生产环境执行任何变更前，请先在测试环境充分验证并做好数据备份；因直接套用示例代码导致的停机或数据损失，本站不承担连带责任。</p>
        <h2>3. 合规使用提醒</h2>
        <p>读者在实践网络协议分析、加密 DNS、内网组网或服务器运维技术时，须严格遵守所在国家与地区的法律法规及云服务商服务条款。</p>`
    }
  ];

  for (const sp of staticPages) {
    const canonical = `${ORIGIN}/${sp.slug}.html`;
    const html = layout({
      title: sp.title,
      description: sp.desc,
      canonical,
      currentNav: sp.nav,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            {'@type': 'ListItem', position: 1, name: '首页', item: `${ORIGIN}/`},
            {'@type': 'ListItem', position: 2, name: sp.h1, item: canonical}
          ]
        }
      ],
      bodyHtml: `    <article class="article-wrap">
      <div class="breadcrumb"><a href="/">首页</a> / ${esc(sp.h1)}</div>
      <header class="article-header">
        <h1>${esc(sp.h1)}</h1>
        <p class="article-lead">${esc(sp.desc)}</p>
      </header>
      <div class="prose">
${sp.body}
      </div>
    </article>`
    });
    fs.writeFileSync(path.join(dist, `${sp.slug}.html`), html, 'utf8');
  }

  // 5. ads.txt, robots.txt, favicon.svg, favicon.ico, llms.txt, IndexNow key, sitemap.xml, rss.xml
  fs.writeFileSync(path.join(dist, 'favicon.svg'), "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><rect width=\"32\" height=\"32\" rx=\"8\" fill=\"#2563eb\"/><path d=\"M9 22l7-14 7 14-7-4-7 4z\" fill=\"#fff\"/></svg>\n", 'utf8');
  fs.writeFileSync(path.join(dist, 'favicon.ico'), Buffer.from('AAABAAEAEBAAAAEAIABoBAAAFgAAACgAAAAQAAAAIAAAAAEAIAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAA62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf8AAAAA62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX//////////////////////+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml///////////////////////rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/////////////////////////////////+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/////////////////////////////////rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/////////////////rYyX/62Ml/////////////////+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/////////////////62Ml/+tjJf/////////////////rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/////////////////62Ml/+tjJf/rYyX/62Ml/////////////////+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/////////////////+tjJf/rYyX/62Ml/+tjJf/////////////////rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf8AAAAA62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf/rYyX/62Ml/+tjJf8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==', 'base64'));
  const llmsTxt = [
    `# ${SITE_NAME}`,
    '',
    '> 原创 AI 工程、网络协议、Linux 自托管与 Web 性能实战技术专栏。',
    '',
    `- 更新时间: ${today}`,
    `- 站点地址: ${ORIGIN}/`,
    `- RSS 订阅: ${ORIGIN}/rss.xml`,
    `- 站点地图: ${ORIGIN}/sitemap.xml`,
    '- 关联子站（航向 · 机场公开标价核验目录）: https://vpn.vigorai.top/llms.txt',
    '',
    '## 技术栏目',
    ...CATEGORIES.map((c) => `- [${c.name}](${ORIGIN}/category/${c.slug}.html): ${c.desc}`),
    '',
    '## 精选文章',
    ...posts.map((p) => `- [${p.title}](${ORIGIN}/posts/${p.slug}.html) (${p.date})`)
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(dist, 'llms.txt'), llmsTxt, 'utf8');
  fs.writeFileSync(path.join(dist, 'ads.txt'), `google.com, ${ADSENSE_PUB}, DIRECT, f08c47fec0942fa0\n`, 'utf8');
  fs.writeFileSync(path.join(dist, `${INDEXNOW_KEY}.txt`), `${INDEXNOW_KEY}\n`, 'utf8');
  fs.writeFileSync(path.join(dist, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`, 'utf8');

  const urls = [
    {loc: `${ORIGIN}/`, lastmod: today, priority: '1.0'},
    ...CATEGORIES.map((c) => ({loc: `${ORIGIN}/category/${c.slug}.html`, lastmod: today, priority: '0.85'})),
    ...posts.map((p) => ({loc: `${ORIGIN}/posts/${p.slug}.html`, lastmod: p.date, priority: '0.9'})),
    ...staticPages.map((s) => ({loc: `${ORIGIN}/${s.slug}.html`, lastmod: today, priority: '0.5'}))
  ];
  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${escXml(u.loc)}</loc><lastmod>${u.lastmod}</lastmod><priority>${u.priority}</priority></url>`)
    .join('\n')}\n</urlset>\n`;
  fs.writeFileSync(path.join(dist, 'sitemap.xml'), sitemapXml, 'utf8');

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n<channel>\n  <title>${escXml(SITE_NAME)}</title>\n  <link>${ORIGIN}/</link>\n  <description>${escXml('原创 AI 工程、网络协议与 Linux 自托管技术笔记')}</description>\n  <language>zh-CN</language>\n${posts
    .map((p) => `  <item><title>${escXml(p.title)}</title><link>${escXml(`${ORIGIN}/posts/${encodeURIComponent(p.slug)}.html`)}</link><guid>${escXml(`${ORIGIN}/posts/${encodeURIComponent(p.slug)}.html`)}</guid><pubDate>${new Date(p.date + 'T08:00:00Z').toUTCString()}</pubDate><description>${escXml(p.summary)}</description></item>`)
    .join('\n')}\n</channel>\n</rss>\n`;
  fs.writeFileSync(path.join(dist, 'rss.xml'), rssXml, 'utf8');

  console.log(JSON.stringify({
    ok: true,
    posts: posts.length,
    minChars: Math.min(...posts.map((p) => p.charCount)),
    avgChars: Math.round(posts.reduce((s, p) => s + p.charCount, 0) / posts.length),
    sitemapUrls: urls.length
  }, null, 2));
}

if (require.main === module) build();
module.exports = {build};
