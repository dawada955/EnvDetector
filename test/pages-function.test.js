const { test } = require('node:test');
const assert = require('node:assert/strict');
const handlersPromise = import('../src/pages-check.mjs');

function request(url = 'https://example.pages.dev/api/check', headers = {}, cf) {
  const value = new Request(url, { headers });
  if (cf) Object.defineProperty(value, 'cf', { value: cf });
  return value;
}

test('single check returns Cloudflare-observed metadata without a database', async () => {
  const { onRequestGet } = await handlersPromise;
  const response = await onRequestGet({ request: request(undefined, { 'CF-Connecting-IP': '203.0.113.12' }, {
    asn: 64500, asOrganization: 'Example ISP', country: 'CN', regionCode: 'SH', timezone: 'Asia/Shanghai',
    colo: 'SHA', httpProtocol: 'HTTP/3', tlsVersion: 'TLSv1.3', tlsCipher: 'TLS_AES_128_GCM_SHA256', clientQuicRtt: 26
  }) });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(data.signals.publicIp, '203.0.113.12');
  assert.equal(data.signals.networkProvider, 'AS64500 · Example ISP');
  assert.equal(data.signals.networkRegion, 'CN · SH');
  assert.equal(data.signals.tlsVersion, 'TLSv1.3');
  assert.equal(data.diagnostics.rttMs, 26);
  assert.equal(data.result, undefined);
});

test('local or non-Cloudflare requests do not trust a forged visitor-IP header', async () => {
  const { onRequestGet } = await handlersPromise;
  const response = await onRequestGet({ request: request(undefined, { 'CF-Connecting-IP': '203.0.113.12' }) });
  const data = await response.json();
  assert.equal(data.signals.publicIp, null);
  assert.equal(data.diagnostics.source, null);
});

test('VPN intelligence is only queried for the result view and reports VPN/proxy flags', async () => {
  const { onRequestGet } = await handlersPromise;
  const originalFetch = global.fetch;
  global.fetch = async url => {
    assert.equal(String(url), 'https://proxycheck.io/v2/203.0.113.12?vpn=1&asn=1&key=test-key');
    return Response.json({ status: 'ok', '203.0.113.12': { proxy: 'yes', type: 'VPN', operator: 'Example VPN', provider: 'Example Network', country: 'CN' } });
  };
  try {
    const response = await onRequestGet({
      request: request('https://example.pages.dev/api/check?vpn=1', { 'CF-Connecting-IP': '203.0.113.12' }, { asn: 64500 }),
      env: { PROXYCHECK_API_KEY: 'test-key' }
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.vpn.status, 'flagged');
    assert.equal(data.vpn.vpn, true);
    assert.equal(data.vpn.service, 'Example VPN');
    assert.equal(data.vpn.provider, 'Example Network');
    assert.equal(data.vpn.source, 'proxycheck.io');
  } finally { global.fetch = originalFetch; }
});

test('VPN intelligence surfaces provider denials instead of hiding them as an unknown result', async () => {
  const { onRequestGet } = await handlersPromise;
  const originalFetch = global.fetch;
  global.fetch = async () => Response.json({ status: 'denied', message: 'Daily query limit reached' });
  try {
    const response = await onRequestGet({
      request: request('https://example.pages.dev/api/check?vpn=1', { 'CF-Connecting-IP': '203.0.113.12' }, { asn: 64500 })
    });
    const data = await response.json();
    assert.equal(data.vpn.status, 'unavailable');
    assert.match(data.vpn.note, /Daily query limit reached/);
  } finally { global.fetch = originalFetch; }
});

test('VPN intelligence accepts boolean flags from newer provider responses', async () => {
  const { onRequestGet } = await handlersPromise;
  const originalFetch = global.fetch;
  global.fetch = async () => Response.json({ status: 'ok', '203.0.113.12': { proxy: false, vpn: false, type: 'Residential' } });
  try {
    const response = await onRequestGet({
      request: request('https://example.pages.dev/api/check?vpn=1', { 'CF-Connecting-IP': '203.0.113.12' }, { asn: 64500 })
    });
    const data = await response.json();
    assert.equal(data.vpn.status, 'clear');
    assert.equal(data.vpn.vpn, false);
    assert.equal(data.vpn.proxy, false);
  } finally { global.fetch = originalFetch; }
});

test('DNS start proxies one-use hostnames and omits the probe caller address', async () => {
  const { onRequestDnsStart } = await handlersPromise;
  const originalFetch = global.fetch;
  global.fetch = async url => {
    assert.equal(String(url), 'https://dnsleak.dev/api/new');
    return Response.json({ testId: 'abc12345xy', client: { ip: '198.51.100.9' }, hostnames: ['abc12345xy-a01.t.dnsleak.dev', 'evil.example'] });
  };
  try {
    const response = await onRequestDnsStart({});
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data, { testId: 'abc12345xy', hostnames: ['abc12345xy-a01.t.dnsleak.dev'] });
    assert.equal(data.client, undefined);
  } finally { global.fetch = originalFetch; }
});

test('DNS result validates the one-use test id and omits the relay edge IP', async () => {
  const { onRequestDnsResult } = await handlersPromise;
  const originalFetch = global.fetch;
  let called = false;
  global.fetch = async url => {
    called = true;
    assert.equal(String(url), 'https://dnsleak.dev/api/result/abc12345xy');
    return Response.json({
      testId: 'abc12345xy', client: { ip: '198.51.100.9' }, lookups: 6,
      groups: [{ label: 'Example resolver' }],
      resolvers: [{ ip: '192.0.2.8', org: 'Example DNS', country: 'CN', role: 'resolver', status: 'matched', transport: 'udp', dnssecOk: true }],
      verdict: { status: 'no_leak', detail: 'observed one resolver' }
    });
  };
  try {
    const response = await onRequestDnsResult({ request: request('https://example.pages.dev/api/dns-result?id=abc12345xy') });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.resolverCount, 1);
    assert.equal(data.resolvers[0].org, 'Example DNS');
    assert.equal(data.client, undefined);
    assert.equal(data.resolvers[0].ip, '192.0.2.8');
    const invalid = await onRequestDnsResult({ request: request('https://example.pages.dev/api/dns-result?id=../bad') });
    assert.equal(invalid.status, 400);
    assert.equal(called, true);
  } finally { global.fetch = originalFetch; }
});
