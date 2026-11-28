const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compare, fields } = require('../public/evaluate');

test('same browser and network signals produce a high association score with exact IP evidence', () => {
  const baseline = { ua: 'Browser A', platform: 'OS A', publicIp: '203.0.113.7', canvas: 'canvas-a' };
  const result = compare(baseline, { ...baseline });
  assert.equal(result.similarity, 100);
  assert.equal(result.probability, 100);
  assert.equal(result.level, 'very-high');
  assert.equal(result.suspicion, '非常高');
  assert.equal(result.groups.find(group => group.id === 'network_ip').status, '公网 IP 完全相同');
  assert.equal(result.rows.find(row => row.key === 'canvas').state, 'same');
});

test('weighted grades progress through low, medium, high and very high', () => {
  const baseline = Object.fromEntries(fields.map(([key]) => [key, `base-${key}`]));
  function resultWithMatches(keys) {
    const matching = new Set(keys);
    const current = Object.fromEntries(fields.map(([key]) => [key, matching.has(key) ? `base-${key}` : `changed-${key}`]));
    return compare(baseline, current);
  }
  assert.equal(resultWithMatches(['publicIp']).level, 'low');
  assert.equal(resultWithMatches(fields.filter(([key]) => !['canvas', 'gpu', 'publicIp'].includes(key)).map(([key]) => key)).level, 'medium');
  assert.equal(resultWithMatches(fields.filter(([key]) => key !== 'publicIp').map(([key]) => key)).level, 'high');
  assert.equal(resultWithMatches(fields.map(([key]) => key)).level, 'very-high');
});

test('multiple independent matching signals can satisfy a combined association condition', () => {
  const baseline = Object.fromEntries(fields.map(([key]) => [key, `base-${key}`]));
  const current = { ...baseline, publicIp: 'changed-ip' };
  const result = compare(baseline, current);
  assert.equal(result.combinationStatus.state, 'strong');
  assert.equal(result.combinationStatus.label, '达到较强关联条件');
  assert.ok(result.satisfiedCombinations.some(rule => rule.id === 'canvas_gpu_screen'));
});

test('missing values remain unknown and do not create a false difference', () => {
  const result = compare({}, {});
  assert.equal(result.similarity, null);
  assert.equal(result.suspicion, '证据不足');
  assert.equal(result.level, 'insufficient');
  assert.equal(result.changed, 0);
  assert.equal(result.coverage, 0);
});

test('IP changes are reported exactly while other browser matches remain visible', () => {
  const baseline = { publicIp: '203.0.113.7', ua: 'Browser A' };
  const result = compare(baseline, { publicIp: '198.51.100.9', ua: 'Browser A' });
  const network = result.groups.find(group => group.id === 'network_ip');
  assert.equal(network.status, '公网 IP 已变化');
  assert.match(network.reason, /203\.0\.113\.7.*198\.51\.100\.9/);
  assert.equal(result.groups.find(group => group.id === 'browser').state, 'similar');
  assert.ok(result.rows.some(row => row.weight > 0));
  assert.ok(fields.some(([key]) => key === 'publicIp'));
});
