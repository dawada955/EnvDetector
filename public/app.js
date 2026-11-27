'use strict';
const $ = id => document.getElementById(id);
function randomId() { return Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join(''); }
let batch = new URL(location.href).searchParams.get('test');
const validBatch = /^[a-f0-9]{32}$/.test(batch || '');
const autoCheck = validBatch;
let busy = false;
let baselineReady = false;
function storageKey() { return 'env-marker-' + batch; }
function testLink() { const url = new URL('/', location.origin); url.searchParams.set('test', batch); return url.href; }
function toast(message) { $('toast-text').textContent = message; $('toast-link').value = testLink(); $('copy-status').textContent = ''; $('toast-copy').textContent = '复制检测链接 ↗'; $('toast').hidden = false; if (!$('toast').open) $('toast').showModal(); }
if (autoCheck) { $('setup-page').hidden = true; $('comparison-page').hidden = false; }

function idb(action, value) {
  return new Promise(resolve => {
    let done = false, db;
    const finish = v => { if (!done) { done = true; clearTimeout(timer); db?.close(); resolve(v); } };
    const timer = setTimeout(() => finish(null), 2000);
    try {
      const request = indexedDB.open('env-observer', 1);
      request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('markers')) request.result.createObjectStore('markers'); };
      request.onerror = () => finish(null);
      request.onsuccess = () => {
        db = request.result;
        if (done) { db.close(); return; }
        try {
          const tx = db.transaction('markers', action === 'read' ? 'readonly' : 'readwrite');
          const r = action === 'read' ? tx.objectStore('markers').get(batch) : tx.objectStore('markers').put(value, batch);
          let result = null;
          r.onsuccess = () => { result = action === 'read' ? r.result ?? null : true; };
          tx.oncomplete = () => finish(result); tx.onerror = tx.onabort = () => finish(null);
        } catch { finish(null); }
      };
    } catch { finish(null); }
  });
}

async function collect() {
  const s = {};
  const read = (key, fn) => { try { const value = fn(); s[key] = value == null ? null : String(value); } catch { s[key] = null; } };
  read('ua', () => navigator.userAgent); read('platform', () => navigator.platform); read('language', () => navigator.languages.join(', '));
  read('timezone', () => Intl.DateTimeFormat().resolvedOptions().timeZone); read('screen', () => screen.width + ' × ' + screen.height + ' / ' + screen.colorDepth + 'bit');
  read('ratio', () => devicePixelRatio); read('cores', () => navigator.hardwareConcurrency); read('memory', () => navigator.deviceMemory); read('touch', () => navigator.maxTouchPoints);
  read('gpu', () => { const gl = document.createElement('canvas').getContext('webgl'); if (!gl) return null; try { const ext = gl.getExtension('WEBGL_debug_renderer_info'); return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); } finally { gl.getExtension('WEBGL_lose_context')?.loseContext(); } });
  s.canvas = null;
  try { const c = document.createElement('canvas'); c.width = 300; c.height = 64; const g = c.getContext('2d'); g.fillStyle = '#a6edcc'; g.fillRect(8, 8, 180, 45); g.font = '19px Arial'; g.fillStyle = '#123456'; g.fillText('Environment 环境 123', 15, 37); const bytes = new TextEncoder().encode(c.toDataURL()); s.canvas = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join(''); } catch {}
  return s;
}

function card(group, data) {
  const d = document.createElement('div'); d.className = 'card'; d.dataset.state = group.state;
  let brief;
  if (group.id === 'session') brief = group.matches.length ? group.matches.join('、') : '原会话与标记未验证到';
  else if (group.id === 'network_ip') { const ip = data.result.rows.find(r => r.key === 'publicIp'); brief = (ip.before ?? '未获取') + ' → ' + (ip.after ?? '未获取'); }
  else brief = group.matches.length + ' 项相同 · ' + group.changes.length + ' 项变化';
  for (const [tag, cls, text] of [['span', 'category', group.label], ['strong', '', group.status], ['p', 'brief', brief]]) { const el = document.createElement(tag); el.className = cls; el.textContent = text; d.append(el); }
  return d;
}
const categoryFor = key => ['publicIp', 'ip', 'networkProvider', 'networkRegion', 'edgeColo', 'edgeTimezone', 'httpProtocol', 'clientAcceptEncoding', 'tlsVersion', 'tlsClientCiphersSha1', 'tlsClientExtensionsSha1'].includes(key) ? '网络线索' : ['ua', 'language', 'timezone'].includes(key) ? '浏览器设置' : '设备样子';
function render(data) {
  const r = data.result;
  $('result').hidden = false; $('report-details').hidden = false;
  $('title').textContent = r.title;
  $('score').textContent = r.suspicion;
  $('subtitle').textContent = r.changed + ' 项变化 · 特征相似度 ' + (r.similarity ?? '—') + '%';
  $('cards').replaceChildren(...r.groups.map(group => card(group, data)));
  const sources = r.groups.filter(g => g.state === 'linked' || g.state === 'similar').map(g => g.label);
  $('reason').textContent = sources.length ? '哪里还像原来的？' + sources.join('、') : '暂时没找到相同特征';
  $('evidence-list').replaceChildren();
  for (const group of r.groups) {
    const item = document.createElement('article'); item.className = 'evidence-item';
    for (const [tag, cls, text] of [['h3', '', group.label + ' · ' + group.status], ['p', '', group.reason], ['p', 'qualifier', group.note]]) { const el = document.createElement(tag); el.className = cls; el.textContent = text; item.append(el); }
    $('evidence-list').append(item);
  }
  const coverage = document.createElement('p'); coverage.className = 'evidence-item'; coverage.textContent = '可比较权重覆盖 ' + r.coverage + '% · 缺失项不计分'; $('evidence-list').append(coverage);
  $('rows').replaceChildren();
  for (const [label, found] of [['原登录会话', r.evidence.session], ['localStorage 原标记', r.evidence.local], ['IndexedDB 原标记', r.evidence.indexed]]) {
    const tr = document.createElement('tr'); for (const value of ['会话还在 / ' + label, '原测试身份', found ? '原状态仍有效 / 存在' : '未验证到', found ? '直接关联证据' : '未验证到不等于已清除']) { const td = document.createElement('td'); td.textContent = value; tr.append(td); } $('rows').append(tr);
  }
  for (const row of r.rows) { const tr = document.createElement('tr'); tr.dataset.state = row.state; for (const v of [categoryFor(row.key) + ' / ' + row.label, row.before ?? '未获取', row.after ?? '未获取', (['publicIp', 'ip'].includes(row.key) && row.state === 'same' ? '地址完全相同' : { same: '相同 · 相似线索', changed: '变化 · 与基线不同', unknown: '不可比较 · 不计分' }[row.state])]) { const td = document.createElement('td'); td.textContent = v; tr.append(td); } $('rows').append(tr); }
}

