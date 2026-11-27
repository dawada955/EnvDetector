'use strict';
const $ = id => document.getElementById(id);
let busy = false;

async function requestJson(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...options, signal: controller.signal });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || '请求失败');
    return body;
  } finally { clearTimeout(timer); }
}

function browserDetails() {
  const safe = fn => { try { return fn(); } catch { return null; } };
  return [
    ['浏览器标识', safe(() => navigator.userAgent)],
    ['系统平台', safe(() => navigator.userAgentData?.platform || navigator.platform)],
    ['语言', safe(() => navigator.languages?.join(', ') || navigator.language)],
    ['浏览器时区', safe(() => Intl.DateTimeFormat().resolvedOptions().timeZone)],
    ['屏幕 / 像素比', safe(() => `${screen.width} × ${screen.height} / ${devicePixelRatio || 1}x`)],
    ['逻辑处理器', safe(() => navigator.hardwareConcurrency ? String(navigator.hardwareConcurrency) : null)],
    ['触控点', safe(() => navigator.maxTouchPoints == null ? null : String(navigator.maxTouchPoints))]
  ];
}

function gatherWebRtc(timeoutMs = 8000) {
  if (!('RTCPeerConnection' in window)) return Promise.resolve({ addresses: [], status: 'unsupported' });
  return new Promise(resolve => {
    const addresses = new Set();
    let finished = false;
    let pc;
    const finish = status => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { pc?.close(); } catch {}
      resolve({ addresses: [...addresses], status });
    };
    const timer = setTimeout(() => finish(addresses.size ? 'partial' : 'timeout'), timeoutMs);
    try {
      pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      pc.createDataChannel('network-check');
      pc.onicecandidate = event => {
        const candidate = event.candidate;
        if (!candidate) { finish('complete'); return; }
        const raw = candidate.candidate || '';
        const tokens = raw.trim().split(/\s+/);
        const typeIndex = tokens.indexOf('typ');
        if (typeIndex < 0 || !['srflx', 'prflx'].includes(tokens[typeIndex + 1])) return;
        const address = candidate.address || tokens[4];
        if (typeof address === 'string' && address && !address.endsWith('.local') && address.includes(':') || typeof address === 'string' && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) addresses.add(address.toLowerCase());
      };
      pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') finish('complete'); };
      pc.createOffer().then(offer => pc.setLocalDescription(offer)).catch(() => finish('error'));
    } catch { finish('error'); }
  });
}

function triggerDnsLookup(hostname) {
  return new Promise(resolve => {
    const img = new Image();
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); img.onload = img.onerror = null; resolve(); };
    const timer = setTimeout(finish, 2200);
    img.referrerPolicy = 'no-referrer';
    img.onload = finish;
    img.onerror = finish;
    img.src = `https://${hostname}/probe.png`;
  });
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function runDnsCheck() {
  const setup = await requestJson('/api/dns-start', {}, 15000);
  const hostnames = Array.isArray(setup.hostnames) ? setup.hostnames : [];
  await Promise.all(hostnames.map(triggerDnsLookup));
  await delay(700);
  let result = await requestJson('/api/dns-result?id=' + encodeURIComponent(setup.testId), {}, 12000);
  if (result.lookups < hostnames.length) {
    await delay(1000);
    result = await requestJson('/api/dns-result?id=' + encodeURIComponent(setup.testId), {}, 12000);
  }
  return { ...result, expectedLookups: hostnames.length };
}

function row(label, value) {
  const item = document.createElement('div'); item.className = 'detail-row';
  const name = document.createElement('span'); name.textContent = label;
  const content = document.createElement('strong'); content.textContent = value == null || value === '' ? '未获取' : String(value);
  item.append(name, content); return item;
}

function resultCard(label, value, detail, state) {
  const item = document.createElement('article'); item.className = 'result-card'; item.dataset.state = state;
  const title = document.createElement('span'); title.className = 'label'; title.textContent = label;
  const result = document.createElement('strong'); result.textContent = value;
  const note = document.createElement('p'); note.textContent = detail;
  item.append(title, result, note); return item;
}

