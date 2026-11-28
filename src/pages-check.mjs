const dnsService = 'https://dnsleak.dev/api';

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    }
  });
}

function text(value, max = 128) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function flag(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return null;
  if (value.toLowerCase() === 'yes') return true;
  if (value.toLowerCase() === 'no') return false;
  return null;
}

function validIp(value) {
  if (typeof value !== 'string' || value.length > 45) return false;
  const v4 = value.split('.');
  if (v4.length === 4 && v4.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return true;
  return value.includes(':') && /^[a-f\d:]+$/i.test(value) && !value.includes(':::') && (value.match(/::/g) || []).length <= 1;
}

function cfSignals(request) {
  const cf = request.cf || {};
  const ip = request.cf ? request.headers.get('cf-connecting-ip') : null;
  const asn = Number.isInteger(cf.asn) && cf.asn > 0 ? `AS${cf.asn}` : null;
  const org = text(cf.asOrganization);
  return {
    publicIp: validIp(ip) ? ip : null,
    networkProvider: [asn, org].filter(Boolean).join(' · ') || null,
    networkRegion: [text(cf.country, 8), text(cf.regionCode, 16)].filter(Boolean).join(' · ') || null,
    edgeTimezone: text(cf.timezone),
    edgeColo: text(cf.colo, 8),
    httpProtocol: text(cf.httpProtocol, 32),
    tlsVersion: text(cf.tlsVersion, 32),
    tlsCipher: text(cf.tlsCipher, 128),
    tlsClientCiphersSha1: text(cf.tlsClientCiphersSha1, 128),
    tlsClientExtensionsSha1: text(cf.tlsClientExtensionsSha1, 128),
    clientAcceptEncoding: text(cf.clientAcceptEncoding, 64)
  };
}

async function privacyLookup(ip, apiKey) {
  if (!ip) return { status: 'unavailable', note: '本站未取得出口 IP，无法查询 VPN 情报。' };
  const url = new URL(`https://proxycheck.io/v2/${encodeURIComponent(ip)}`);
  url.searchParams.set('vpn', '1');
  url.searchParams.set('asn', '1');
  if (apiKey) url.searchParams.set('key', apiKey);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal, cf: { cacheTtl: 0, cacheEverything: false } });
    const data = await response.json().catch(() => null);
    const resultStatus = text(data?.status, 32)?.toLowerCase() || '未知状态';
    const serviceMessage = text(data?.message || data?.error, 180);
    if (!response.ok) {
      return { status: 'unavailable', note: `VPN 情报服务返回 HTTP ${response.status}${serviceMessage ? `：${serviceMessage}` : `（${resultStatus}）`}` };
    }
    if (!data || typeof data !== 'object') return { status: 'unavailable', note: 'VPN 情报服务返回的内容无法解析。' };
    const row = data[ip] || Object.entries(data).find(([address]) => address.toLowerCase() === ip.toLowerCase())?.[1];
    if (!['ok', 'warning'].includes(resultStatus)) {
      return { status: 'unavailable', note: serviceMessage ? `VPN 情报服务反馈：${serviceMessage}` : `VPN 情报服务状态为“${resultStatus}”，暂时无法判断。` };
    }
    const proxyFlag = flag(row?.proxy);
    if (!row || proxyFlag === null) {
      return { status: 'unavailable', note: serviceMessage ? `VPN 情报服务反馈：${serviceMessage}` : `VPN 情报服务状态为“${resultStatus}”，但没有返回可判断的 IP 标记。` };
    }
    const type = text(row.type, 48);
    const vpn = type?.toLowerCase() === 'vpn' || flag(row.vpn) === true;
    const proxy = proxyFlag;
    const hosting = type?.toLowerCase() === 'datacenter';
    return {
      status: vpn || proxy ? 'flagged' : 'clear',
      vpn, proxy, anonymous: proxy, hosting,
      service: text(row.operator || type, 96),
      provider: text(row.provider, 128),
      country: text(row.country, 64),
      source: 'proxycheck.io',
      note: vpn ? 'IP 情报库把当前出口标记为 VPN；这不能还原 VPN 前的真实 IP。'
        : proxy ? `IP 情报库把当前出口标记为代理${type ? `（${type}）` : ''}，不等于确认是 VPN。`
          : 'IP 情报库暂未标记当前出口；未标记不代表一定没有 VPN。'
    };
  } catch {
    return { status: 'unavailable', note: 'VPN 情报服务暂时无法查询。' };
  } finally { clearTimeout(timeout); }
}

