(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.EnvCompare = api;
})(globalThis, function () {
  'use strict';
  const fields = [
    ['ua', '浏览器 UA', 8], ['platform', '平台', 4], ['language', '语言', 4], ['timezone', '浏览器时区', 6],
    ['screen', '屏幕', 5], ['ratio', '像素比', 3], ['cores', '逻辑处理器', 4], ['memory', '设备内存', 3],
    ['touch', '触控点', 2], ['canvas', 'Canvas 摘要', 12], ['gpu', 'WebGL 渲染器', 10],
    ['publicIp', '公网 IP（本站入口）', 20], ['networkProvider', '运营商 / ASN', 2], ['networkRegion', '公网 IP 地区', 1],
    ['edgeColo', 'Cloudflare 接入点（诊断）', 0], ['edgeTimezone', 'IP 归属时区', 0], ['httpProtocol', 'HTTP 协议（诊断）', 0],
    ['clientAcceptEncoding', '浏览器压缩格式', 0], ['tlsVersion', 'TLS 版本', 1], ['tlsClientCiphersSha1', 'TLS 加密套件摘要', 2],
    ['tlsClientExtensionsSha1', 'TLS 扩展摘要', 2]
  ];
  const categories = [
    { id: 'network_ip', label: '出口 IP', keys: ['publicIp'], note: '只比较两次访问本站时看到的出口 IP；相同不等于同一个人。' },
    { id: 'network_route', label: '网络归属', keys: ['networkProvider', 'networkRegion'], note: '运营商、地区相同只是弱相似线索。' },
    { id: 'network_connection', label: '连接特征', keys: ['httpProtocol', 'clientAcceptEncoding', 'tlsVersion', 'tlsClientCiphersSha1', 'tlsClientExtensionsSha1'], note: '连接特征可能随浏览器或网络变化，不是个人身份。' },
    { id: 'device', label: '设备样子', keys: ['platform', 'screen', 'ratio', 'cores', 'memory', 'touch', 'gpu', 'canvas'], note: '硬件与渲染特征相似不等于同一设备。' },
    { id: 'browser', label: '浏览器设置', keys: ['ua', 'language', 'timezone'], note: '浏览器配置可能由多人共享，不作为唯一身份标识。' }
  ];

  // These are AND conditions across different signal families. They are stronger
  // than a single matching value, but still remain heuristic evidence.
  const combinations = [
    { id: 'ip_canvas', label: '出口 IP + Canvas', keys: ['publicIp', 'canvas'], note: '出口路径和渲染摘要同时相同，达到较强关联条件。' },
    { id: 'canvas_gpu_screen', label: 'Canvas + WebGL + 屏幕', keys: ['canvas', 'gpu', 'screen'], note: '渲染、图形设备和屏幕参数同时相同，达到较强设备关联条件。' },
    { id: 'browser_device_network', label: '浏览器 + 设备 + 网络归属', keys: ['ua', 'screen', 'networkProvider'], note: '浏览器、设备和网络归属同时相同，达到中强关联条件。' }
  ];

  function compare(baseline, current) {
    let same = 0, total = 0;
    const rows = fields.map(([key, label, weight]) => {
      const before = baseline?.[key] ?? null, after = current?.[key] ?? null;
      const comparable = typeof before === 'string' && typeof after === 'string';
      if (comparable) { total += weight; if (before === after) same += weight; }
      return { key, label, before, after, state: comparable ? (before === after ? 'same' : 'changed') : 'unknown', weight };
    });
    const maxWeight = fields.reduce((sum, field) => sum + field[2], 0);
    const similarity = total ? Math.round(same / total * 100) : null;
    // This weighted score is presented as a heuristic likelihood estimate, not
    // a statistically calibrated probability. Calibration requires labeled
    // real-world examples; missing values are excluded from the match ratio.
    const probability = total ? Math.round(same / total * 100) : null;
    const coverage = maxWeight ? Math.round(total / maxWeight * 100) : 0;
    const changed = rows.filter(row => row.state === 'changed' && row.weight > 0).length;
    const groups = categories.map(category => {
      const selected = rows.filter(row => category.keys.includes(row.key));
      const matches = selected.filter(row => row.state === 'same').map(row => row.label);
      const changes = selected.filter(row => row.state === 'changed').map(row => row.label);
      const missing = selected.filter(row => row.state === 'unknown').map(row => row.label);
      const state = matches.length ? 'similar' : changes.length ? 'changed' : 'unknown';
      const clauses = [];
      if (matches.length) clauses.push('相同：' + matches.join('、'));
      if (changes.length) clauses.push('变化：' + changes.join('、'));
      if (missing.length) clauses.push('不可比较：' + missing.join('、'));
      const ip = category.id === 'network_ip' ? selected[0] : null;
      const status = ip
        ? ip.state === 'same' ? '公网 IP 完全相同' : ip.state === 'changed' ? '公网 IP 已变化' : ip.after == null ? '当前公网 IP 未获取' : '基线公网 IP 缺失'
        : state === 'similar' ? (changes.length ? '部分特征仍相同' : '存在相似线索') : state === 'changed' ? '已比较项均变化' : '证据不足';
      const reason = ip
        ? `原始 IP：${ip.before ?? '未获取'} → 当前 IP：${ip.after ?? '未获取'}。${ip.state === 'same' ? '本站看到的出口地址完全相同。' : ip.state === 'changed' ? '本站看到的出口地址不同。' : '两次地址不全，无法判断。'}`
        : clauses.join('；') + (clauses.length ? '。' : '暂时没有可比较的线索。');
      return { id: category.id, label: category.label, state, status, reason, matches, changes, missing, note: category.note };
    });
    const matched = new Set(rows.filter(row => row.state === 'same').map(row => row.key));
    const satisfiedCombinations = combinations.filter(rule => rule.keys.every(key => matched.has(key)));
    const matchedCategories = categories.filter(category => category.keys.some(key => matched.has(key))).map(category => category.label);
    const combined = satisfiedCombinations[0] || null;
    const combinationStatus = combined
      ? { state: 'strong', label: '达到较强关联条件', reason: combined.label + '同时相同。', matched: combined.keys, note: combined.note }
      : matchedCategories.length >= 2
        ? { state: 'partial', label: '有多类线索相同', reason: matchedCategories.join('、') + '有相同项，但尚未满足预设强组合。', matched: [], note: '多个弱线索可以叠加，但不能单独确认同一访问者。' }
        : { state: 'none', label: '尚未达到组合条件', reason: '当前只有单类线索或可比较信息不足。', matched: [], note: '缺失项不判为变化，也不作为通过依据。' };
    const sufficientCoverage = coverage >= 25;
    const level = probability === null || !sufficientCoverage ? 'insufficient'
      : probability >= 85 ? 'very-high'
        : probability >= 65 ? 'high'
          : probability >= 35 ? 'medium' : 'low';
    const suspicion = { insufficient: '证据不足', low: '较低', medium: '中', high: '较高', 'very-high': '非常高' }[level];
    const title = level === 'insufficient' ? '还不能判断，信息还不够'
      : combined ? '有多项特征和原来对上了'
        : level === 'very-high' ? '这回和原来的环境很像'
          : changed ? '有些地方变了，还得再看' : '暂时没找到明显关联';
    return { rows, groups, similarity, probability, coverage, suspicion, level, title, changed, combinations, satisfiedCombinations, matchedCategories, combinationStatus };
  }
  return { fields, categories, combinations, compare };
});