function displayDns(dns) {
  const list = $('dns-list'); list.replaceChildren();
  const resolvers = Array.isArray(dns?.resolvers) ? dns.resolvers.filter(item => item.role !== 'observer') : [];
  $('dns-count').textContent = dns?.lookups != null ? `${dns.lookups}/${dns.expectedLookups ?? '?'} 次查询到达` : '未完成';
  $('dns-summary').textContent = dns?.verdictStatus === 'inconclusive'
    ? (dns.lookups ? '探针没有足够证据判断解析器，请把结果视为未知。' : '随机查询没有到达 DNS 探针，可能被网络或浏览器拦截。')
    : resolvers.length ? `观察到 ${dns.resolverCount ?? resolvers.length} 组 DNS 解析网络。不同网络可能是正常的解析器集群；是否泄漏取决于你配置的预期 DNS。`
      : dns?.error || '没有观察到 DNS 解析器。';
  for (const resolver of resolvers) {
    const item = document.createElement('div'); item.className = 'resolver';
    const name = document.createElement('strong'); name.textContent = resolver.org || resolver.hostname || resolver.ip || '未知解析器';
    const address = document.createElement('span');
    address.textContent = [resolver.ip, resolver.country, resolver.city].filter(Boolean).join(' · ') || '地址信息未提供';
    const badge = document.createElement('em'); badge.textContent = resolver.status === 'minority' ? '少数查询' : resolver.role === 'observer' ? '转发观察' : resolver.transport || '已响应';
    item.append(name, address, badge); list.append(item);
  }
  if (!resolvers.length) { const empty = document.createElement('p'); empty.className = 'empty-note'; empty.textContent = dns?.error || (dns?.verdictDetail || '解析器信息暂不可用'); list.append(empty); }
}

