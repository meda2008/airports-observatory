'use strict';
const $ = s => document.querySelector(s);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
const list = v => Array.isArray(v) ? v : [];
const show = v => v == null || v === '' ? '未知' : typeof v === 'object' ? JSON.stringify(v) : String(v);
const copy = v => JSON.parse(JSON.stringify(v));
let authenticated = false, authBusy = true, logoutPending = false, session = 0, reviewerName = '';
let loading = false, collectors = [], selectedId = '', draft = null, dirty = false, editorBusy = false, discardAction = null;
const endpointErrors = new Map(), proposalDetails = new Map(), renderSignatures = new Map(), rowLists = new WeakMap(), rawPayloadText = new WeakMap();
let jobPage = 1, pollCount = 0, candidatePage = 1, candidateBusy = false, candidateHasMore = false;
let reviewBatchBusy = false, pendingProposals = [];
const candidatePageSize = 50;
const historyPages = {proposals: {page: 1}, checkpoints: {page: 1}};
const maxJobPage = 99999;
function renderWhenChanged(key, value, render) {
  const signature = (value && typeof value === 'object' && rawPayloadText.get(value)) || JSON.stringify(value);
  if (renderSignatures.has(key) && renderSignatures.get(key) === signature) return;
  render(value);
  renderSignatures.set(key, signature);
}
function record(message, failed = false) { const li = el('li', `${new Date().toLocaleString('zh-CN')} · ${message}`, failed ? 'failed' : ''); $('#events').prepend(li); }
function fail(message) { $('#admin-status').textContent = message; record(message, true); }
function displayErrors() {
  renderWhenChanged('errors', [...endpointErrors], entries => {
    const box = $('#request-errors'); box.hidden = entries.length === 0;
    box.replaceChildren(...entries.map(([path, error]) => el('p', `${path}：${error}`)));
  });
}
async function parseJsonResponse(response) {
  if (typeof response.text === 'function') {
    const text = await response.text();
    if (!text) return {};
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') rawPayloadText.set(parsed, text);
      return parsed;
    } catch {
      throw new Error(`服务未返回有效 JSON（HTTP ${response.status}）`);
    }
  }
  if (typeof response.json === 'function') {
    try {
      return await response.json();
    } catch {
      throw new Error(`服务未返回有效 JSON（HTTP ${response.status}）`);
    }
  }
  throw new Error(`服务未返回有效 JSON（HTTP ${response.status}）`);
}
function request(url, body, options) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(url, { ...options, credentials: 'same-origin', redirect: 'error', cache: 'no-store', method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
function requestError(response, data) {
  const error = typeof data?.error === 'string' ? data.error : '';
  return new Error(response.status === 401 || response.status === 403
    ? `需要管理员认证或权限不足（HTTP ${response.status}${error ? ' · ' + error : ''}）`
    : error || `请求失败（${response.status}）`);
}
async function api(url, body, options) {
  if (!authenticated) throw new Error('请先登录控制台');
  const epoch = session;
  const response = await request(url, body, options);
  if (epoch !== session) throw new Error('会话已变更，请重新操作');
  if (response.status === 401) {
    clearSession('登录会话已失效，管理资料已清除。请重新登录。', { alert: true, focus: true });
    throw requestError(response);
  }
  const d = await parseJsonResponse(response);
  if (epoch !== session) throw new Error('会话已变更，请重新操作');
  if (!response.ok) throw requestError(response, d);
  return d;
}
function raw(value, label = '完整记录') { const d = el('details'); d.append(el('summary', label), el('pre', JSON.stringify(value, null, 2))); return d; }
function facts(data, labels) { const dl = el('dl'); for (const [key, label] of labels) dl.append(el('dt', label), el('dd', show(data?.[key]))); return dl; }
function safeLink(value, label) { try { const url = new URL(value); if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('unsupported'); const a = el('a', label || url.href, 'text-link'); a.href = url.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; } catch { return el('span', show(value), 'subtle'); } }
function basisLabel(value) {
  const status = typeof value === 'object' && value ? value.status : value;
  return status === 'standalone_browser' ? '独立后台实站观察（standalone_browser）' : status === 'live_browser' ? '实站观察（live_browser）' : status === 'retained_reparse' ? '保留原文重解析（retained_reparse，不代表新访问）' : status ? show(status) : '资料依据未标明';
}
function outcomeLabel(value) {
  const labels = { validation_material_observed: '已取得验证材料', no_fact_change: '资料事实无变更', queued: '已排队，等待执行端', disabled_not_run: '站点已停用，本次未执行', already_validated_recently: '近期已有验证，本次跳过', pending_review: '等待资料复核', completed: '已完成', paused: '采集执行已暂停', retained_reparse: '保留原文重解析', live_browser: '实站观察' };
  if (value == null || value === '') return '未知';
  if (typeof value !== 'object') return labels[value] || show(value);
  const parts = [labels[value.status] || show(value.status)];
  if (value.detail) parts.push(typeof value.detail === 'object' ? outcomeLabel(value.detail) : show(value.detail));
  if (value.basis) parts.push(basisLabel(value.basis));
  return parts.join(' · ');
}
function dataBasis(record) { return record?.capabilities?.dataBasis || record?.outcome?.detail?.basis || record?.outcome?.basis; }
function renderBatchResults(data) {
  const box = $('#batch-results'), items = list(data.items); box.hidden = false;
  box.replaceChildren(el('h3', '批量验证请求结果'), el('p', '以下是本次请求的逐站结果。已排队任务仍需在线执行端领取；本次请求没有采用未保存的配置草稿。', 'subtle'));
  if (!items.length) box.append(el('p', '服务未返回逐站结果，请查看任务记录。', 'pending-note'));
  for (const i of items) {
    const row = el('article', null, 'batch-result-row');
    row.append(el('strong', `${show(i.name || i.siteId)} · ${outcomeLabel(i.status)}`));
    row.append(el('p', `任务 ${show(i.jobId)}${i.reason ? ' · ' + show(i.reason) : ''}`, 'subtle'));
    row.append(raw(i, '逐站完整结果')); box.append(row);
  }
  if (data.control || data.runtime) box.append(facts({ executionMode: data.control?.executionMode, connected: data.runtime?.connected }, [['executionMode', '请求时执行模式'], ['connected', '请求时执行端在线']]));
}
async function reparseRun(run) {
  const runId = run.runId || run.id;
  const d = await mutate('/api/admin/collectors/' + encodeURIComponent(run.siteId) + '/reparse', { runId }, '已提交保留原文重解析请求；未重新访问网站。');
  if (!d) return;
  const box = $('#reparse-results'); box.hidden = false;
  box.replaceChildren(el('h3', '保留原文重解析结果'), el('p', `${show(run.siteId)} · 原运行 ${show(runId)} · ${outcomeLabel(d.status)}`), el('p', '仅复用已保留的有效正文，未重新访问网站，也不刷新原采集时间。此结果不能作为一次新的实站观察。原访问断点状态独立保留，重解析不表示 CF / 验证码已经解决。', 'subtle'), facts({ evidenceIds: d.evidenceIds, proposalId: d.proposalId, basis: basisLabel(dataBasis(d.run) || 'retained_reparse') }, [['basis', '资料依据'], ['evidenceIds', '复用证据'], ['proposalId', '提案']]), raw(d, '重解析完整回执'));
}
function actor() { if (!reviewerName) throw new Error('请先登录并填写操作人 / 复核人'); return reviewerName; }
function action(label, handler, secondary = true) { const b = el('button', label, secondary ? 'button-secondary' : ''); b.type = 'button'; b.addEventListener('click', async () => { b.disabled = true; const epoch = session; try { await handler(); } catch (e) { if (epoch === session) fail(`${label}失败：${e.message}`); } finally { if (epoch === session && b.isConnected) b.disabled = false; } }); return b; }
async function mutate(url, body, message) { const epoch = session, d = await api(url, { ...body, actor: actor() }); if (epoch !== session) return; record(message); $('#admin-status').textContent = message; await load(false); return epoch === session ? d : undefined; }
function renderService(d) {
  const u = d || {};
  $('#kpi-pending-proposals').textContent = u.pendingReview ?? '—';
  $('#kpi-blocked-jobs').textContent = u.blocked ?? '—';
  $('#update-service').replaceChildren(facts(u, [['collectionEnabled', '允许采集'], ['status', '服务状态'], ['queued', '已排队'], ['pendingReview', '待复核'], ['blocked', '受阻'], ['lastHeartbeat', '采集服务心跳']]), el('h3', '资料发布进程'), facts(u.publisher, [['status', '进程状态'], ['lastHeartbeat', '最近心跳']]));
}
function renderDatabase(db) { const box = $('#database'); box.replaceChildren(facts(db, [['snapshotId', '当前快照'], ['importedAt', '导入时间']])); if (!list(db?.tables).length) { box.append(el('p', '没有返回数据表统计。', 'subtle')); return; } const table = el('table', null, 'data-table'), head = el('thead'), row = el('tr'), body = el('tbody'); row.append(el('th', '数据表'), el('th', '记录数')); head.append(row); for (const t of db.tables) { const tr = el('tr'); tr.append(el('td', show(t.name)), el('td', show(t.count))); body.append(tr); } table.append(head, body); box.append(table); }
function renderControl(control, runtime) {
  const box = $('#collection-summary'); box.replaceChildren();
  for (const [key, label, description] of [['engineEnabled', '采集总开关', '允许执行端领取已排队任务'], ['weeklyEnabled', '每周更新', '按站点配置安排到期更新']]) { const c = el('article', null, 'control-card'); c.append(el('span', label, 'subtle'), el('strong', control?.[key] === true ? '已开启' : control?.[key] === false ? '已关闭' : '未知'), el('p', description, 'subtle')); const b = action(control?.[key] === true ? '关闭' + label : '开启' + label, () => mutate('/api/admin/collection/control', { [key]: !control[key] }, label + '已保存')); b.disabled = typeof control?.[key] !== 'boolean'; c.append(b); box.append(c); }
  const mode = control?.executionMode;
  const modeLabel = mode === 'standalone' ? '独立后台采集服务' : mode === 'iab_bridge' ? '内置浏览器执行端' : '执行模式未知';
  const mismatch = runtime?.status === 'mode_mismatch' || (mode && runtime?.executionMode && runtime.executionMode !== mode);
  const paused = control?.engineEnabled === false || runtime?.status === 'paused';
  const online = runtime?.connected === true && !mismatch && !paused;
  const status = paused ? '已暂停' : mismatch ? '执行端模式不匹配' : online ? '已连接' : runtime?.connected === false ? '未连接' : '执行端状态未知';
  const sites = list(runtime?.siteIds).filter(id => typeof id === 'string' && id);
  if (typeof runtime?.siteId === 'string' && runtime.siteId && !sites.includes(runtime.siteId)) sites.push(runtime.siteId);
  const scope = sites.length ? '仅限 ' + sites.join('、') : runtime?.siteId === null ? '未限制站点' : '范围未知';
  const note = paused ? '当前不领取新的采集任务；已排队不等于正在执行。' : mismatch ? '在线执行端与所选模式不符，不会领取该模式的任务。' : online ? '在执行端支持的范围内按租约领取任务；具体进度请查看任务记录。' : '没有已确认在线的执行端；排队任务不会自行完成浏览器访问。';
  const r = el('article', null, 'control-card runtime-card');
  r.append(el('span', modeLabel, 'subtle'), el('strong', status), facts({ ...runtime, executionMode: mode, scope }, [['executionMode', '执行模式'], ['runnerName', '执行端'], ['lastHeartbeat', '最近心跳'], ['scope', '执行端站点范围']]), el('p', note, 'subtle'));
  if (sites.length) r.append(el('p', '范围外的任务仍需相应执行端领取；当前执行端不会消费整个队列。', 'pending-note'));
  if (mode === 'standalone' || mode === 'iab_bridge') {
    const standalone = mode === 'standalone';
    r.append(action(standalone ? '切换为内置浏览器执行' : '切换为独立后台采集', () => mutate('/api/admin/collection/control', { executionMode: standalone ? 'iab_bridge' : 'standalone' }, '执行模式已保存')));
  }
  box.append(r);
}
function renderCollectorList() {
  const box = $('#collector-list'); box.replaceChildren();
  const filter = $('#collector-status-filter').value || 'all';
  const visible = filter === 'all' ? collectors : collectors.filter(c => (c.enabled ?? c.config?.enabled) === (filter === 'enabled'));
  $('#collector-count').textContent = `${visible.length} / ${collectors.length} 个站点`;
  if (!visible.length) box.append(el('p', '没有匹配的站点。', 'subtle'));
  for (const c of visible) {
    const b = el('button', null, 'collector-item' + (c.siteId === selectedId ? ' selected' : ''));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(c.siteId === selectedId));
    b.addEventListener('click', () => {
      if (editorBusy || c.siteId === selectedId) return;
      confirmDiscard(() => {
        const latest = collectors.find(v => v.siteId === c.siteId);
        if (latest) selectCollector(latest);
        else fail('当前列表没有此站点，配置草稿仍保留。');
      });
    });
    b.append(el('strong', c.name || c.siteId), el('span', `${c.siteId} · v${show(c.revision)} · ${(c.enabled ?? c.config?.enabled) === true ? '启用' : (c.enabled ?? c.config?.enabled) === false ? '停用' : '状态未知'}`), el('small', '下次调度：' + show(c.nextRunAt)));
    box.append(b);
  }
}
function confirmDiscard(proceed) {
  if (!dirty) return proceed();
  const dialog = $('#discard-draft');
  if (dialog.open) return;
  discardAction = proceed;
  dialog.showModal();
}
$('#discard-draft').addEventListener('close', e => {
  const dialog = e.target, proceed = discardAction;
  discardAction = null;
  const discard = dialog.returnValue === 'discard';
  dialog.returnValue = '';
  if (discard && authenticated) return proceed?.();
});
function setDirty(value) { dirty = value; $('#draft-status').textContent = value ? '有未保存草稿' : '已载入版本'; $('#draft-status').className = 'status-chip' + (value ? ' pending' : ''); }
function selectCollector(c) {
  selectedId = c.siteId; draft = copy(c); setDirty(false); $('#collector-empty').hidden = true; $('#collector-detail').hidden = false; $('#collector-name').textContent = c.name || c.siteId;
  const config = c.config || {}, advanced = copy(config); for (const key of ['entryUrl', 'maxPages', 'refreshIntervalMs', 'fields']) delete advanced[key];
  $('#config-entry').value = config.entryUrl || ''; $('#config-pages').value = config.maxPages ?? ''; $('#config-interval').value = config.refreshIntervalMs != null ? config.refreshIntervalMs / 86400000 : ''; $('#config-fields').value = list(config.fields).join(', '); $('#config-advanced').value = JSON.stringify(advanced, null, 2); renderSelectedStatus(c); renderCollectorList();
}
const capabilityLabels = [['页面可读', ['pageReadable', 'readable', 'pageRead']], ['登录', ['login', 'authentication']], ['套餐提取', ['plans', 'planExtraction', 'pricing']], ['支付信息', ['payment', 'payments']], ['退款条款', ['refund', 'refunds']], ['CF / 验证码断点', ['challenge', 'captcha', 'cloudflare']]];
function capabilityValue(capabilities, aliases) { if (Array.isArray(capabilities)) return capabilities.find(v => typeof v === 'object' && aliases.includes(v.name || v.key || v.capability)) || null; for (const key of aliases) if (capabilities && Object.hasOwn(capabilities, key)) return capabilities[key]; return null; }
function renderSelectedStatus(c) {
  if (!draft) return;
  $('#collector-meta').textContent = `${c.siteId} · 编辑版本 v${show(draft.revision)} · 当前服务端 v${show(c.revision)} · 下次调度 ${show(c.nextRunAt)}`;
  const authBox = $('#collector-auth-status');
  if (authBox) {
    const st = c.authStatus || {};
    authBox.textContent = [
      '凭据：' + (st.hasCredentialBinding ? '已绑定' : '未配置'),
      '会话：' + (st.hasSavedSession ? '已缓存' + (st.sessionUpdatedAt ? '（' + st.sessionUpdatedAt.slice(0, 10) + '）' : '') : '未缓存'),
      'Gmail 验证码：' + (st.gmailOtpReady ? '已就绪' : '未配置'),
      '推荐链接：' + (st.referralEnabled ? '已开启' : '未开启')
    ].join(' · ');
  }
  const warning = $('#revision-warning'); warning.hidden = c.revision === draft.revision;
  warning.textContent = '服务端配置已有新版本，当前草稿仍保留。保存可能发生版本冲突；请复制需要的修改，再还原到最新配置核对。';
  $('#toggle-site').textContent = (draft.enabled ?? draft.config?.enabled) === true ? '停用此站点' : '启用此站点';
  const v = c.lastRun || c.lastValidation;
  const sameRevision = v?.profileRevision != null && c.revision != null && String(v.profileRevision) === String(c.revision);
  const versionNote = !v ? '' : sameRevision ? '当前配置的验证记录' : v.profileRevision == null ? '配置版本未绑定，不代表当前配置已验证' : '旧配置结果，不代表当前配置已验证';
  $('#validation-meta').textContent = v ? `${versionNote} · 状态 ${show(v.status)} · 结果 ${outcomeLabel(v.outcome)} · 结束 ${show(v.finishedAt)} · 结果配置 v${show(v.profileRevision)} / 当前 v${show(c.revision)}` : '没有返回实际验证记录。';
  $('#validation-meta').className = 'subtle' + (v && !sameRevision ? ' stale-validation' : '');
  $('#validation-basis').textContent = v ? '资料依据：' + basisLabel(dataBasis(v)) : '资料依据：尚无验证记录';
  const box = $('#validation-matrix'); box.replaceChildren();
  const referral = capabilityValue(v?.capabilities, ['referral']);
  const labels = referral != null || list(c.config?.fields).includes('referral') || c.config?.referralRoute
    ? [...capabilityLabels, ['推荐链接', ['referral']]] : capabilityLabels;
  for (const [label, aliases] of labels) {
    const value = capabilityValue(v?.capabilities, aliases), status = value == null ? '未验证' : typeof value === 'object' ? show(value.status ?? value.outcome ?? value.result) : value === true ? '已验证' : value === false ? '未通过' : String(value), item = el('article', null, 'capability');
    item.append(el('span', label), el('strong', status));
    if (v && !sameRevision) item.append(el('small', '旧配置 / 未绑定当前版本'));
    if (value && typeof value === 'object' && (value.reason || value.note)) item.append(el('small', value.reason || value.note));
    box.append(item);
  }
}
function editorConfig() { const advanced = JSON.parse($('#config-advanced').value); if (!advanced || Array.isArray(advanced) || typeof advanced !== 'object') throw new Error('高级配置必须是 JSON 对象'); const maxPages = Number($('#config-pages').value), interval = Number($('#config-interval').value) * 86400000; if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 1000 || !Number.isFinite(interval) || interval <= 0) throw new Error('请检查页数和更新间隔'); const url = new URL($('#config-entry').value); if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('入口须为不含账号密码的 HTTP(S) URL'); return { ...advanced, entryUrl: url.href, maxPages, refreshIntervalMs: Math.round(interval), fields: $('#config-fields').value.split(/[,，]/).map(v => v.trim()).filter(Boolean) }; }
async function saveConfig(config, message) {
  if (!draft || editorBusy) return;
  editorBusy = true;
  const epoch = session, siteId = selectedId;
  setEditorBusy(true);
  try {
    const d = await api('/api/admin/collectors/' + encodeURIComponent(siteId) + '/config', { config, expectedRevision: draft.revision, actor: actor() });
    if (epoch !== session) return;
    record(message); setDirty(false);
    const updated = d.item || d.collector || d.profile || d;
    if (updated.config && updated.revision != null) selectCollector({ ...updated, siteId: updated.siteId || siteId });
    await load(false);
    if (epoch !== session) return;
    if (!updated.config) {
      const latest = collectors.find(c => c.siteId === siteId);
      if (latest && latest.revision !== draft.revision) selectCollector(latest);
    }
    $('#admin-status').textContent = message;
  } catch (e) { if (epoch === session) fail('配置未保存：' + e.message); }
  finally { if (epoch === session) { editorBusy = false; setEditorBusy(false); } }
}
function setEditorBusy(busy) { for (const n of $('#collector-config').querySelectorAll('input,textarea,button')) n.disabled = busy; }
function jobCard(i) {
  const row = el('article', null, 'job-card'), id = i.jobId || i.id, status = String(i.status || '').toLowerCase();
  row.append(el('strong', `${show(i.siteId)} · ${show(i.runId || id)}`), el('p', `状态 ${show(i.status)} · 结果 ${outcomeLabel(i.outcome)} · ${show(i.purpose)}`, 'subtle'), facts({ ...i, enqueuedAt: i.enqueuedAt ?? i.createdAt ?? '未提供排队时间', dueAt: i.dueAt ?? '未提供到期时间' }, [['enqueuedAt', '创建 / 排队'], ['dueAt', '计划 / 到期'], ['startedAt', '开始时间'], ['finishedAt', '结束时间'], ['profileRevision', '配置版本']]));
  if (dataBasis(i)) row.append(el('p', '资料依据：' + basisLabel(dataBasis(i)), 'basis-note'));
  if (i.blocker || i.error) row.append(el('p', show(i.blocker || i.error), 'pending-note'));
  const buttons = el('div', null, 'row-actions');
  if (id && ['queued', 'leased'].includes(status)) buttons.append(action('停止任务', () => mutate('/api/admin/collection/jobs/' + encodeURIComponent(id) + '/cancel', {}, '已提交停止任务请求 ' + id)));
  if (id && ['blocked', 'failed', 'cancelled'].includes(status)) buttons.append(action('重试入队', () => mutate('/api/admin/collection/jobs/' + encodeURIComponent(id) + '/retry', {}, '已提交重试请求 ' + id)));
  const observedBody = i.capabilities?.pageReadable?.status === 'observed';
  const legacyCompleted = status === 'completed' && (!i.capabilities || Object.keys(i.capabilities).length === 0);
  if (['completed', 'blocked', 'review_approved', 'review_rejected'].includes(status) && i.siteId && (i.runId || i.id) && list(i.evidenceIds).length && (observedBody || legacyCompleted)) {
    const b = action('复用原文重解析', () => reparseRun(i)); b.disabled = load.control?.engineEnabled !== true; buttons.append(b);
    row.append(el('p', load.control?.engineEnabled === true ? '重解析仅使用此运行保留的原文，不刷新采集时间。' : '原文重解析需先开启采集总开关；仍只复用保留原文，不访问网站。', 'subtle'));
    row.append(el('p', '只复用已授权、可见的有效正文；原访问断点状态独立保留，重解析不表示 CF / 验证码已经解决。', 'subtle'));
  }
  row.append(buttons, raw(i)); return row;
}
function updateRows(box, items, keyOf, render, emptyText, context) {
  const previous = rowLists.get(box) || new Map();
  const next = new Map();
  let restoreFocus = null;
  for (const item of items) {
    const key = keyOf(item), signature = JSON.stringify([context, item]), old = previous.get(key);
    if (old?.signature === signature) { next.set(key, old); continue; }
    const node = render(item);
    if (old) {
      const oldDetails = old.node.querySelectorAll('details'), newDetails = node.querySelectorAll('details');
      for (const [index, detail] of Array.from(oldDetails).entries()) {
        if (detail.open && newDetails[index]) newDetails[index].open = true;
      }
      const focused = document.activeElement;
      if (focused && old.node.contains?.(focused)) {
        restoreFocus = Array.from(node.querySelectorAll('button,summary,a')).find(el => el.textContent === focused.textContent);
      }
    }
    next.set(key, {signature, node});
  }
  const oldRows = [...previous.values()];
  const rows = [...next.values()];
  if (rowLists.has(box) && rows.length === oldRows.length && rows.every((row, i) => row === oldRows[i])) return;
  const focused = document.activeElement;
  if (!restoreFocus && focused && rows.some(({node}) => node.contains?.(focused))) restoreFocus = focused;
  box.replaceChildren(...(rows.length ? rows.map(({node}) => node) : [el('p', emptyText, 'subtle')]));
  restoreFocus?.focus({preventScroll: true});
  rowLists.set(box, next);
}
function updateJobPager() {
  const runPage = load.collection?.runPage;
  const hasMore = (runPage?.page === jobPage && runPage.hasMore) || (load.jobs?.page === jobPage && load.jobs.hasMore);
  const label = $('#jobs-page');
  const text = `第 ${jobPage} 页`;
  if (label.textContent !== text) label.textContent = text;
  $('#jobs-previous').disabled = loading || jobPage <= 1;
  $('#jobs-next').disabled = loading || !hasMore || jobPage >= maxJobPage;
}
function updateHistoryPagers() {
  for (const [name, {page, hasMore}] of Object.entries(historyPages)) {
    const label = $('#' + name + '-page');
    const text = `第 ${page} 页`;
    if (label.textContent !== text) label.textContent = text;
    $('#' + name + '-previous').disabled = loading || page <= 1;
    $('#' + name + '-next').disabled = loading || !hasMore || page >= maxJobPage;
  }
}
function renderJobs(page) {
  const collection = (load.collection?.runPage?.page ?? 1) === page ? load.collection : null;
  const jobs = (load.jobs?.page ?? 1) === page ? load.jobs : null;
  if (!collection && !jobs) return;
  const items = [...list(collection?.runs)], seen = new Set(items.map(v => v.jobId || v.id));
  for (const j of list(jobs?.items || jobs)) if (!seen.has(j.jobId || j.id)) items.push(j);
  updateRows($('#jobs'), items, i => i.runId || i.jobId || i.id, jobCard, '暂无任务记录。', load.control?.engineEnabled);
  jobPage = page;
  updateJobPager();
}
function checkpointCategory(i) {
  const t = String(i?.type || '').toLowerCase();
  if (/cloudflare|captcha|access_gate|verification|vercel_security|waf/.test(t)) return 'human_verification';
  if (/login|credential|auth|email|mailbox|session|otp/.test(t)) return 'auth_email';
  return 'other';
}
function checkpointCategoryLabel(cat) {
  return cat === 'human_verification' ? '需人工过检' : cat === 'auth_email' ? '登录与邮箱' : '其他受阻';
}
function checkpointCard(i) {
  const row = el('article', null, 'job-card'), id = i.id || i.checkpointId, cat = checkpointCategory(i);
  row.append(el('strong', `[${checkpointCategoryLabel(cat)}] ${show(i.siteId)} · ${show(i.type)}`), facts({ ...i, recordedAt: i.createdAt ?? i.observedAt }, [['status', '断点状态'], ['stage', '保留阶段'], ['reason', '受阻原因'], ['recordedAt', '记录时间'], ['requestedAction', '所需操作']]), safeLink(i.url, '打开已记录页面 ↗'));
  const canResume = i.canResume ?? !['resolved', 'cancelled', 'canceled', 'closed', 'completed', 'resumed'].includes(String(i.status).toLowerCase());
  if (id) {
    const actions = el('div', null, 'console-actions');
    if (canResume) actions.append(action('从断点重新入队', () => mutate('/api/admin/collection/checkpoints/' + encodeURIComponent(id) + '/resume', {}, '已提交断点恢复请求；等待执行端验证 ' + id)));
    actions.append(action('清除断点', () => mutate('/api/admin/collection/checkpoints/' + encodeURIComponent(id) + '/clear', {}, '已清除任务断点 ' + id)));
    row.append(actions);
  }
  row.append(raw(i));
  return row;
}
function renderCheckpoints(data) {
  const filter = $('#checkpoint-type-filter')?.value || 'all';
  const items = list(data?.items || data).filter(i => filter === 'all' || checkpointCategory(i) === filter);
  updateRows($('#checkpoints'), items, i => i.id || i.checkpointId, checkpointCard, filter === 'all' ? '暂无访问断点。' : '当前分类下暂无断点。');
}
function renderCollectionEvents(items) { const box = $('#collection-events'); box.replaceChildren(); if (!list(items).length) box.append(el('p', '暂无服务端事件。', 'subtle')); else for (const i of items) box.append(raw(i, `${show(i.createdAt || i.observedAt || i.timestamp)} · ${show(i.type || i.event || i.status)}`)); }
function diffTable(d) { const container = el('div', null, 'proposal-diff'); container.append(el('p', `提案版本 ${show(d.expectedRevision)} · 当前资料版本 ${show(d.currentRevision)}`, 'subtle')); const before = d.before || {}, after = d.after || d.patch || {}, keys = [...new Set([...Object.keys(before), ...Object.keys(after), ...Object.keys(d.patch || {})])]; if (!keys.length) container.append(el('p', '没有返回可比较的字段，请核对完整提案和证据。', 'pending-note')); else { const table = el('table', null, 'data-table diff-table'), header = el('tr'), body = el('tbody'); header.append(el('th', '字段'), el('th', '原值'), el('th', '拟更新值')); const head = el('thead'); head.append(header); for (const key of keys) { const r = el('tr'); r.append(el('th', key), el('td', show(before[key])), el('td', show(Object.hasOwn(after, key) ? after[key] : before[key]))); body.append(r); } table.append(head, body); const scroll = el('div', null, 'table-scroll'); scroll.append(table); container.append(scroll); } container.append(raw(d, '完整提案与安全事实')); return container; }
function evidenceControls(ids) {
  const controls = el('div', null, 'evidence-actions');
  for (const id of new Set(list(ids))) {
    if (typeof id !== 'string' || !id.trim()) continue;
    const box = el('div', null, 'evidence-box'); box.hidden = true;
    controls.append(action('读取证据 ' + id, async () => {
      const d = await api('/api/admin/evidence?id=' + encodeURIComponent(id));
      if (!box.isConnected) return;
      box.replaceChildren(el('h4', '证据 ' + id), raw(d.item ?? d, '展开完整证据'));
      box.hidden = false;
      record('读取证据 ' + id);
    }), box);
  }
  return controls;
}
function proposalCard(p) {
  const card = el('article', null, 'proposal-card'), id = p.id || p.proposalId;
  card.append(el('h3', `${show(p.siteId)} · ${show(id)}`), el('p', `状态 ${show(p.status)} · 预期版本 ${show(p.expectedRevision)} · 创建 ${show(p.createdAt)}`, 'subtle'));
  if (p.reason || p.summary) card.append(el('p', p.reason || p.summary));
  if (typeof id !== 'string' || !id.trim()) {
    card.append(el('p', '提案缺少编号，无法读取或复核。', 'pending-note'));
    return card;
  }
  const detailBox = el('div'), evidence = el('div'), actions = el('div', null, 'review-actions');
  let detail = proposalDetails.get(id);
  if (detail && detail.expectedRevision !== p.expectedRevision) { proposalDetails.delete(id); detail = null; }
  const detailsButton = action('查看旧值与新值', async () => {
    const d = await api('/api/admin/proposals/' + encodeURIComponent(id));
    if (!card.isConnected) return;
    detail = d.item || d;
    proposalDetails.set(id, detail);
    detailBox.replaceChildren(diffTable(detail));
    evidence.replaceChildren(evidenceControls(detail.evidenceIds || p.evidenceIds));
    for (const b of actions.querySelectorAll('button')) b.disabled = detail.status !== 'pending' || detail.expectedRevision !== p.expectedRevision;
    updateReviewBatchButton();
    record('读取提案差异 ' + id);
  });
  card.append(detailsButton, detailBox, evidence);
  if (detail) detailBox.append(diffTable(detail));
  evidence.append(evidenceControls(detail?.evidenceIds || p.evidenceIds));
  if (p.status === 'pending') {
    for (const approved of [true, false]) {
      const b = action(approved ? '批准资料更新' : '拒绝提案', async () => {
        if (!detail) throw new Error('请先读取旧值与新值');
        const reviewer = actor(), epoch = session;
        for (const c of actions.querySelectorAll('button')) c.disabled = true;
        try {
          const result = await api('/api/admin/review', { id, approved, expectedRevision: detail.expectedRevision ?? p.expectedRevision, reviewer });
          proposalDetails.delete(id);
          updateReviewBatchButton();
          const publication = result.publication?.status;
          const message = !approved ? '已拒绝提案 ' + id : publication === 'sync_failed' ? '复核已保存但未发布：请在“运营总览”重试同步。' : publication === 'published' ? '复核已保存，资料已发布。' : publication === 'unchanged' ? '复核已保存，展示投影无需变更。' : '复核已保存；发布状态未确认，请核对发布服务。';
          record(message, publication === 'sync_failed');
          await load(false);
          if (epoch !== session) return;
          if (publication === 'sync_failed') { endpointErrors.set('提案发布 ' + id, message); displayErrors(); }
          $('#admin-status').textContent = message;
        } finally { for (const c of actions.querySelectorAll('button')) c.disabled = false; }
      }, !approved);
      b.disabled = !detail || detail.status !== 'pending';
      if (!approved) b.classList.add('reject');
      actions.append(b);
    }
    card.append(actions, el('p', '先读取差异。提交携带预期版本；版本变化需重新读取提案并核对证据。', 'review-note'));
  }
  return card;
}
function renderRuntime(control, runtime) {
  load.control = control;
  renderWhenChanged('control', [control, runtime], () => renderControl(control, runtime));
}
async function load(announce = true, full = true, page = jobPage, historyTarget) {
  if (!authenticated) return;
  if (loading) { if (full) load.pending = true; return; }
  loading = true;
  if (full) { updateJobPager(); updateHistoryPagers(); }
  const epoch = session;
  if (announce) $('#admin-status').textContent = '正在读取采集、任务与资料状态…';
  const requests = [['/api/admin/status?view=' + (full ? 'summary' : 'runtime'), d => {
    renderWhenChanged('service', d.updateService, renderService);
    if (full) renderWhenChanged('database', d.database, renderDatabase);
    const status = d.updateService;
    if (status?.collectionControl) {
      const previousEngineEnabled = load.control?.engineEnabled;
      renderRuntime(status.collectionControl, status.runtime);
      if (previousEngineEnabled !== load.control.engineEnabled) renderJobs(jobPage);
    }
  }]];
  if (full) {
    const query = $('#site-search').value.trim();
    const proposalPage = historyTarget?.name === 'proposals' ? historyTarget.page : historyPages.proposals.page;
    const checkpointPage = historyTarget?.name === 'checkpoints' ? historyTarget.page : historyPages.checkpoints.page;
    requests.push(
      ['/api/admin/jobs?page=' + page, d => { load.jobs = d; renderJobs(page); }],
      ['/api/admin/proposals?page=' + proposalPage, d => {
        historyPages.proposals = {page: d.page ?? proposalPage, hasMore: d.hasMore};
        renderWhenChanged('proposals', list(d.items || d), items => {
          const activeIds = new Set(items.map(p => p.id || p.proposalId));
          for (const id of proposalDetails.keys()) if (!activeIds.has(id)) proposalDetails.delete(id);
          pendingProposals = items.filter(p => p.status === 'pending');
          $('#proposals').replaceChildren(...(items.length ? items.map(proposalCard) : [el('p', '暂无提案。', 'subtle')]));
          $('#proposal-count').textContent = '本页 ' + items.length + ' 条记录';
          updateReviewBatchButton();
        });
      }],
      ['/api/admin/collectors?q=' + encodeURIComponent(query), d => {
        collectors = list(d.items);
        renderWhenChanged('collectors', collectors.map(c => [c.siteId, c.name, c.revision, c.enabled ?? c.config?.enabled, c.nextRunAt]), renderCollectorList);
        if (!selectedId && collectors.length) selectCollector(collectors[0]);
        const selected = collectors.find(c => c.siteId === selectedId);
        if (selected) renderWhenChanged('selected', [selected, draft?.revision], () => renderSelectedStatus(selected));
        if (!load.collection && d.control) {
          renderRuntime(d.control, d.runtime);
          renderJobs(jobPage);
        }
      }],
      ['/api/admin/collection/status?page=' + page + '&checkpointPage=' + checkpointPage, d => {
        load.collection = d;
        if (d.control) renderRuntime(d.control, d.runtime);
        renderJobs(page);
        historyPages.checkpoints = d.checkpointPage ?? {page: checkpointPage};
        renderCheckpoints(d.checkpoints);
        renderWhenChanged('events', d.events, renderCollectionEvents);
      }]
    );
  }
  try {
    const targets = historyTarget
      ? requests.filter(([path]) => path.startsWith(historyTarget.name === 'proposals' ? '/api/admin/proposals?' : '/api/admin/collection/status?'))
      : requests;
    await Promise.all(targets.map(async ([path, render]) => {
      const key = path.split('?')[0];
      try {
        const options = {signal: globalThis.AbortSignal?.timeout?.(10000), ...(announce ? {} : {priority: 'low'})};
        const value = await api(path, undefined, options);
        if (epoch !== session || !authenticated) return;
        render(value);
        endpointErrors.delete(key);
        $('#workspace').hidden = false;
      } catch (error) {
        if (epoch !== session || !authenticated) return;
        const message = error.name === 'TimeoutError' ? '请求超时，稍后可刷新' : error.message;
        if (endpointErrors.get(key) !== message) record(key + '：' + message, true);
        endpointErrors.set(key, message);
      }
      displayErrors();
    }));
    if (epoch === session && announce) $('#admin-status').textContent = endpointErrors.size ? '部分请求失败。已保留可读取资料和错误详情，请核对下方会话记录。' : '状态已更新。配置草稿保留；任务进度以实际运行记录为准。';
  } finally {
    if (epoch === session) {
      loading = false;
      updateJobPager();
      updateHistoryPagers();
      if (load.pending) { load.pending = false; await load(false); }
    }
  }
}
function renderAuth() {
  $('#auth-form').hidden = authenticated || logoutPending;
  $('#login').disabled = authBusy;
  $('#auth-session').hidden = !authenticated && !logoutPending;
  $('#session-reviewer').textContent = authenticated ? `当前操作人 / 复核人：${reviewerName}` : '';
  $('#disconnect').disabled = authBusy || (!authenticated && !logoutPending);
  $('#disconnect').textContent = logoutPending ? '重试退出' : '退出并清除会话';
}
function clearSession(message, { alert = false, focus = false } = {}) {
  session++;
  authenticated = false; reviewerName = ''; authBusy = false; loading = false; pollCount = 0;
  collectors = []; selectedId = ''; draft = null; dirty = false; editorBusy = false; discardAction = null;
  const dialog = $('#discard-draft');
  if (dialog.open) dialog.close();
  dialog.returnValue = '';
  endpointErrors.clear(); proposalDetails.clear(); renderSignatures.clear(); pendingProposals = []; reviewBatchBusy = false;
  delete load.collection; delete load.control; delete load.jobs; delete load.pending;
  jobPage = 1; candidatePage = 1; candidateBusy = false; candidateHasMore = false;
  for (const name of Object.keys(historyPages)) historyPages[name] = {page: 1};
  for (const id of ['jobs', 'checkpoints']) rowLists.delete($('#' + id));
  for (const id of ['workspace', 'collector-detail', 'revision-warning', 'batch-results', 'reparse-results', 'batch-review-results', 'candidate-pagination']) $('#' + id).hidden = true;
  $('#collector-empty').hidden = false;
  $('#collector-status-filter').value = 'all'; if ($('#checkpoint-type-filter')) $('#checkpoint-type-filter').value = 'all';
  for (const id of ['kpi-pending-proposals', 'kpi-blocked-jobs', 'kpi-pending-candidates', 'kpi-referral-bound', 'kpi-clicks-30d']) $('#' + id).textContent = '—';
  if (typeof candidateDiscoverTimer !== 'undefined' && candidateDiscoverTimer) { clearTimeout(candidateDiscoverTimer); candidateDiscoverTimer = null; }
  if ($('#candidate-discover-status')) $('#candidate-discover-status').textContent = '';
  for (const id of ['auth-form', 'collector-config', 'collector-search', 'referral', 'password-change-form']) if ($('#' + id)) $('#' + id).reset();
  for (const id of ['token', 'reviewer', 'site-search', 'config-entry', 'config-pages', 'config-interval', 'config-fields', 'config-advanced']) $('#' + id).value = '';
  for (const id of ['collector-name', 'collector-meta', 'collector-auth-status', 'collector-count', 'proposal-count', 'validation-meta', 'validation-basis', 'revision-warning', 'draft-status', 'toggle-site']) $('#' + id).textContent = '';
  for (const id of ['update-service', 'database', 'jobs', 'checkpoints', 'proposals', 'referral-results', 'candidate-results', 'collector-list', 'collection-summary', 'collection-events', 'validation-matrix', 'batch-results', 'reparse-results', 'batch-review-results', 'events']) $('#' + id).replaceChildren();
  for (const detail of $('#workspace').querySelectorAll('details')) detail.open = false;
  for (const id of ['sync', 'validate-all', 'auto-low-risk-review']) $('#' + id).disabled = false;
  const referralButton = $('#referral').querySelector('button');
  if (referralButton) referralButton.disabled = false;
  setEditorBusy(false); updateJobPager(); updateHistoryPagers(); updateCandidatePager(); updateReviewBatchButton(); renderAuth();
  if (alert) endpointErrors.set('登录会话', message);
  displayErrors();
  $('#admin-status').textContent = alert ? '尚未登录。' : message;
  if (focus) $('#token').focus();
}
async function establishSession(body) {
  const epoch = session;
  authBusy = true; renderAuth();
  try {
    const response = await request('/api/admin/auth/' + (body ? 'login' : 'session'), body, {signal: globalThis.AbortSignal?.timeout?.(10000)});
    if (epoch !== session || (!body && response.status === 401)) return;
    const data = await parseJsonResponse(response);
    if (epoch !== session) return;
    if (!response.ok) throw requestError(response, data);
    if (data.authenticated !== true) {
      if (body) throw new Error('服务器未确认登录');
      return;
    }
    if (typeof data.reviewer !== 'string' || !data.reviewer.trim()) throw new Error('服务器未返回会话复核人');
    authenticated = true; reviewerName = data.reviewer;
    $('#reviewer').value = '';
    renderAuth();
    endpointErrors.clear(); displayErrors();
    $('#workspace').hidden = false;
    await load();
  } catch (error) {
    if (epoch === session) $('#admin-status').textContent = `${body ? '登录' : '检查登录会话'}失败：${error.message}`;
  } finally {
    if (epoch === session) { authBusy = false; renderAuth(); }
  }
}
$('#auth-form').addEventListener('submit', e => {
  e.preventDefault();
  if (authBusy || authenticated || logoutPending) return;
  const credentials = { token: $('#token').value, reviewer: $('#reviewer').value.trim() };
  $('#token').value = '';
  return establishSession(credentials);
});
async function logout() {
  if (authBusy) return;
  logoutPending = true;
  clearSession('退出中，管理资料已从页面清除。');
  const epoch = session;
  authBusy = true; renderAuth();
  try {
    const response = await request('/api/admin/auth/logout', {}, {keepalive: true, signal: globalThis.AbortSignal?.timeout?.(10000)});
    if (epoch !== session) return;
    if (!response.ok && response.status !== 401) throw requestError(response, await parseJsonResponse(response));
    logoutPending = false;
    $('#admin-status').textContent = '已退出，管理资料已从页面清除。';
  } catch (error) {
    if (epoch === session) $('#admin-status').textContent = `退出尚未确认：${error.message}。本页已清除，请重试退出。`;
  } finally {
    if (epoch === session) { authBusy = false; renderAuth(); (logoutPending ? $('#disconnect') : $('#token')).focus(); }
  }
}
$('#disconnect').addEventListener('click', () => confirmDiscard(logout));
$('#refresh').addEventListener('click', () => load());
$('#jobs-previous').addEventListener('click', () => load(true, true, jobPage - 1));
$('#jobs-next').addEventListener('click', () => load(true, true, jobPage + 1));
for (const name of Object.keys(historyPages)) {
  $('#' + name + '-previous').addEventListener('click', () => load(true, true, jobPage, {name, page: historyPages[name].page - 1}));
  $('#' + name + '-next').addEventListener('click', () => load(true, true, jobPage, {name, page: historyPages[name].page + 1}));
}
$('#validate-all').addEventListener('click', async () => {
  const b = $('#validate-all'), epoch = session; b.disabled = true;
  try { const d = await mutate('/api/admin/collectors/validate-all', {}, '批量验证请求已提交；排队不等于运行。'); if (epoch === session && d) renderBatchResults(d); }
  catch (e) { if (epoch === session) fail('批量验证请求失败：' + e.message); }
  finally { if (epoch === session) b.disabled = false; }
});
$('#collector-search').addEventListener('submit', e => { e.preventDefault(); load(); });
$('#collector-config').addEventListener('input', () => setDirty(true));
$('#collector-config').addEventListener('submit', e => { e.preventDefault(); try { saveConfig(editorConfig(), '采集器配置版本已保存。'); } catch (error) { fail('配置未保存：' + error.message); } });
$('#reset-config').addEventListener('click', () => confirmDiscard(() => { const latest = collectors.find(c => c.siteId === selectedId); if (latest) selectCollector(latest); else fail('当前列表没有此站点，请清空搜索并刷新后还原。'); }));
$('#toggle-site').addEventListener('click', () => { if (dirty) { fail('请先保存或还原当前配置草稿，再切换站点启停。'); return; } if (draft) saveConfig({ ...draft.config, enabled: !(draft.enabled ?? draft.config?.enabled) }, '站点启停配置已保存。'); });
$('#validate-site').addEventListener('click', async () => { if (dirty) { fail('请先保存或还原草稿；验证使用已保存的配置版本。'); return; } if (!draft || editorBusy) return; editorBusy = true; setEditorBusy(true); const epoch = session; try { const d = await mutate('/api/admin/collectors/' + encodeURIComponent(selectedId) + '/validate', {}, '单站验证请求已提交，等待执行端领取。'); if (epoch === session && d) $('#admin-status').textContent = `${d.existing ? '已有验证任务' : '验证任务已排队'}：${show(d.jobId)} · ${show(d.status)}`; } catch (e) { if (epoch === session) fail('验证未排队：' + e.message); } finally { if (epoch === session) { editorBusy = false; setEditorBusy(false); } } });
function reviewedItems() {
  return pendingProposals.flatMap(p => {
    const id = p.id || p.proposalId, detail = proposalDetails.get(id);
    return detail?.status === 'pending' && Number.isSafeInteger(detail.expectedRevision) && detail.expectedRevision === p.expectedRevision
      ? [{id, expectedRevision: detail.expectedRevision}] : [];
  });
}
function updateReviewBatchButton() {
  $('#batch-approve-proposals').disabled = !authenticated || reviewBatchBusy || !reviewedItems().length;
}
function renderReviewBatch(data) {
  const results = list(data.results), box = $('#batch-review-results');
  const approved = data.approvedCount ?? 0, rejected = data.rejectedCount ?? 0;
  const saved = data.successCount ?? results.filter(r => r.ok).length, failed = data.failedCount ?? results.filter(r => !r.ok).length;
  const publication = data.publication?.status;
  const summary = `批量复核：已保存 ${saved} 条（批准 ${approved} 条，拒绝 ${rejected} 条），失败 ${failed} 条。`;
  const publishMessage = publication === 'sync_failed' ? '复核已保存但未发布，请在“运营总览”重试同步。'
    : publication === 'published' ? '资料已发布。' : publication === 'unchanged' ? '展示投影无需变更。'
    : approved > 0 ? '发布状态未确认，请核对发布服务。' : '本次未触发发布。';
  const heading = el('h3', '批量复核结果'); heading.id = 'batch-review-title';
  const rows = el('ul');
  for (const r of results) rows.append(el('li', `提案 ${r.id || '（无编号）'}：${r.ok ? '复核已保存' : '复核失败 · ' + (r.error || '服务未提供原因')}`, r.ok ? '' : 'failed'));
  box.replaceChildren(heading, el('p', summary), el('p', publishMessage, publication === 'sync_failed' ? 'pending-note' : 'subtle'));
  if (publication === 'sync_failed' && data.publication.reason) box.append(el('p', data.publication.reason, 'subtle'));
  if (results.length) box.append(rows);
  box.hidden = false;
  const message = summary + publishMessage + (results.length ? '逐条结果见“批量复核结果”。' : '');
  record(message, failed > 0 || publication === 'sync_failed');
  if (publication === 'sync_failed') endpointErrors.set('提案发布（批量）', publishMessage);
  displayErrors();
  $('#admin-status').textContent = message;
}
$('#batch-approve-proposals').addEventListener('click', async () => {
  const epoch = session, items = reviewedItems();
  if (!items.length || reviewBatchBusy) return;
  reviewBatchBusy = true; updateReviewBatchButton();
  try {
    const d = await api('/api/admin/review/batch', {items, approved: true, reviewer: actor()});
    if (epoch !== session) return;
    for (const r of list(d.results)) if (r.ok) proposalDetails.delete(r.id);
    renderReviewBatch(d);
    await load(false);
  } catch (e) { if (epoch === session) fail('批量批准失败：' + e.message); }
  finally { if (epoch === session) { reviewBatchBusy = false; updateReviewBatchButton(); } }
});
$('#sync').addEventListener('click', async () => {
  const b = $('#sync'), epoch = session; b.disabled = true;
  try {
    const d = await api('/api/admin/sync', {});
    if (epoch !== session) return;
    if (!['published', 'unchanged'].includes(d.result?.status)) throw new Error(d.result?.reason || '服务未确认发布结果');
    record('同步现存资料成功' + (d.result.snapshotId ? ' · ' + d.result.snapshotId : ''));
    for (const key of endpointErrors.keys()) if (key.startsWith('提案发布')) endpointErrors.delete(key);
    displayErrors();
    await load(false);
    if (epoch === session) $('#admin-status').textContent = '现存资料同步已完成。';
  } catch (e) { if (epoch === session) fail('同步失败：' + e.message); }
  finally { if (epoch === session) b.disabled = false; }
});
async function referrals() {
  const epoch = session;
  try {
    const d = await api('/api/admin/referrals');
    if (epoch !== session) return;
    const nodes = [], coverage = d.coverage;
    $('#kpi-referral-bound').textContent = coverage
      ? `${coverage.boundCount ?? 0} / ${coverage.totalSites ?? 0}${coverage.originMismatchCount ? '（失配 ' + coverage.originMismatchCount + '）' : ''}`
      : '—';
    if (coverage) {
      nodes.push(facts(coverage, [['totalSites', '启用站点数'], ['boundCount', '已绑定推荐链接'], ['missingCount', '尚未绑定'], ['originMismatchCount', '域名失配告警']]));
      if (list(coverage.mismatchedSites).length) nodes.push(raw(coverage.mismatchedSites, '域名失配站点清单'));
      if (list(coverage.missingSites).length) nodes.push(raw(coverage.missingSites, '未绑定推荐链接站点'));
    }
    nodes.push(raw(d.items ?? d, '已核验推荐链接完整记录'));
    $('#referral-results').replaceChildren(...nodes);
    record('读取已核验推荐链接');
  } catch (e) { if (epoch === session) fail('读取推荐链接失败：' + e.message); }
}
function updateCandidatePager() {
  const text = `第 ${candidatePage} 页`, label = $('#candidates-page');
  if (label.textContent !== text) label.textContent = text;
  $('#candidate-list-btn').disabled = candidateBusy;
  $('#candidates-previous').disabled = candidateBusy || candidatePage <= 1;
  $('#candidates-next').disabled = candidateBusy || !candidateHasMore || candidatePage >= maxJobPage;
  for (const button of $('#candidate-results').querySelectorAll('button')) button.disabled = candidateBusy;
}
async function readCandidatePage(page, epoch) {
  const d = await api('/api/admin/candidates?status=pending&page=' + page);
  if (epoch !== session) return;
  const items = list(d.items), total = d.counts?.pending, effectivePage = d.page ?? page;
  if (!items.length && effectivePage > 1) {
    const lastPage = Number.isSafeInteger(total) ? Math.max(1, Math.ceil(total / candidatePageSize)) : effectivePage - 1;
    return readCandidatePage(Math.min(effectivePage - 1, lastPage), epoch);
  }
  candidatePage = effectivePage;
  $('#kpi-pending-candidates').textContent = total ?? '—';
  candidateHasMore = d.hasMore ?? (Number.isSafeInteger(total) ? effectivePage * candidatePageSize < total : items.length === candidatePageSize);
  const nodes = [];
  if (d.counts) nodes.push(facts(d.counts, [['pending', '待审核'], ['approved', '已转正收录'], ['rejected', '已忽略']]));
  if (!items.length) nodes.push(el('p', '当前没有待审核的新机场候选。', 'subtle'));
  for (const c of items) {
    const row = el('article', null, 'job-card');
    row.append(el('strong', `${show(c.name)} · ${show(c.hostname)}`), el('p', `来源 ${show(c.source)} · 提交 ${show(c.submittedAt)}${c.note ? ' · ' + c.note : ''}`, 'subtle'), safeLink(c.url, c.url));
    const btns = el('div', null, 'row-actions');
    for (const [decision, label] of [['approve', '转正收录'], ['reject', '忽略拒绝']]) {
      const button = el('button', label, decision === 'reject' ? 'button-secondary' : '');
      button.type = 'button';
      button.addEventListener('click', () => withCandidateRequest(async currentEpoch => {
        const out = await api('/api/admin/candidates/review', {id: c.id, decision, reviewer: actor()});
        if (currentEpoch !== session) return;
        const queued = out.validation?.status === 'queued' ? '；验证已排队，尚未执行' : '';
        const message = decision === 'approve' ? `已转正收录 ${c.name} → ${show(out.site?.id || out.candidate?.assignedSiteId)}${queued}` : `已忽略候选 ${c.name}`;
        record(message); $('#admin-status').textContent = message;
        try { await readCandidatePage(candidatePage, currentEpoch); }
        catch (error) { if (currentEpoch === session) fail(`${message}；候选列表刷新失败：${error.message}`); }
      }, label));
      btns.append(button);
    }
    row.append(btns); nodes.push(row);
  }
  $('#candidate-results').replaceChildren(...nodes);
  $('#candidate-pagination').hidden = false;
}
async function withCandidateRequest(work, label) {
  if (!authenticated || candidateBusy) return;
  const epoch = session;
  candidateBusy = true; updateCandidatePager();
  try { await work(epoch); }
  catch (e) { if (epoch === session) fail(label + '失败：' + e.message); }
  finally { if (epoch === session) { candidateBusy = false; updateCandidatePager(); } }
}
let candidateDiscoverTimer = null;
function renderCandidateDiscoveryStatus(run) {
  const el = $('#candidate-discover-status');
  const btn = $('#candidate-discover-btn');
  if (!el) return;
  if (!run) { el.textContent = '点击「立即发现新机场」将由采集器从 GitHub 与公开目录扫描并验证面板指纹。'; if (btn) btn.disabled = false; return; }
  const active = run.status === 'queued' || run.status === 'running';
  if (btn) btn.disabled = active;
  if (run.status === 'queued') {
    el.textContent = `自发现任务已排队（${run.id.slice(0, 16)}…），等待采集器领取…`;
  } else if (run.status === 'running') {
    el.textContent = '正在扫描 GitHub 与公开目录并核验机场面板指纹，请稍候…';
  } else if (run.status === 'failed') {
    el.textContent = `上次自发现失败：${run.error || '未知错误'}`;
  } else {
    const s = run.summary || {};
    const names = Array.isArray(s.insertedNames) && s.insertedNames.length ? `（${s.insertedNames.slice(0, 5).join('、')}）` : '';
    el.textContent = `上次自发现完成：扫描 ${s.scannedSources ?? 0} 源 · 探测 ${s.probedHosts ?? 0} 个新域名 · 命中 ${s.verifiedCount ?? 0} 家面板 · 新增 ${s.insertedCount ?? 0} 条待审核候选${names}`;
  }
}
async function pollCandidateDiscovery(epoch, refreshOnDone = false) {
  if (epoch !== session || !authenticated) return;
  clearTimeout(candidateDiscoverTimer);
  try {
    const d = await api('/api/admin/candidates/discover/status');
    if (epoch !== session) return;
    const run = d?.run || null;
    renderCandidateDiscoveryStatus(run);
    if (run && (run.status === 'queued' || run.status === 'running')) {
      candidateDiscoverTimer = setTimeout(() => pollCandidateDiscovery(epoch, true), 3000);
    } else if (refreshOnDone && run?.status === 'completed') {
      record(`新机场自发现完成：新增 ${run.summary?.insertedCount ?? 0} 条候选`);
      await loadCandidates(1);
    }
  } catch {}
}
$('#candidate-discover-btn')?.addEventListener('click', async () => {
  if (!authenticated) return;
  const epoch = session;
  try {
    const d = await api('/api/admin/candidates/discover', {actor: actor()});
    if (epoch !== session) return;
    renderCandidateDiscoveryStatus(d.run);
    record(d.alreadyActive ? '新机场自发现任务已在执行中' : '已触发新机场自发现任务');
    pollCandidateDiscovery(epoch, true);
  } catch (e) { if (epoch === session) fail('触发新机场自发现失败：' + e.message); }
});
function loadCandidates(page) {
  if (page === 1) pollCandidateDiscovery(session, false);
  return withCandidateRequest(epoch => readCandidatePage(page, epoch), '读取候选池');
}
$('#candidate-list-btn').addEventListener('click', () => loadCandidates(1));
$('#candidates-previous').addEventListener('click', () => loadCandidates(candidatePage - 1));
$('#candidates-next').addEventListener('click', () => loadCandidates(candidatePage + 1));
$('#referral-list').addEventListener('click', referrals);
$('#referral-extract')?.addEventListener('click', async (ev) => {
  const btn = ev.currentTarget, epoch = session;
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const d = await api('/api/admin/referrals/extract', {});
    if (epoch !== session) return;
    $('#referral-results').replaceChildren(facts(d, [['boundCount', '新提取并绑定'], ['skippedCount', '跳过/未找到']]), raw(d, '自动提取明细'));
    record(`自动提取推荐链接：绑定 ${d.boundCount || 0} 条`);
  } catch (e) { if (epoch === session) fail('自动提取推荐链接失败：' + e.message); }
  finally { if (epoch === session) btn.disabled = false; }
});
$('#referral-stats')?.addEventListener('click', async (ev) => {
  const btn = ev.currentTarget, epoch = session;
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const d = await api('/api/admin/referrals/stats?days=30');
    if (epoch !== session) return;
    $('#kpi-clicks-30d').textContent = d.totalClicks ?? '—';
    $('#referral-results').replaceChildren(facts(d, [['days', '统计天数'], ['totalClicks', '总点击次数']]), raw(d, '各站点点击统计'));
    record('读取外链点击统计');
  } catch (e) { if (epoch === session) fail('读取点击统计失败：' + e.message); }
  finally { if (epoch === session) btn.disabled = false; }
});
$('#referral-check')?.addEventListener('click', async (ev) => {
  const btn = ev.currentTarget, epoch = session;
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const d = await api('/api/admin/referrals/check', {});
    if (epoch !== session) return;
    $('#referral-results').replaceChildren(facts(d, [['total', '检测总数'], ['okCount', '正常可用'], ['deadCount', '不可用/死链'], ['originChangedCount', '跳转换域名']]), raw(d, '链接巡检结果'));
    record(`推荐链接巡检完成：正常 ${d.okCount || 0}，异常 ${d.deadCount || 0}`, (d.deadCount || 0) > 0);
  } catch (e) { if (epoch === session) fail('链接可用性检测失败：' + e.message); }
  finally { if (epoch === session) btn.disabled = false; }
});
$('#auto-low-risk-review')?.addEventListener('click', async () => {
  const b = $('#auto-low-risk-review'), epoch = session;
  b.disabled = true;
  try {
    const d = await api('/api/admin/review/auto-low-risk', {maxPriceDeltaPct: 0.05, reviewer: actor()});
    if (epoch !== session) return;
    record(`低风险自动放行完成：批准 ${d.approvedCount || 0} 条，需人工复核 ${d.skippedCount || 0} 条`);
    await load(false);
  } catch (e) { if (epoch === session) fail('低风险自动放行失败：' + e.message); }
  finally { if (epoch === session) b.disabled = false; }
});
$('#referral').addEventListener('submit', async e => { e.preventDefault(); const b = e.target.querySelector('button'), epoch = session; b.disabled = true; try { await api('/api/admin/referrals', Object.fromEntries(new FormData(e.target))); if (epoch !== session) return; record('推荐链接已通过服务端核验并保存'); $('#admin-status').textContent = '推荐链接已保存。'; await referrals(); } catch (error) { if (epoch === session) fail('推荐链接未保存：' + error.message); } finally { if (epoch === session) b.disabled = false; } });
async function clearCheckpointsBulk(scope, label, btn) {
  const promptText = scope === 'all'
    ? '确定要清空全部任务断点吗？（清除记录将保留在服务端事件日志，不影响已采集证据）'
    : '确定要清除所有待处理（open / resumed）任务断点吗？';
  if (typeof window.confirm === 'function' && !window.confirm(promptText)) return;
  const epoch = session;
  if (btn) btn.disabled = true;
  try {
    const d = await api('/api/admin/collection/checkpoints/clear', { actor: actor(), scope });
    if (epoch !== session) return;
    historyPages.checkpoints = { page: 1 };
    record(`${label}完成：已清除 ${d.cleared ?? 0} 条任务断点`);
    $('#admin-status').textContent = `已清除 ${d.cleared ?? 0} 条任务断点。`;
    await load(false);
  } catch (error) {
    if (epoch === session) fail(`${label}失败：` + error.message);
  } finally {
    if (epoch === session && btn) btn.disabled = false;
  }
}
$('#clear-open-checkpoints')?.addEventListener('click', e => clearCheckpointsBulk('open', '清除待处理断点', e.currentTarget));
$('#clear-all-checkpoints')?.addEventListener('click', e => clearCheckpointsBulk('all', '清空全部断点', e.currentTarget));
$('#password-change-form')?.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, btn = $('#password-change-submit'), epoch = session;
  const data = Object.fromEntries(new FormData(form));
  if (data.newPassword !== data.confirmPassword) { fail('两次输入的新密码不一致。'); return; }
  if (String(data.newPassword || '').length < 12) { fail('新密码长度至少需要 12 位。'); return; }
  btn.disabled = true;
  try {
    await api('/api/admin/auth/password', { currentPassword: data.currentPassword, newPassword: data.newPassword });
    if (epoch !== session) return;
    form.reset();
    const box = $('#password-change-box');
    if (box) box.open = false;
    record('管理员密码已更新，其他设备会话已失效');
    $('#admin-status').textContent = '管理员密码已更新。下次登录请使用新密码。';
  } catch (error) {
    if (epoch === session) fail('修改密码失败：' + error.message);
  } finally {
    if (epoch === session) btn.disabled = false;
  }
});
setInterval(() => {
  if (authenticated && !document.hidden && !loading) return load(false, ++pollCount % 4 === 0);
}, 15000);
window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('pagehide', e => { if (e.persisted) clearSession('尚未登录。'); });
window.addEventListener('pageshow', e => { if (e.persisted && !logoutPending) void establishSession(); });
const initialSession = establishSession();

$('#collector-status-filter').addEventListener('change', renderCollectorList);
$('#checkpoint-type-filter')?.addEventListener('change', () => renderCheckpoints(load.collection?.checkpoints || []));
$('#overview-refresh').addEventListener('click', async () => {
  const epoch = session;
  await load(false);
  if (epoch !== session || !authenticated) return;
  await Promise.all([
    loadCandidates(candidatePage),
    referrals(),
    (async () => {
      try {
        const d = await api('/api/admin/referrals/stats?days=30');
        if (epoch === session) $('#kpi-clicks-30d').textContent = d.totalClicks ?? '—';
      } catch (e) { if (epoch === session) fail('读取点击统计失败：' + e.message); }
    })()
  ]);
});
