'use strict';
const $ = id => document.getElementById(id);
let busy = false;
let pendingLink = '';
let hasBaseline = location.hash.startsWith('#baseline=');

async function requestJson(url, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || '请求失败');
    return body;
  } finally { clearTimeout(timer); }
}

function readValue(signals, key, fn) {
  try { const value = fn(); signals[key] = value == null || value === '' ? null : String(value).slice(0, 1024); }
  catch { signals[key] = null; }
}

async function collectBrowserSignals() {
  const signals = {};
  readValue(signals, 'ua', () => navigator.userAgent);
  readValue(signals, 'platform', () => navigator.userAgentData?.platform || navigator.platform);
  readValue(signals, 'language', () => navigator.languages?.join(', ') || navigator.language);
  readValue(signals, 'timezone', () => Intl.DateTimeFormat().resolvedOptions().timeZone);
  readValue(signals, 'screen', () => `${screen.width} × ${screen.height} / ${screen.colorDepth}bit`);
  readValue(signals, 'ratio', () => devicePixelRatio);
  readValue(signals, 'cores', () => navigator.hardwareConcurrency);
  readValue(signals, 'memory', () => navigator.deviceMemory);
  readValue(signals, 'touch', () => navigator.maxTouchPoints);
  readValue(signals, 'gpu', () => {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    try { const ext = gl.getExtension('WEBGL_debug_renderer_info'); return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); }
    finally { gl.getExtension('WEBGL_lose_context')?.loseContext(); }
  });
  try {
    const canvas = document.createElement('canvas'); canvas.width = 300; canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#a6edcc'; ctx.fillRect(8, 8, 180, 45); ctx.font = '19px Arial'; ctx.fillStyle = '#123456'; ctx.fillText('Environment 环境 123', 15, 37);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canvas.toDataURL()));
    signals.canvas = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  } catch { signals.canvas = null; }
  return signals;
}

