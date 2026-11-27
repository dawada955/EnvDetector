const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../src/evaluate');
const base = { signals: { ua: 'A', ip: '1.2.3.4' }, marker: 'm', idb: 'i' };
test('direct evidence dominates even if environment changed', () => {
  const r = evaluate(base, { signals: { ua: 'B', ip: '5.6.7.8' }, marker: 'm', validSession: false });
  assert.equal(r.suspicion, '高'); assert.equal(r.similarity, 0); assert.equal(r.changed, 2);
});
test('missing data is unknown, not changed or an anonymity claim', () => {
  const r = evaluate(base, { signals: {} });
  assert.equal(r.similarity, null); assert.equal(r.suspicion, '证据不足'); assert.equal(r.changed, 0);
});
test('same features with no session still have high similarity', () => {
  const r = evaluate(base, { signals: base.signals });
  assert.equal(r.similarity, 100); assert.equal(r.suspicion, '较高'); assert.equal(r.evidence.session, false);
});
test('environment changes without markers reduce heuristic suspicion', () => {
  const r = evaluate(base, { signals: { ua: 'B', ip: '9.9.9.9' } });
  assert.equal(r.suspicion, '较低'); assert.equal(r.changed, 2);
});
test('categories identify exact retained and changed features', () => {
  const r = evaluate({ signals: { publicIp: '203.0.113.1', screen: '1920x1080', ua: 'A' }, marker: 'm' }, { signals: { publicIp: '203.0.113.2', screen: '1920x1080', ua: 'A' }, marker: 'm' });
  const group = id => r.groups.find(g => g.id === id);
  assert.equal(group('session').state, 'linked');
  assert.deepEqual(group('session').matches, ['localStorage 原标记']);
  assert.equal(group('network').state, 'changed');
  assert.equal(group('network').status, '公网 IP 已变化');
  assert.match(group('network').reason, /203\.0\.113\.1.*203\.0\.113\.2/);
  assert.deepEqual(group('device').matches, ['屏幕']);
  assert.deepEqual(group('browser').matches, ['浏览器 UA']);
});
test('unavailable network data is not treated as a successful network change', () => {
  const r = evaluate({ signals: { publicIp: '203.0.113.1' } }, { signals: {} });
  const network = r.groups.find(g => g.id === 'network');
  assert.equal(network.state, 'unknown'); assert.equal(network.changes.length, 0);
  assert.equal(network.status, '当前公网 IP 未获取');
  assert.match(network.reason, /无法判断/);
});
test('identical public IP is reported as an exact match', () => {
  const r = evaluate({ signals: { publicIp: '203.0.113.1' } }, { signals: { publicIp: '203.0.113.1' } });
  assert.equal(r.groups.find(g => g.id === 'network').status, '公网 IP 相同');
});
