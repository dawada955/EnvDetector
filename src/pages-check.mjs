import evaluator from './evaluate.js';

const { evaluate, fields } = evaluator;
const maxBodyBytes = 32768;
const retentionMs = 30 * 24 * 60 * 60 * 1000;
const sessionLifetimeSeconds = 30 * 24 * 60 * 60;

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers
    }
  });
}

function randomHex(bytes) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, value => value.toString(16).padStart(2, '0')).join('');
}

function validIp(value) {
  if (typeof value !== 'string' || value.length > 45) return false;
  const octets = value.split('.');
  if (octets.length === 4 && octets.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return true;
  if (!value.includes(':')) return false;
  let address = value;
  if (address.includes('.')) {
    const index = address.lastIndexOf(':');
    const tail = address.slice(index + 1).split('.');
    if (index < 0 || tail.length !== 4 || !tail.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;
    const first = (Number(tail[0]) * 256 + Number(tail[1])).toString(16);
    const second = (Number(tail[2]) * 256 + Number(tail[3])).toString(16);
    address = address.slice(0, index) + ':' + first + ':' + second;
  }
  if (!/^[a-f\d:]+$/i.test(address) || address.includes(':::') || (address.match(/::/g) || []).length > 1) return false;
  const compressed = address.includes('::');
  const parts = address.split(':').filter(Boolean);
  if (parts.some(part => part.length > 4)) return false;
  return compressed ? parts.length < 8 : parts.length === 8;
}

function readCookie(request, name) {
  const entry = (request.headers.get('cookie') || '').split(';').map(value => value.trim()).find(value => value.startsWith(name + '='));
  const token = entry?.slice(name.length + 1) || '';
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}

export async function onRequestPost({ request, env }) {
  if (!env?.DB) return json({ error: '服务端数据库尚未绑定，请检查 Pages 的 D1 设置。' }, 503);
  if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: '请从检测页面发起请求' }, 403);
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return json({ error: '请求来源无效' }, 403);
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return json({ error: '需要 JSON 请求' }, 415);
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > maxBodyBytes) return json({ error: '请求过大' }, 413);

  let input;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > maxBodyBytes) return json({ error: '请求过大' }, 413);
    input = JSON.parse(raw);
  } catch {
    return json({ error: '数据格式错误' }, 400);
  }
  if (!input || !/^[a-f0-9]{32}$/.test(input.batch || '')) return json({ error: '测试编号格式无效' }, 400);
  if (!['create', 'compare'].includes(input.mode)) return json({ error: '测试方式无效' }, 400);

  try {
    const now = Date.now();
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();
    await env.DB.prepare('DELETE FROM sessions WHERE batch_id IN (SELECT batch_id FROM batches WHERE expires_at <= ?)').bind(now).run();
    await env.DB.prepare('DELETE FROM batches WHERE expires_at <= ?').bind(now).run();

    const batchId = input.batch;
    const getBaseline = () => env.DB.prepare('SELECT batch_id, signals_json, marker, created_at, expires_at FROM batches WHERE batch_id = ?').bind(batchId).first();
    let baseline = await getBaseline();
    if (input.mode === 'compare' && !baseline) return json({ error: '未找到原环境，请返回首页新建测试' }, 404);

    const signals = {};
    const cloudflareSignalKeys = new Set([
      'publicIp', 'networkProvider', 'networkRegion', 'edgeColo', 'edgeTimezone', 'httpProtocol',
      'clientAcceptEncoding', 'tlsVersion', 'tlsClientCiphersSha1', 'tlsClientExtensionsSha1'
    ]);
    for (const [key] of fields) {
      const value = input.signals?.[key];
      signals[key] = cloudflareSignalKeys.has(key) ? null : typeof value === 'string' && value.length <= 2048 ? value : null;
    }
    // Cloudflare supplies these values at the edge. Never trust browser-submitted network metadata.
    const visitorIp = request.headers.get('cf-connecting-ip');
    signals.publicIp = validIp(visitorIp) ? visitorIp : null;
    const cf = request.cf || {};
    const cfText = value => typeof value === 'string' && value.trim() ? value.trim().slice(0, 128) : null;
    const asn = Number.isInteger(cf.asn) && cf.asn > 0 ? `AS${cf.asn}` : null;
    const organization = cfText(cf.asOrganization);
    signals.networkProvider = [asn, organization].filter(Boolean).join(' · ') || null;
    signals.networkRegion = [cfText(cf.country), cfText(cf.regionCode)].filter(Boolean).join(' · ') || null;
    signals.edgeColo = cfText(cf.colo);
    signals.edgeTimezone = cfText(cf.timezone);
    signals.httpProtocol = cfText(cf.httpProtocol);
    signals.clientAcceptEncoding = cfText(cf.clientAcceptEncoding);
    signals.tlsVersion = cfText(cf.tlsVersion);
    signals.tlsClientCiphersSha1 = cfText(cf.tlsClientCiphersSha1);
    signals.tlsClientExtensionsSha1 = cfText(cf.tlsClientExtensionsSha1);
    const rtt = Number.isFinite(cf.clientTcpRtt) ? cf.clientTcpRtt : cf.clientQuicRtt;
    const rttMs = Number.isFinite(rtt) && rtt >= 0 ? Math.round(rtt) : null;

    let baselineCreated = false;
    let markerToWrite = null;
    if (!baseline && input.mode === 'create') {
      markerToWrite = randomHex(16);
      const createdAt = new Date(now).toISOString();
      const insert = await env.DB.prepare('INSERT OR IGNORE INTO batches (batch_id, signals_json, marker, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .bind(batchId, JSON.stringify(signals), markerToWrite, createdAt, now + retentionMs).run();
      baselineCreated = Number(insert.meta?.changes || 0) > 0;
      baseline = await getBaseline();
      if (!baseline) throw Error('无法保存测试基线');
      if (!baselineCreated) markerToWrite = null;
    }

    const token = readCookie(request, 'env_session');
    const session = token ? await env.DB.prepare('SELECT batch_id, expires_at FROM sessions WHERE token = ? AND expires_at > ?').bind(token, now).first() : null;
    const validSession = Boolean(session && session.batch_id === batchId && session.expires_at > now);
    const marker = typeof input.marker === 'string' && /^[a-f0-9]{32}$/.test(input.marker) ? input.marker : null;
    const idb = typeof input.idb === 'string' && /^[a-f0-9]{32}$/.test(input.idb) ? input.idb : null;
    const result = baselineCreated ? null : baseline ? evaluate({ signals: JSON.parse(baseline.signals_json), marker: baseline.marker, idb: baseline.marker }, { signals, marker, idb, validSession }) : null;

    let setCookie;
    if (baselineCreated || validSession) {
      const nextToken = randomHex(32);
      if (validSession) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
      await env.DB.prepare('INSERT INTO sessions (token, batch_id, expires_at) VALUES (?, ?, ?)').bind(nextToken, batchId, now + retentionMs).run();
      setCookie = `env_session=${nextToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionLifetimeSeconds}; Secure`;
    }

    const networkNote = signals.publicIp
      ? '出口 IP 来自 Cloudflare 边缘；网络归属和 TLS 摘要是辅助线索，不代表访问者身份。'
      : '当前运行环境未提供可用的访客 IP；相关项目不计分。';
    const headers = setCookie ? { 'Set-Cookie': setCookie } : {};
    return json({
      baselineCreated,
      baselineAt: baseline.created_at,
      result,
      signals,
      markerToWrite: baselineCreated ? markerToWrite : null,
      networkSource: signals.publicIp ? 'pages' : null,
      networkNote,
      networkDiagnostics: { colo: signals.edgeColo, rttMs }
    }, 200, headers);
  } catch (error) {
    console.error('Pages check failed:', error?.message || error);
    return json({ error: '检测失败，请重试或检查 Pages Functions 与 D1 绑定。' }, 500);
  }
}
