'use strict';

const fs = require('node:fs');
const path = require('node:path');
const repoRoot = fs.existsSync(path.join(__dirname, '../deploy-service/store.cjs')) ? path.resolve(__dirname, '..') : '/app';
const { createStore } = require(path.join(repoRoot, 'deploy-service/store.cjs'));
const { openCatalogDb } = require(path.join(repoRoot, 'deploy-service/catalog-db.cjs'));

const VERIFIED_D08_ENTRIES = [
  {
    siteId: 'A063',
    field: 'compatibility',
    url: 'https://forest-01.com/profile',
    observedAt: '2026-12-19T15:30:36.611Z',
    body: '购买套餐 下载客户端 复制订阅链接 导入进 Shadowrocket',
    buildPatch: (evidenceId) => ({
      compatibility: {
        status: 'operator_requirements_observed',
        summary: '官网公开引导页写明“购买套餐 → 下载客户端 → 复制订阅链接 → 导入进 Shadowrocket”；其余客户端、支持协议与同时在线设备数未在公开页注明，本批未实测导入。',
        requirements: [
          '公开引导提及通过订阅链接导入 Shadowrocket（iOS 第三方客户端）；未公开其余系统客户端清单或设备并发上限。',
          '仅来自公开页面文案，未实测订阅导入与节点连接。'
        ],
        sourceIds: [evidenceId],
        observedAt: '2026-12-19T15:30:36.611Z'
      }
    })
  },
  {
    siteId: 'A166',
    field: 'compatibility',
    url: 'https://ndfkhh.aboutjump.xyz/api/v1/guest/plan/fetch',
    observedAt: '2026-12-19T15:31:44.380Z',
    body: '采用高性能 Shadowsocks (SS) 协议架构，不限制同时在线设备数。海外流媒体与主流内容平台全解锁。',
    buildPatch: (evidenceId) => ({
      compatibility: {
        status: 'operator_requirements_observed',
        summary: '公开套餐接口文案称采用 Shadowsocks (SS) 协议架构、不限制同时在线设备数，并声称全端支持及海外流媒体解锁；具体客户端清单与实际并发表现未独立测试。',
        requirements: [
          '公开套餐描述明确提及 Shadowsocks (SS) 协议及“不限制同时在线设备数 / 不限制设备连接数”。',
          '具体适配客户端版本、系统要求及流媒体解锁实效均属站方自述，本批未实测。'
        ],
        sourceIds: [evidenceId],
        observedAt: '2026-12-19T15:31:44.380Z'
      }
    })
  },
  {
    siteId: 'A169',
    field: 'compatibility',
    url: 'https://www.yingzi01.com/',
    observedAt: '2026-12-19T15:31:44.145Z',
    body: '全平台客户端支持\n支持常见桌面端与移动端使用方式，账户登录后可按系统选择对应客户端。\n桌面客户端：支持 Windows、macOS、Linux 常见系统\niOS 客户端：支持 iOS 系统\nAndroid 客户端：支持 Android 平台',
    buildPatch: (evidenceId) => ({
      compatibility: {
        status: 'operator_requirements_observed',
        summary: '官网公开页称提供全平台客户端支持，覆盖 Windows、macOS、Linux、iOS 与 Android（需登录后按系统下载）；具体代理协议及同时在线设备上限未在公开页说明，未实测安装。',
        requirements: [
          '公开页列出桌面客户端（Windows、macOS、Linux）及移动端客户端（iOS、Android），提示登录后在控制台选择对应客户端。',
          '未在公开页写明底层传输协议或同时在线设备限制，本批未实测客户端。'
        ],
        sourceIds: [evidenceId],
        observedAt: '2026-12-19T15:31:44.145Z'
      }
    })
  },
  {
    siteId: 'A177',
    field: 'compatibility',
    url: 'https://nbqmhk.lingdongttt.sbs/api/v1/guest/plan/fetch',
    observedAt: '2026-12-19T15:31:52.630Z',
    body: '全端兼容｜支持 SS 协议，不限设备数量，多端轻松连接。支持 Netflix、Disney+、YouTube 等海外影音平台。',
    buildPatch: (evidenceId) => ({
      compatibility: {
        status: 'operator_requirements_observed',
        summary: '公开套餐接口文案称全端/全平台兼容、支持 SS 协议且不限设备数量，并声称支持 Netflix、Disney+、YouTube 等海外影音；实际客户端适配与并发执行未独立测试。',
        requirements: [
          '多档公开套餐均注明“支持 SS 协议，不限设备数量”。',
          '未公开各系统客户端明细，流媒体解锁与并发表现属站方自述，本批未实测。'
        ],
        sourceIds: [evidenceId],
        observedAt: '2026-12-19T15:31:52.630Z'
      }
    })
  },
  {
    siteId: 'A178',
    field: 'compatibility',
    url: 'https://5qf0zkp6ut.flyvttt.sbs/api/v1/guest/plan/fetch',
    observedAt: '2026-12-19T15:31:57.913Z',
    body: '设备数量：不限制；采用优化的 Shadowsocks 协议架构，支持电脑、手机、平板等多设备同时连接。',
    buildPatch: (evidenceId) => ({
      compatibility: {
        status: 'operator_requirements_observed',
        summary: '公开套餐接口文案称采用 Shadowsocks 协议架构，支持电脑、手机、平板等多终端同时连接且不限制在线设备数量；具体客户端版本与实际并发表现未独立测试。',
        requirements: [
          '公开套餐说明标注“采用 Shadowsocks 协议架构”“不限制在线设备数量”，支持电脑、手机、平板多终端共享。',
          '具体客户端列表与多设备实际稳定性未独立测试。'
        ],
        sourceIds: [evidenceId],
        observedAt: '2026-12-19T15:31:57.913Z'
      }
    })
  },
  {
    siteId: 'A181',
    field: 'privacy',
    url: 'https://glados.space/',
    observedAt: '2026-12-19T15:32:11.911Z',
    body: 'We only use essential cookies that keep you signed in and protect your account — no advertising cookies. Learn more in our Cookie Policy, Privacy Policy and Terms of Service.',
    buildPatch: (evidenceId) => ({
      privacy: {
        status: 'operator_stated_not_independently_audited',
        summary: '官网公开页声明仅使用维持登录与保护账号所需的必要 Cookie、不使用广告 Cookie，并指向 Cookie Policy、Privacy Policy 与 Terms of Service；服务端日志保留细则本批未展开核验，且未经独立审计。',
        loggedData: [
          '必要 Cookie：站方首页声明仅用于保持登录状态和保护账号，不使用广告 Cookie。',
          '服务端连接日志或账号留存字段：本批仅抓取首页公开声明，未展开完整 Privacy Policy 正文，不能推定无日志。'
        ],
        retentionPeriod: '公开首页未说明具体保留时长，实际保存与删除未核验。',
        independentlyAudited: false,
        sourceIds: [evidenceId],
        observedAt: '2026-12-19T15:32:11.911Z'
      }
    })
  },
  {
    siteId: 'A206',
    field: 'compatibility',
    url: 'https://888.youtu7.shop/',
    observedAt: '2026-12-19T15:32:19.942Z',
    body: '最多 5 台设备；覆盖 Windows、macOS（支持 Intel 与 Apple 芯片设备）、Android 与 iOS 客户端下载。',
    buildPatch: (evidenceId) => ({
      compatibility: {
        status: 'operator_requirements_observed',
        summary: '官网公开页称客户端覆盖 Windows、macOS（支持 Intel 与 Apple 芯片）、Android 与 iOS，页面标注最多 5 台设备；具体传输协议及多设备并发限制未独立测试。',
        requirements: [
          '公开页列出 Windows、macOS（Intel / Apple 芯片）、Android 与 iOS 客户端下载指引，并标注“最多 5 台设备”。',
          '底层代理协议及实际并发执行情况未独立测试。'
        ],
        sourceIds: [evidenceId],
        observedAt: '2026-12-19T15:32:19.942Z'
      }
    })
  },
  {
    siteId: 'A085',
    field: 'promotions',
    url: 'https://www.paopao.dog/api/v1/guest/plan/fetch',
    observedAt: '2026-12-19T15:31:10.000Z',
    body: '活动 | 秋季限定套餐 · 流量 888 GB · 年付 ¥116.60 · 重置流量 ¥116.60 · 错过再等一年',
    buildPatch: (evidenceId) => ({
      promotions: [
        {
          label: '秋季限定套餐（公开访客套餐接口）',
          quote: '活动 | 秋季限定套餐 · 流量 888 GB · 年付 ¥116.60 · 重置流量 ¥116.60 · 错过再等一年',
          status: 'stated_offer_not_checkout_verified',
          active: true,
          conditions: [
            '来自公开访客套餐接口文案，未给明确截止日期，实际库存与结算优惠未验证。'
          ],
          expiresAt: null,
          affiliateBinding: null,
          observedAt: '2026-12-19T15:31:10.000Z',
          sourceIds: [evidenceId]
        }
      ]
    })
  },
  {
    siteId: 'A161',
    field: 'promotions',
    url: 'https://7i859w4w.fjumpy.mom/api/v1/guest/plan/fetch',
    observedAt: '2026-12-19T15:31:40.000Z',
    body: '轻享版-限时季付折扣 · 流量 150 GB · 季付 ¥48.00 · 平常季付 ¥55 | 现在限定优惠只需 ¥48',
    buildPatch: (evidenceId) => ({
      promotions: [
        {
          label: '轻享版-限时季付折扣（公开访客套餐接口）',
          quote: '轻享版-限时季付折扣 · 流量 150 GB · 季付 ¥48.00 · 平常季付 ¥55 | 现在限定优惠只需 ¥48',
          status: 'stated_offer_not_checkout_verified',
          active: true,
          conditions: [
            '来自公开访客套餐接口文案，未说明具体截止日期，实际结算折扣未验证。'
          ],
          expiresAt: null,
          affiliateBinding: null,
          observedAt: '2026-12-19T15:31:40.000Z',
          sourceIds: [evidenceId]
        }
      ]
    })
  },
  {
    siteId: 'A173',
    field: 'promotions',
    url: 'https://binfk.szjtfp.xyz/api/v1/guest/plan/fetch',
    observedAt: '2026-12-19T15:31:48.000Z',
    body: '年付 8 折｜两年付 7 折｜三年付 6 折 优惠长期有效；部分档位：年付 9 折｜两年付 8 折｜三年付 7 折 优惠长期有效；限时月付为体验套餐暂不参加优惠活动',
    buildPatch: (evidenceId) => ({
      promotions: [
        {
          label: '多年付周期折扣（公开访客套餐接口）',
          quote: '年付 8 折｜两年付 7 折｜三年付 6 折 优惠长期有效；部分档位：年付 9 折｜两年付 8 折｜三年付 7 折 优惠长期有效；限时月付为体验套餐暂不参加优惠活动',
          status: 'stated_offer_not_checkout_verified',
          active: true,
          conditions: [
            '不同套餐档位折扣比例不同，限时月付体验套餐不参加优惠；实际结算折扣未验证。'
          ],
          expiresAt: null,
          affiliateBinding: null,
          observedAt: '2026-12-19T15:31:48.000Z',
          sourceIds: [evidenceId]
        }
      ]
    })
  },
  {
    siteId: 'A174',
    field: 'promotions',
    url: 'https://rtbinm.ztfxkl.xyz/api/v1/guest/plan/fetch',
    observedAt: '2026-12-19T15:31:50.000Z',
    body: '长期优惠：年付 8 折｜两年付 7 折｜三年付 6 折。备注：一次性永久流量包不适用于 L1–L4 的年付/两年/三年折扣规则。',
    buildPatch: (evidenceId) => ({
      promotions: [
        {
          label: '长期多年付折扣（公开访客套餐接口）',
          quote: '长期优惠：年付 8 折｜两年付 7 折｜三年付 6 折。备注：一次性永久流量包不适用于 L1–L4 的年付/两年/三年折扣规则。',
          status: 'stated_offer_not_checkout_verified',
          active: true,
          conditions: [
            '仅适用于周期订阅（L1–L4），一次性永久流量包不参与；实际结算折扣未验证。'
          ],
          expiresAt: null,
          affiliateBinding: null,
          observedAt: '2026-12-19T15:31:50.000Z',
          sourceIds: [evidenceId]
        }
      ]
    })
  }
];

