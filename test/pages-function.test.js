const { test } = require('node:test');
const assert = require('node:assert/strict');

class FakeD1 {
  batches = new Map();
  sessions = new Map();

  prepare(sql) {
    return {
      bind: (...values) => ({
        first: async () => this.first(sql, values),
        run: async () => this.run(sql, values)
      })
    };
  }

  async first(sql, values) {
    if (sql.startsWith('SELECT batch_id, signals_json')) return this.batches.get(values[0]) || null;
    if (sql.startsWith('SELECT batch_id, expires_at FROM sessions')) {
      const session = this.sessions.get(values[0]);
      return session?.expires_at > values[1] ? session : null;
    }
    assert.fail('Unexpected D1 SELECT: ' + sql);
  }

  async run(sql, values) {
    if (sql.startsWith('DELETE FROM sessions WHERE expires_at')) {
      for (const [token, row] of this.sessions) if (row.expires_at <= values[0]) this.sessions.delete(token);
      return { meta: { changes: 0 } };
    }
    if (sql.startsWith('DELETE FROM sessions WHERE batch_id IN')) {
      for (const [token, row] of this.sessions) if (this.batches.get(row.batch_id)?.expires_at <= values[0]) this.sessions.delete(token);
      return { meta: { changes: 0 } };
    }
    if (sql.startsWith('DELETE FROM batches')) {
      for (const [id, row] of this.batches) if (row.expires_at <= values[0]) this.batches.delete(id);
      return { meta: { changes: 0 } };
    }
    if (sql.startsWith('INSERT OR IGNORE INTO batches')) {
      const [batch_id, signals_json, marker, created_at, expires_at] = values;
      if (this.batches.has(batch_id)) return { meta: { changes: 0 } };
      this.batches.set(batch_id, { batch_id, signals_json, marker, created_at, expires_at });
      return { meta: { changes: 1 } };
    }
    if (sql.startsWith('DELETE FROM sessions WHERE token')) return { meta: { changes: Number(this.sessions.delete(values[0])) } };
    if (sql.startsWith('INSERT INTO sessions')) {
      const [token, batch_id, expires_at] = values;
      this.sessions.set(token, { batch_id, expires_at });
      return { meta: { changes: 1 } };
    }
    assert.fail('Unexpected D1 mutation: ' + sql);
  }
}

const handlerPromise = import('../src/pages-check.mjs').then(module => module.onRequestPost);
function makeRequest(body, headers = {}, cf = {}) {
  const request = new Request('https://example.pages.dev/api/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
  Object.defineProperty(request, 'cf', { value: cf });
  return request;
}

test('Pages check stores baseline in D1 and compares Cloudflare visitor IP', async () => {
  const onRequestPost = await handlerPromise;
  const DB = new FakeD1();
  const batch = 'a'.repeat(32);
  const baseline = await onRequestPost({ request: makeRequest({ batch, mode: 'create', signals: { ua: 'Original', publicIp: '198.51.100.5', networkProvider: 'spoofed', tlsVersion: 'spoofed' } }, { 'CF-Connecting-IP': '203.0.113.1' }, { asn: 64500, asOrganization: 'Example ISP', country: 'CN', regionCode: 'SH', colo: 'SHA', timezone: 'Asia/Shanghai', httpProtocol: 'HTTP/2', clientTcpRtt: 32, tlsVersion: 'TLSv1.3', tlsClientCiphersSha1: 'cipher-hash', tlsClientExtensionsSha1: 'extension-hash' }), env: { DB } });
  assert.equal(baseline.status, 200);
  const first = await baseline.json();
  assert.equal(first.baselineCreated, true);
  assert.equal(first.signals.publicIp, '203.0.113.1');
  assert.equal(first.signals.networkProvider, 'AS64500 · Example ISP');
  assert.equal(first.signals.networkRegion, 'CN · SH');
  assert.equal(first.signals.tlsVersion, 'TLSv1.3');
  assert.equal(first.signals.tlsClientCiphersSha1, 'cipher-hash');
  assert.equal(first.networkDiagnostics.rttMs, 32);
  assert.equal(first.networkSource, 'pages');
  assert.match(baseline.headers.get('set-cookie'), /Secure/);
  assert.equal(DB.batches.size, 1);

  const comparison = await onRequestPost({ request: makeRequest({ batch, mode: 'compare', signals: { ua: 'Changed', publicIp: '203.0.113.1', networkProvider: 'spoofed', tlsVersion: 'spoofed' } }, { 'CF-Connecting-IP': '203.0.113.2' }, { asn: 64501, asOrganization: 'Different ISP', country: 'US', regionCode: 'CA', colo: 'LAX', httpProtocol: 'HTTP/3', clientQuicRtt: 70, tlsVersion: 'TLSv1.2', tlsClientCiphersSha1: 'other-cipher', tlsClientExtensionsSha1: 'other-extension' }), env: { DB } });
  assert.equal(comparison.status, 200);
  const result = await comparison.json();
  assert.equal(result.signals.publicIp, '203.0.113.2');
  assert.equal(result.signals.networkProvider, 'AS64501 · Different ISP');
  assert.equal(result.signals.tlsVersion, 'TLSv1.2');
  assert.equal(result.networkDiagnostics.rttMs, 70);
  assert.equal(result.result.rows.find(row => row.key === 'publicIp').state, 'changed');
  assert.equal(result.result.evidence.session, false);
});

test('Pages check rejects malformed requests and reports missing D1 binding', async () => {
  const onRequestPost = await handlerPromise;
  const noBinding = await onRequestPost({ request: makeRequest({}), env: {} });
  assert.equal(noBinding.status, 503);
  const malformed = await onRequestPost({ request: makeRequest({ batch: 'bad', mode: 'create' }), env: { DB: new FakeD1() } });
  assert.equal(malformed.status, 400);
  const invalidMode = await onRequestPost({ request: makeRequest({ batch: 'b'.repeat(32), mode: 'start' }), env: { DB: new FakeD1() } });
  assert.equal(invalidMode.status, 400);
});