export async function onRequestGet({ request, env = {} }) {
  const signals = cfSignals(request);
  const cf = request.cf || {};
  const rtt = Number.isFinite(cf.clientTcpRtt) ? cf.clientTcpRtt : cf.clientQuicRtt;
  const apiKey = env.PROXYCHECK_API_KEY || (typeof process !== 'undefined' ? process.env?.PROXYCHECK_API_KEY : '');
  const wantsVpn = new URL(request.url).searchParams.get('vpn') === '1';
  const vpn = wantsVpn ? await privacyLookup(signals.publicIp, apiKey) : { status: 'not-requested' };
  return json({
    signals,
    vpn,
    diagnostics: {
      rttMs: Number.isFinite(rtt) && rtt >= 0 ? Math.round(rtt) : null,
      source: signals.publicIp ? 'cloudflare-edge' : null
    }
  });
}

export async function onRequestDnsStart() {
  try {
    const response = await fetch(`${dnsService}/new`, {
      headers: { Accept: 'application/json' },
      cf: { cacheTtl: 0, cacheEverything: false }
    });
    if (!response.ok) return json({ error: response.status === 429 ? 'DNS 探针正忙，请稍后再试' : 'DNS 探针暂不可用' }, response.status === 429 ? 429 : 502);
    const result = await response.json();
    if (!/^[a-z0-9]{8,40}$/.test(result.testId || '') || !Array.isArray(result.hostnames)) return json({ error: 'DNS 探针返回的数据无效' }, 502);
    const hostnames = result.hostnames.filter(host => typeof host === 'string' && /^[a-z0-9-]+\.t\.dnsleak\.dev$/.test(host));
    if (!hostnames.length) return json({ error: 'DNS 探针未提供可用的测试域名' }, 502);
    return json({ testId: result.testId, hostnames });
  } catch {
    return json({ error: '连接 DNS 探针失败' }, 502);
  }
}

export async function onRequestDnsResult({ request }) {
  const testId = new URL(request.url).searchParams.get('id') || '';
  if (!/^[a-z0-9]{8,40}$/.test(testId)) return json({ error: 'DNS 测试编号无效' }, 400);
  try {
    const response = await fetch(`${dnsService}/result/${encodeURIComponent(testId)}`, {
      headers: { Accept: 'application/json' },
      cf: { cacheTtl: 0, cacheEverything: false }
    });
    if (!response.ok) return json({ error: response.status === 429 ? 'DNS 探针正忙' : '暂时拿不到 DNS 检测结果' }, response.status === 429 ? 429 : 502);
    const result = await response.json();
    if (result.testId !== testId || !Array.isArray(result.resolvers)) return json({ error: 'DNS 探针返回的数据无效' }, 502);
    // Deliberately omit the provider's `client` field: its API request reached it from this edge function.
    const resolvers = result.resolvers.slice(0, 40).map(row => ({
      ip: text(row.ip, 45),
      city: text(row.city),
      country: text(row.country),
      countryCode: text(row.countryCode, 8),
      asn: Number.isInteger(row.asn) ? row.asn : null,
      org: text(row.org),
      hostname: text(row.hostname),
      status: text(row.status, 32),
      role: text(row.role, 16),
      transport: text(row.transport, 16),
      dnssecOk: typeof row.dnssecOk === 'boolean' ? row.dnssecOk : null,
      ecs: text(row.ecs, 64)
    }));
    return json({
      testId,
      lookups: Number.isInteger(result.lookups) ? result.lookups : 0,
      resolverCount: Array.isArray(result.groups) ? result.groups.length : resolvers.length,
      resolvers,
      truncated: Boolean(result.truncated),
      verdictStatus: text(result.verdict?.status, 32),
      verdictDetail: text(result.verdict?.detail, 500)
    });
  } catch {
    return json({ error: '连接 DNS 探针失败' }, 502);
  }
}