function syncD08ToLiveDb({ filename, backupDir = null, reviewer = 'd08-oci-public-probe-review', dryRun = false } = {}) {
  if (!filename || !fs.existsSync(filename)) {
    throw new Error(`SQLite database not found: ${filename}`);
  }

  const store = createStore({ filename });
  const catalog = openCatalogDb({ filename, store, allowRetainedInputs: false });

  try {
    const beforeStats = catalog.stats();
    let backupFile = null;
    if (!dryRun && backupDir) {
      fs.mkdirSync(backupDir, { recursive: true });
      backupFile = path.join(backupDir, `before-d08-sync-${Date.now()}.json`);
      const preChangeSites = {};
      for (const entry of VERIFIED_D08_ENTRIES) {
        if (!preChangeSites[entry.siteId]) {
          preChangeSites[entry.siteId] = store.getSite(entry.siteId) || null;
        }
      }
      fs.writeFileSync(backupFile, JSON.stringify({
        createdAt: new Date().toISOString(),
        sourceDb: filename,
        beforeCounts: beforeStats.counts,
        sites: preChangeSites
      }, null, 2));
    }
    const applied = [];
    const skipped = [];

    for (const entry of VERIFIED_D08_ENTRIES) {
      const detail = catalog.detail(entry.siteId);
      const fieldState = detail?.item?.fields?.[entry.field];
      if (!detail?.item) {
        skipped.push({ siteId: entry.siteId, field: entry.field, reason: 'record_not_found' });
        continue;
      }
      if (fieldState && fieldState.missing === false) {
        skipped.push({
          siteId: entry.siteId,
          field: entry.field,
          reason: 'already_populated_live',
          existingStatus: fieldState.status
        });
        continue;
      }

      const site = store.getSite(entry.siteId);
      if (!site) {
        skipped.push({ siteId: entry.siteId, field: entry.field, reason: 'site_not_in_store' });
        continue;
      }

      if (dryRun) {
        applied.push({ siteId: entry.siteId, field: entry.field, dryRun: true });
        continue;
      }

      const evidence = store.saveEvidence({
        siteId: entry.siteId,
        url: entry.url,
        body: entry.body,
        observedAt: entry.observedAt,
        kind: 'operator_visible_page'
      });
      const patch = entry.buildPatch(evidence.evidenceId);
      const proposal = store.createProposal({
        siteId: entry.siteId,
        expectedRevision: site.revision,
        evidenceIds: [evidence.evidenceId],
        patch
      });
      const review = store.reviewProposal(proposal.id, {
        approved: true,
        expectedRevision: site.revision,
        reviewer
      });
      applied.push({
        siteId: entry.siteId,
        field: entry.field,
        evidenceId: evidence.evidenceId,
        proposalId: proposal.id,
        revision: review.revision
      });
    }

    const publication = (!dryRun && applied.length > 0) ? catalog.sync() : catalog.publication();
    const afterStats = catalog.stats();

    return {
      status: dryRun ? 'dry_run' : (applied.length > 0 ? 'synced' : 'unchanged'),
      backupFile,
      appliedCount: applied.length,
      skippedCount: skipped.length,
      applied,
      skipped,
      publication,
      beforeCoverage: {
        counts: beforeStats.counts,
        compatibility: beforeStats.coverage?.compatibility,
        privacy: beforeStats.coverage?.privacy,
        promotions: beforeStats.coverage?.promotions
      },
      afterCoverage: {
        counts: afterStats.counts,
        compatibility: afterStats.coverage?.compatibility,
        privacy: afterStats.coverage?.privacy,
        promotions: afterStats.coverage?.promotions
      }
    };
  } finally {
    catalog.close();
    store.close();
  }
}

if (require.main === module) {
  const filename = process.env.STORE_FILE || '/data/airports.sqlite';
  const backupDir = process.env.BACKUP_DIR || path.join(path.dirname(filename), 'backups');
  const dryRun = process.argv.includes('--dry-run');
  const result = syncD08ToLiveDb({ filename, backupDir, dryRun });
  console.log(JSON.stringify(result, null, 2));
}

module.exports = { VERIFIED_D08_ENTRIES, syncD08ToLiveDb };