async function runCheck() {
  if (busy) return;
  busy = true; $('check').disabled = true; $('retry').hidden = true;
  const status = $(autoCheck ? 'status' : 'setup-status');
  status.textContent = autoCheck ? '正在自动对比…' : '正在记录本站看到的环境…';
  if (!autoCheck) { batch = randomId(); baselineReady = false; $('toast').hidden = true; }
  const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15000);
  try {
    let marker = null; try { marker = localStorage.getItem(storageKey()); } catch {}
    const [stored, signals] = await Promise.all([idb('read'), collect()]);
    const response = await fetch('/api/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ batch, mode: autoCheck ? 'compare' : 'create', marker, idb: stored, signals }), signal: controller.signal });
    const data = await response.json(); if (!response.ok) throw Error(data.error || '服务请求失败');
    const warnings = [];
    if (data.markerToWrite) { try { localStorage.setItem(storageKey(), data.markerToWrite); if (localStorage.getItem(storageKey()) !== data.markerToWrite) warnings.push('存储'); } catch { warnings.push('存储'); } if (!await idb('write', data.markerToWrite)) warnings.push('数据库'); }
    if (autoCheck) {
      if (!data.result) throw Error('未找到原环境，请返回首页开始检查');
      render(data); $('network').textContent = data.signals.publicIp ? '本站看到的公网 IP：' + data.signals.publicIp : '本站未获取到公网 IP，其他检测正常。';
      const networkDetail = document.createElement('p'); networkDetail.className = 'evidence-item'; networkDetail.textContent = data.networkNote; $('evidence-list').append(networkDetail);
      const diagnostics = data.networkDiagnostics || {};
      const diagnosticParts = [];
      if (diagnostics.colo) diagnosticParts.push('Cloudflare 接入点 ' + diagnostics.colo);
      if (Number.isFinite(diagnostics.rttMs)) diagnosticParts.push('本次连接往返约 ' + diagnostics.rttMs + ' ms');
      if (diagnosticParts.length) { const line = document.createElement('p'); line.className = 'evidence-item'; line.textContent = '连接诊断（不计可疑度）：' + diagnosticParts.join(' · '); $('evidence-list').append(line); }
      status.textContent = '对比完成'; document.title = '对比结果 · 换境看看';
    } else {
      baselineReady = true;
      status.textContent = warnings.length ? '记录完成，部分存储受限' : '记录完成，下一步复制链接';
      toast('复制检测链接，切换环境再打开。结果会自动显示。');
      $('toast-copy').focus({ preventScroll: true });
    }
  } catch (e) {
    status.textContent = e.name === 'AbortError' ? '请求超时，请重试' : e.message;
    if (autoCheck) $('retry').hidden = false;
  } finally { clearTimeout(timeout); busy = false; $('check').disabled = false; $('check-label').textContent = '开始检查'; }
}
$('check').onclick = runCheck;
$('retry').onclick = runCheck;
$('toast-copy').onclick = async () => {
  if (!baselineReady) return;
  try { await navigator.clipboard.writeText(testLink()); $('toast-copy').textContent = '已复制 ✓'; $('copy-status').textContent = '现在切换环境，打开刚复制的链接。'; }
  catch { $('toast-link').focus(); $('toast-link').select(); $('copy-status').textContent = '请手动复制上方链接，在新环境打开。'; }
};
$('toast-link').onclick = () => $('toast-link').select();
function closeToast() { $('toast').close(); $('check').focus({ preventScroll: true }); }
$('toast-close').onclick = closeToast;
$('toast').addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); closeToast(); } });
$('toast').addEventListener('close', () => { $('toast').hidden = true; });
$('toast').addEventListener('click', event => {
  const rect = $('toast').getBoundingClientRect();
  if (event.target === $('toast') && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) closeToast();
});
if (autoCheck) runCheck();
