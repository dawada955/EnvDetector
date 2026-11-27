const { test } = require('node:test');
const assert = require('node:assert/strict');

test('local server serves linked identity comparison without storing a baseline', async () => {
  const { server } = require('../server');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  try {
    const page = await fetch(url);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /开始比对/);
    assert.match(html, /WebRTC 与 DNS/);
    assert.match(html, /proxycheck\.io/);
    assert.match(html, /复制检测链接/);

    const response = await fetch(url + '/api/check', { headers: { 'CF-Connecting-IP': '203.0.113.10' } });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.signals.publicIp, null);
    assert.equal(data.result, undefined);
    assert.equal(data.vpn.status, 'not-requested');
    assert.equal(response.headers.get('cache-control'), 'no-store');

    const write = await fetch(url + '/api/check', { method: 'POST' });
    assert.equal(write.status, 404);
    const cross = await fetch(url + '/api/check', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(cross.status, 403);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
