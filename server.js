const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isIP } = require('node:net');
const { evaluate, fields } = require('./src/evaluate');
const root = __dirname;
const dataFile = process.env.DATA_FILE || path.join(root, 'data', 'state.json');
let db = { batches: {}, sessions: {} };
if (fs.existsSync(dataFile)) db = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
function persist() {
  fs.mkdirSync(path.dirname(dataFile), { recursive: true });
  const temporary = dataFile + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(db), { mode: 0o600 });
  fs.renameSync(temporary, dataFile);
}
function reply(res, code, value, extra = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(value));
}
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && ['/', '/app.js', '/style.css'].includes(url.pathname)) {
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript; charset=utf-8' : name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(path.join(root, 'public', name)));
  }
  if (req.method !== 'POST' || url.pathname !== '/api/check') return reply(res, 404, { error: '未找到接口' });
  if (req.headers['sec-fetch-site'] === 'cross-site') return reply(res, 403, { error: '请从检测页面发起请求' });
  if (!(req.headers['content-type'] || '').startsWith('application/json')) return reply(res, 415, { error: '需要 JSON 请求' });
  try {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (Buffer.byteLength(raw) > 32768) { reply(res, 413, { error: '请求过大' }); return; } }
    const input = JSON.parse(raw);
    if (!/^[a-f0-9]{32}$/.test(input.batch || '')) return reply(res, 400, { error: '测试编号格式无效' });
    const signals = {};
    const edgeOnlySignals = new Set(['publicIp', 'networkProvider', 'networkRegion', 'edgeColo', 'edgeTimezone', 'httpProtocol', 'clientAcceptEncoding', 'tlsVersion', 'tlsClientCiphersSha1', 'tlsClientExtensionsSha1']);
    for (const [key] of fields) {
      const v = input.signals?.[key];
      signals[key] = edgeOnlySignals.has(key) ? null : typeof v === 'string' && v.length <= 2048 ? v : null;
    }
    signals.ip = null;
    const cloudflareIp = req.headers['cf-connecting-ip'];
    const hasCloudflareIp = typeof cloudflareIp === 'string' && isIP(cloudflareIp) > 0;
    signals.publicIp = hasCloudflareIp ? cloudflareIp : null;
    const networkSource = hasCloudflareIp ? 'pages' : null;
    const token = /(?:^|;\s*)env_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    const session = token && db.sessions[token];
    const validSession = Boolean(session && session.batch === input.batch && session.expires > Date.now());
    const baseline = db.batches[input.batch];
    if (input.mode === 'compare' && !baseline) return reply(res, 404, { error: '未找到原环境，请返回首页新建测试' });
    if (!baseline && Object.keys(db.batches).length >= 1000) return reply(res, 503, { error: '测试批次数量已达上限，请由管理员清理数据' });
    const marker = typeof input.marker === 'string' && /^[a-f0-9]{32}$/.test(input.marker) ? input.marker : null;
    const idb = typeof input.idb === 'string' && /^[a-f0-9]{32}$/.test(input.idb) ? input.idb : null;
    const result = baseline ? evaluate(baseline, { signals, marker, idb, validSession }) : null;
    const newMarker = crypto.randomBytes(16).toString('hex');
    if (!baseline) db.batches[input.batch] = { signals, marker: newMarker, idb: newMarker, createdAt: new Date().toISOString() };
    // Only baseline creation signs in: revisiting must not contaminate later checks.
    const nextToken = crypto.randomBytes(32).toString('hex');
    if (validSession) delete db.sessions[token];
    for (const [key, value] of Object.entries(db.sessions)) if (value.expires <= Date.now()) delete db.sessions[key];
    if (Object.keys(db.sessions).length >= 5000) delete db.sessions[Object.keys(db.sessions)[0]];
    if (!baseline || validSession) db.sessions[nextToken] = { batch: input.batch, expires: Date.now() + 30 * 86400000 };
    persist();
    const secureCookie = process.env.SECURE_COOKIES === '1' || req.socket.encrypted;
    const networkNote = networkSource === 'pages'
      ? '公网 IP 来自 Cloudflare Pages 收到的 CF-Connecting-IP；两次访问本站时可直接比较。'
      : '当前部署没有提供可信的公网 IP；该项不计分。';
    reply(res, 200, { baselineCreated: !baseline, baselineAt: db.batches[input.batch].createdAt, result, signals, markerToWrite: baseline ? null : newMarker, networkSource, networkNote, networkDiagnostics: { colo: null, rttMs: null } }, !baseline || validSession ? { 'Set-Cookie': `env_session=${nextToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secureCookie ? '; Secure' : ''}` } : {});
  } catch (e) { reply(res, e instanceof SyntaxError ? 400 : 500, { error: e instanceof SyntaxError ? '数据格式错误' : '检测失败，请重试或检查服务日志' }); console.error(e.message); }
});
if (require.main === module) server.listen(Number(process.env.PORT) || 3000, process.env.HOST || '127.0.0.1', () => console.log('环境侦测器：http://localhost:' + (process.env.PORT || 3000)));
module.exports = { server };
