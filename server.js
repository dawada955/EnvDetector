const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const handlerPromise = import('./src/pages-check.mjs');

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

async function sendWebResponse(res, response) {
  const headers = Object.fromEntries(response.headers.entries());
  res.writeHead(response.status, headers);
  res.end(await response.text());
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' stun:; img-src 'self' data: https://*.t.dnsleak.dev; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && ['/', '/app.js', '/evaluate.js', '/style.css'].includes(url.pathname)) {
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.join(root, 'public', name);
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(file));
  }
  if (req.method === 'GET' && ['/api/check', '/api/dns-start', '/api/dns-result'].includes(url.pathname)) {
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ error: '请从检测页面发起请求' }));
    }
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ error: '请求来源无效' }));
    }
    const request = new Request(`http://localhost${url.pathname}${url.search}`, { method: 'GET', headers: req.headers });
    const handlers = await handlerPromise;
    const handler = url.pathname === '/api/check' ? handlers.onRequestGet : url.pathname === '/api/dns-start' ? handlers.onRequestDnsStart : handlers.onRequestDnsResult;
    return sendWebResponse(res, await handler({ request }));
  }
  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: '未找到接口' }));
});

if (require.main === module) server.listen(Number(process.env.PORT) || 3000, process.env.HOST || '127.0.0.1', () => console.log('换境看看：http://localhost:' + (process.env.PORT || 3000)));
module.exports = { server };