function render({ server, rtc, dns, browser }) {
  $('report').hidden = false;
  const httpIp = server?.signals?.publicIp || null;
  const rtcIps = rtc?.addresses || [];
  const comparable = httpIp ? rtcIps.filter(ip => (ip.includes(':') ? 6 : 4) === (httpIp.includes(':') ? 6 : 4)) : [];
  const distinct = comparable.filter(ip => ip.toLowerCase() !== httpIp.toLowerCase());
  const rtcAvailable = rtc?.status === 'complete' || rtc?.status === 'partial';
  let pathCard;
  if (!httpIp) pathCard = { value: '本站出口未获取', detail: '本次运行环境没有提供访客 IP。', state: 'unknown' };
  else if (!rtcAvailable || !rtcIps.length) pathCard = { value: 'WebRTC 未测到公网地址', detail: 'STUN 可能被拦截、浏览器限制，或当前网络未返回候选地址。', state: 'unknown' };
  else if (distinct.length) pathCard = { value: '发现不同的 WebRTC 出口', detail: `本站看到 ${httpIp}；WebRTC 还看到 ${distinct.join('、')}。可能存在分流或 VPN 未覆盖此路径。`, state: 'warning' };
  else if (comparable.length) pathCard = { value: 'WebRTC 与本站出口相同', detail: `两条路径都观察到 ${httpIp}；这不代表其他应用或协议也都经过同一出口。`, state: 'ok' };
  else pathCard = { value: '地址族不同，无法直接比对', detail: `本站看到 ${httpIp}；WebRTC 观察到 ${rtcIps.join('、')}。IPv4/IPv6 路径可能不同。`, state: 'warning' };

  const dnsResolvers = Array.isArray(dns?.resolvers) ? dns.resolvers.filter(item => item.role !== 'observer') : [];
  const dnsState = dns?.error || !dns?.lookups ? 'unknown' : dns.verdictStatus === 'split' ? 'warning' : 'ok';
  const dnsValue = dns?.error ? 'DNS 检测不可用' : !dns?.lookups ? '没有测到 DNS 查询' : dns.verdictStatus === 'split' ? '观察到多条解析路径' : `${dns.resolverCount ?? dnsResolvers.length} 组解析器`;
  const dnsDetail = dns?.error || (dnsResolvers.length
    ? '已列出实际响应随机查询的解析器；需由你判断是否符合预期设置。'
    : dns?.verdictDetail || '没有足够结果判断解析器。');
  $('result-cards').replaceChildren(
    resultCard('HTTP / HTTPS 出口', httpIp || '未获取', server?.signals?.networkProvider || 'Cloudflare 未提供网络归属', httpIp ? 'ok' : 'unknown'),
    resultCard('WebRTC / STUN 路径', pathCard.value, pathCard.detail, pathCard.state),
    resultCard('DNS 解析路径', dnsValue, dnsDetail, dnsState)
  );

  const network = server?.signals || {};
  $('network-details').replaceChildren(
    row('出口 IP', httpIp), row('ASN / 网络运营方', network.networkProvider), row('IP 国家 / 地区', network.networkRegion),
    row('Cloudflare 接入点（诊断）', network.edgeColo), row('HTTP 协议', network.httpProtocol), row('TLS 版本', network.tlsVersion),
    row('TLS 密码套件', network.tlsCipher), row('TLS 加密套件摘要', network.tlsClientCiphersSha1),
    row('TLS 扩展摘要', network.tlsClientExtensionsSha1), row('浏览器压缩格式', network.clientAcceptEncoding),
    row('连接往返（诊断）', server?.diagnostics?.rttMs == null ? null : `${server.diagnostics.rttMs} ms`),
    row('WebRTC 公网候选', rtcIps.join('、') || (rtc?.status === 'unsupported' ? '浏览器不支持' : '未获取'))
  );
  $('browser-details').replaceChildren(...browser.map(([label, value]) => row(label, value)));
  displayDns(dns || { error: 'DNS 检测不可用' });

  const anyMismatch = distinct.length > 0 || (rtcIps.length > 0 && comparable.length === 0);
  const allUnknown = !httpIp && !rtcIps.length && !dnsResolvers.length;
  $('summary-title').textContent = allUnknown ? '这次没拿到足够信息' : anyMismatch ? '发现网络路径不一致' : '本次没有发现明显的路径差异';
  $('summary-copy').textContent = anyMismatch
    ? '请核对 VPN 是否覆盖了 WebRTC 和 IPv6；本次结果提示异常路径，不等于能确认具体原因。'
    : allUnknown ? '检查权限、浏览器限制或网络阻断后，可以再运行一次。'
      : '这是本次浏览器访问的快照；未测到异常不代表所有流量都经过同一出口。';
  document.title = '单次检测报告 · 换境看看';
  $('report').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function runCheck() {
  if (busy) return;
  busy = true;
  $('check').disabled = true; $('run-again').disabled = true;
  $('check-label').textContent = '正在同时检测…';
  $('status').textContent = '正在检查 HTTPS 出口、WebRTC/STUN、DNS 和浏览器环境';
  $('report').hidden = true;
  const browser = browserDetails();
  const serverTask = requestJson('/api/check', {}, 12000).catch(error => ({ error: error.message, signals: {} }));
  const rtcTask = gatherWebRtc().catch(error => ({ addresses: [], status: error.message }));
  const dnsTask = runDnsCheck().catch(error => ({ error: error.message, resolvers: [], lookups: 0 }));
  try {
    const [server, rtc, dns] = await Promise.all([serverTask, rtcTask, dnsTask]);
    render({ server, rtc, dns, browser });
    $('status').textContent = '本次检测完成；结果只保留在当前页面内存中';
  } catch (error) {
    $('status').textContent = error.message || '检测失败，请重试';
  } finally {
    busy = false; $('check').disabled = false; $('run-again').disabled = false;
    $('check-label').textContent = '开始一次检测';
  }
}

$('check').addEventListener('click', runCheck);
$('run-again').addEventListener('click', runCheck);
