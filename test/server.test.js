const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
test('HTTP workflow: baseline, original session, clean environment, validation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-observer-'));
  process.env.DATA_FILE = path.join(dir, 'state.json');
  const { server } = require('../server');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  async function check(body, cookie, extraHeaders = {}) {
    const response = await fetch(url + '/api/check', { method: 'POST', headers: { 'Content-Type': 'application/json', ...extraHeaders, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    return { response, data: await response.json() };
  }
  try {
    const page = await fetch(url); assert.equal(page.status, 200); assert.match(await page.text(), /开始检查/);
    const unknown = await check({ batch: 'b'.repeat(32), mode: 'compare', signals: {} });
    assert.equal(unknown.response.status, 404);
    assert.equal(fs.existsSync(process.env.DATA_FILE), false);
    const batch = 'a'.repeat(32);
    const first = await check({ batch, signals: { ua: 'Original', publicIp: '198.51.100.8', networkProvider: 'spoofed', tlsVersion: 'spoofed' } }, null, { 'CF-Connecting-IP': '203.0.113.1' });
    assert.equal(first.data.baselineCreated, true); assert.equal(first.data.result, null); assert.equal(first.data.signals.ip, null);
    assert.equal(first.data.signals.publicIp, '203.0.113.1');
    assert.equal(first.data.signals.networkProvider, null); assert.equal(first.data.signals.tlsVersion, null);
    assert.match(first.response.headers.get('content-security-policy'), /connect-src 'self'/);
    const cookie = first.response.headers.get('set-cookie').split(';')[0]; assert.match(cookie, /env_session=/);
    const again = await check({ batch, signals: { ua: 'Original' }, marker: first.data.markerToWrite }, cookie, { 'CF-Connecting-IP': '203.0.113.1' });
    assert.equal(again.data.result.evidence.session, true); assert.equal(again.data.result.evidence.local, true); assert.equal(again.data.result.suspicion, '高');
    const clean = await check({ batch, signals: { ua: 'New' } });
    assert.equal(clean.data.result.evidence.session, false); assert.equal(clean.data.result.evidence.local, false); assert.equal(clean.data.result.suspicion, '较低'); assert.equal(clean.data.markerToWrite, null);
    assert.equal(clean.response.headers.get('set-cookie'), null);
    const changedIp = await check({ batch, signals: { ua: 'New', publicIp: '203.0.113.1' } }, null, { 'CF-Connecting-IP': '203.0.113.2' });
    assert.equal(changedIp.data.result.rows.find(r => r.key === 'publicIp').state, 'changed');
    const invalidIp = await check({ batch, signals: { publicIp: 'not-an-ip' } });
    assert.equal(invalidIp.data.signals.publicIp, null);
    assert.equal(invalidIp.data.networkSource, null);
    const persisted = JSON.parse(fs.readFileSync(process.env.DATA_FILE)); assert.equal(persisted.batches[batch].signals.ua, 'Original');
    const invalid = await check({ batch: '../bad' }); assert.equal(invalid.response.status, 400);
    const cross = await fetch(url + '/api/check', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' }, body: '{}' }); assert.equal(cross.status, 403);
  } finally { await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); }
});