function encodeBase64Url(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBaseline() {
  if (!hasBaseline) return null;
  try {
    const encoded = location.hash.slice('#baseline='.length);
    if (!encoded || encoded.length > 24000 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
    const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (data.version !== 1 || !data.signals || typeof data.signals !== 'object' || Array.isArray(data.signals)) return null;
    const signals = {};
    for (const [key] of EnvCompare.fields) {
      const value = data.signals[key];
      signals[key] = typeof value === 'string' && value.length <= 1024 ? value : null;
    }
    return { signals, createdAt: typeof data.createdAt === 'string' ? data.createdAt : null };
  } catch { return null; }
}

function testLink(signals) {
  const url = new URL('/', location.origin);
  url.hash = 'baseline=' + encodeBase64Url(JSON.stringify({ version: 1, createdAt: new Date().toISOString(), signals }));
  return url.href;
}

function openToast(link) {
  pendingLink = link;
  $('toast-link').value = link;
  $('copy-status').textContent = '';
  $('toast-copy').textContent = '复制检测链接 ↗';
  $('toast').hidden = false;
  if (!$('toast').open) $('toast').showModal();
  $('toast-copy').focus({ preventScroll: true });
}

function card(group, data) {
  const item = document.createElement('article'); item.className = 'card'; item.dataset.state = group.state;
  let brief;
  if (group.id === 'network_ip') brief = `${data.baseline.signals.publicIp || '未获取'} → ${data.current.publicIp || '未获取'}`;
  else brief = `${group.matches.length} 项相同 · ${group.changes.length} 项变化`;
  for (const [tag, cls, value] of [['span', 'category', group.label], ['strong', '', group.status], ['p', 'brief', brief]]) {
    const el = document.createElement(tag); el.className = cls; el.textContent = value; item.append(el);
  }
  return item;
}

function vpnCard(vpn, rtc, server) {
  const httpIp = server?.signals?.publicIp;
  const rtcIps = rtc?.addresses || [];
  const mismatch = httpIp && rtcIps.some(ip => ip.toLowerCase() !== httpIp.toLowerCase());
  let status = '情报暂不可用', state = 'unknown';
  if (vpn?.vpn === true) { status = '命中 VPN 出口线索'; state = 'linked'; }
  else if (vpn?.proxy === true) { status = '命中代理出口线索'; state = 'similar'; }
  else if (vpn?.vpn === false) { status = '情报库未标记 VPN'; state = vpn.anonymous || vpn.proxy || vpn.tor || vpn.relay ? 'similar' : 'changed'; }
  else if (vpn?.anonymous === true) { status = '命中匿名网络线索'; state = 'similar'; }
  else if (vpn?.anonymous === false) { status = '未命中匿名网络标记'; state = 'changed'; }
  else if (vpn?.status === 'unconfigured') status = '未配置 IP 情报源';
  else if (vpn?.status === 'unavailable') status = 'IP 情报查询失败';
  const details = [];
  if (vpn?.service) details.push(vpn.service);
  if (vpn?.provider) details.push(vpn.provider);
  if (vpn?.country) details.push(vpn.country);
  if (vpn?.vpn === null && vpn?.anonymous === true) details.push('数据库只提供匿名网络汇总标记');
  if (mismatch) details.push('WebRTC 与本站出口不同，可能存在分流');
  else if (httpIp && rtcIps.length) details.push('WebRTC 未观察到不同地址');
  if (!details.length) details.push(vpn?.note || (rtc?.status === 'unsupported' ? '浏览器不支持 WebRTC 检查' : '需结合下方网络路径线索看'));
  const item = document.createElement('article'); item.className = 'card'; item.dataset.state = mismatch ? 'similar' : state;
  for (const [tag, cls, value] of [['span', 'category', 'VPN / 代理线索'], ['strong', '', status], ['p', 'brief', details.join(' · ')]]) {
    const el = document.createElement(tag); el.className = cls; el.textContent = value; item.append(el);
  }
  return item;
}

function rtcSummary(rtc) {
  const addresses = Array.isArray(rtc?.addresses) ? rtc.addresses : [];
  if (addresses.length) return `观察到公网候选地址：${addresses.join('、')}`;
  switch (rtc?.status) {
    case 'complete': return '候选收集已完成，但没有观察到公网候选地址。';
    case 'partial': return '候选收集超时；目前没有可显示的公网候选地址。';
    case 'timeout': return '等待 STUN 结果超时，未能判断公网候选地址；网络或浏览器隐私设置可能阻止了检测。';
    case 'stun-error': return 'STUN 服务连接报错，未能判断公网候选地址。';
    case 'unsupported': return '当前浏览器未开放 WebRTC 接口，无法检查。';
    case 'error': return 'WebRTC 检查执行失败，未能判断公网候选地址。';
    default: return '没有取得 WebRTC 检查结果。';
  }
}

const categoryFor = key => ['publicIp', 'networkProvider', 'networkRegion', 'edgeColo', 'edgeTimezone', 'httpProtocol', 'clientAcceptEncoding', 'tlsVersion', 'tlsClientCiphersSha1', 'tlsClientExtensionsSha1'].includes(key) ? '网络线索' : ['ua', 'language', 'timezone'].includes(key) ? '浏览器设置' : '设备样子';

function detail(title, reason, note = '') {
  const item = document.createElement('article'); item.className = 'evidence-item';
  const h = document.createElement('h3'); h.textContent = title; item.append(h);
  const p = document.createElement('p'); p.textContent = reason; item.append(p);
  if (note) { const sub = document.createElement('p'); sub.className = 'qualifier'; sub.textContent = note; item.append(sub); }
  return item;
}

function render(data) {
  const result = EnvCompare.compare(data.baseline.signals, data.current);
  $('result').hidden = false; $('report-details').hidden = false;
  $('title').textContent = result.title;
  $('rating').dataset.level = result.level;
  $('score').textContent = result.probability === null || result.level === 'insufficient' ? '—' : `${result.probability}%`;
  $('grade').textContent = result.suspicion;
  $('subtitle').textContent = `${result.changed} 项变化 · 加权匹配 ${result.similarity ?? '—'}% · 可比较覆盖 ${result.coverage}%`;
  $('cards').replaceChildren(...result.groups.map(group => card(group, { ...data, baseline: data.baseline })), vpnCard(data.vpn, data.rtc, data.server));
  const linked = result.groups.filter(group => group.state === 'similar' || group.state === 'linked').map(group => group.label);
  $('reason').textContent = linked.length ? '还像原来的地方：' + linked.join('、') : '暂时没找到明显关联线索';
  $('combination').dataset.state = result.combinationStatus.state;
  $('combination').textContent = `组合判断：${result.combinationStatus.label} · ${result.combinationStatus.reason}`;
  $('network').textContent = data.server?.signals?.publicIp ? `本站看到的当前公网 IP：${data.server.signals.publicIp}` : '本站未获取到当前公网 IP；这一项不计入可疑度。';
  $('evidence-list').replaceChildren();
  for (const group of result.groups) $('evidence-list').append(detail(`${group.label} · ${group.status}`, group.reason, group.note));
  $('evidence-list').append(detail(`多指标组合 · ${result.combinationStatus.label}`, result.combinationStatus.reason, result.combinationStatus.note));
  const vpn = data.vpn || {};
  const vpnFlags = [['VPN', vpn.vpn], ['代理', vpn.proxy], ['Tor', vpn.tor], ['中继', vpn.relay], ['托管网络', vpn.hosting]]
    .filter(([, value]) => typeof value === 'boolean').map(([label, value]) => `${label}${value ? '：命中' : '：未命中'}`);
  $('evidence-list').append(detail('VPN / 代理 IP 情报', vpn.note || '暂未取得情报结果。', [...vpnFlags, vpn.service, vpn.source].filter(Boolean).join(' · ')));
  $('evidence-list').append(detail('WebRTC / STUN', rtcSummary(data.rtc), 'WebRTC 地址与本站 HTTPS 出口不同可能提示分流；相同或未获取都不能证明所有流量均经过 VPN。'));
  const resolvers = Array.isArray(data.dns?.resolvers) ? data.dns.resolvers.filter(item => item.role !== 'observer') : [];
  const dnsText = resolvers.length ? resolvers.slice(0, 8).map(item => [item.org || item.hostname || item.ip, item.ip, item.country].filter(Boolean).join(' · ')).join('；') : data.dns?.error || data.dns?.verdictDetail || '没有足够结果判断 DNS 解析路径。';
  $('evidence-list').append(detail('DNS 解析路径', dnsText, '解析器不同不一定代表泄漏；本站不知道你主动配置的 DNS。'));
  const coverage = document.createElement('p'); coverage.className = 'evidence-item'; coverage.textContent = `可比较权重覆盖 ${result.coverage}% · 缺失项不计分`; $('evidence-list').append(coverage);
  $('rows').replaceChildren();
  for (const row of result.rows) {
    const tr = document.createElement('tr'); tr.dataset.state = row.state;
    for (const value of [categoryFor(row.key) + ' / ' + row.label, row.before ?? '未获取', row.after ?? '未获取', { same: '相同', changed: '变化', unknown: '不可比较 · 不计分' }[row.state]]) {
      const td = document.createElement('td'); td.textContent = value; tr.append(td);
    }
    $('rows').append(tr);
  }
  document.title = '身份关联与 VPN 线索 · 换境看看';
}

async function createLink() {
  if (busy) return;
  busy = true; $('check').disabled = true; $('check-label').textContent = '正在记录环境…';
  $('setup-status').textContent = '正在读取浏览器特征和本站网络信息';
  try {
    const [browser, server] = await Promise.all([collectBrowserSignals(), requestJson('/api/check')]);
    const signals = { ...browser, ...(server.signals || {}) };
    pendingLink = testLink(signals);
    $('setup-status').textContent = '基线已准备好，切换环境后打开链接';
    openToast(pendingLink);
  } catch (error) {
    $('setup-status').textContent = error.name === 'AbortError' ? '连接超时，请重试' : error.message || '准备链接失败，请重试';
  } finally { busy = false; $('check').disabled = false; $('check-label').textContent = '开始比对'; }
}

async function runComparison() {
  if (busy) return;
  const baseline = decodeBaseline();
  $('setup-page').hidden = true; $('comparison-page').hidden = false;
  if (!baseline) { $('status').textContent = '检测链接无效，请回首页重新生成'; return; }
  busy = true; $('status').textContent = '正在自动比对身份特征、VPN 线索和网络路径…';
  $('retry').hidden = true;
  try {
    const [browser, server, rtc, dns] = await Promise.all([
      collectBrowserSignals(),
      requestJson('/api/check?vpn=1').catch(error => ({ signals: {}, vpn: { status: 'unavailable', note: error.message || '本站网络信息暂不可用。' }, diagnostics: {} })),
      gatherWebRtc().catch(() => ({ addresses: [], status: 'error' })),
      runDnsCheck().catch(error => ({ error: error.message || 'DNS 检测不可用', resolvers: [], lookups: 0 }))
    ]);
    const current = { ...browser, ...(server.signals || {}) };
    render({ baseline, current, server, vpn: server.vpn, rtc, dns });
    $('status').textContent = '比对完成；结果只在当前页面显示';
  } catch (error) {
    $('status').textContent = error.name === 'AbortError' ? '连接超时，点击重试' : error.message || '比对失败，请重试';
    $('retry').hidden = false;
  } finally { busy = false; }
}

function gatherWebRtc(timeoutMs = 7000) {
  if (!('RTCPeerConnection' in window)) return Promise.resolve({ addresses: [], status: 'unsupported' });
  return new Promise(resolve => {
    const addresses = new Set(); let finished = false, stunFailed = false, pc;
    const finish = status => {
      if (finished) return;
      finished = true; clearTimeout(timer); try { pc?.close(); } catch {}
      const finalStatus = !addresses.size && stunFailed && ['complete', 'timeout'].includes(status) ? 'stun-error' : status;
      resolve({ addresses: [...addresses], status: finalStatus });
    };
    const timer = setTimeout(() => finish(addresses.size ? 'partial' : 'timeout'), timeoutMs);
    try {
      pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      pc.createDataChannel('network-check');
      pc.onicecandidateerror = () => { stunFailed = true; };
      pc.onicecandidate = event => {
        const candidate = event.candidate; if (!candidate) { finish('complete'); return; }
        const tokens = (candidate.candidate || '').trim().split(/\s+/); const typeIndex = tokens.indexOf('typ');
        if (typeIndex < 0 || !['srflx', 'prflx'].includes(tokens[typeIndex + 1])) return;
        const address = candidate.address || tokens[4];
        if (typeof address === 'string' && address && !address.endsWith('.local') && (address.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(address))) addresses.add(address.toLowerCase());
      };
      pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') finish('complete'); };
      pc.createOffer().then(offer => pc.setLocalDescription(offer)).catch(() => finish('error'));
    } catch { finish('error'); }
  });
}

function triggerDnsLookup(hostname) {
  return new Promise(resolve => {
    const img = new Image(); let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); img.onload = img.onerror = null; resolve(); };
    const timer = setTimeout(finish, 2200);
    img.referrerPolicy = 'no-referrer'; img.onload = finish; img.onerror = finish; img.src = `https://${hostname}/probe.png`;
  });
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function runDnsCheck() {
  const setup = await requestJson('/api/dns-start', 15000);
  const hostnames = Array.isArray(setup.hostnames) ? setup.hostnames : [];
  await Promise.all(hostnames.map(triggerDnsLookup)); await delay(700);
  let result = await requestJson('/api/dns-result?id=' + encodeURIComponent(setup.testId), 12000);
  if (result.lookups < hostnames.length) { await delay(1000); result = await requestJson('/api/dns-result?id=' + encodeURIComponent(setup.testId), 12000); }
  return { ...result, expectedLookups: hostnames.length };
}

function closeToast() { $('toast').close(); $('check').focus({ preventScroll: true }); }
$('check').addEventListener('click', createLink);
$('retry').addEventListener('click', runComparison);
$('toast-copy').addEventListener('click', async () => {
  if (!pendingLink) return;
  try { await navigator.clipboard.writeText(pendingLink); $('toast-copy').textContent = '已复制 ✓'; $('copy-status').textContent = '切换环境后打开刚复制的链接，结果会自动显示。'; }
  catch { $('toast-link').focus(); $('toast-link').select(); $('copy-status').textContent = '请手动复制上方链接，再切换环境打开。'; }
});
$('toast-link').addEventListener('click', () => $('toast-link').select());
$('toast-close').addEventListener('click', closeToast);
$('toast').addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); closeToast(); } });
$('toast').addEventListener('close', () => { $('toast').hidden = true; });
window.addEventListener('hashchange', () => {
  hasBaseline = location.hash.startsWith('#baseline=');
  if (hasBaseline) runComparison();
});
if (hasBaseline) runComparison();
