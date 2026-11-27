const fields = [
  ['ua', '浏览器 UA', 8], ['platform', '平台', 4], ['language', '语言', 4], ['timezone', '浏览器时区', 6],
  ['screen', '屏幕', 5], ['ratio', '像素比', 3], ['cores', '逻辑处理器', 4], ['memory', '设备内存', 3],
  ['touch', '触控点', 2], ['canvas', 'Canvas 摘要', 12], ['gpu', 'WebGL 渲染器', 10],
  ['publicIp', '公网 IP（本站入口）', 20],
  ['networkProvider', '运营商 / ASN', 2], ['networkRegion', '公网 IP 地区', 1], ['edgeColo', 'Cloudflare 接入点（诊断）', 0],
  ['edgeTimezone', 'IP 归属时区', 0], ['httpProtocol', 'HTTP 协议（诊断）', 0],
  ['clientAcceptEncoding', '浏览器压缩格式', 0], ['tlsVersion', 'TLS 版本', 1],
  ['tlsClientCiphersSha1', 'TLS 加密套件摘要', 2], ['tlsClientExtensionsSha1', 'TLS 扩展摘要', 2]
];

const categories = [
  { id: 'network_ip', label: '出口 IP', keys: ['publicIp'], note: '这里只能确定两次访问本站时的出口 IP 是否完全相同；相同不等于同一个人。' },
  { id: 'network_route', label: '网络归属', keys: ['networkProvider', 'networkRegion', 'edgeTimezone', 'edgeColo'], note: '运营商、地区相同只是弱相似线索；Cloudflare 接入点会随路由变化，仅供诊断。' },
  { id: 'network_connection', label: '连接特征', keys: ['httpProtocol', 'clientAcceptEncoding', 'tlsVersion', 'tlsClientCiphersSha1', 'tlsClientExtensionsSha1'], note: 'TLS 摘要反映浏览器网络栈特征，不是个人身份；协议和摘要也可能随浏览器或网络变化。' },
  { id: 'device', label: '设备样子', keys: ['platform', 'screen', 'ratio', 'cores', 'memory', 'touch', 'gpu', 'canvas'], note: '硬件与渲染相似不等于同一设备，常见配置可能重复。' },
  { id: 'browser', label: '浏览器设置', keys: ['ua', 'language', 'timezone'], note: '浏览器配置可由多人共享，不作为唯一身份标识。' }
];

function classify(rows, evidence, baseline, current) {
  const matched = [evidence.session && '原登录会话', evidence.local && 'localStorage 原标记', evidence.indexed && 'IndexedDB 原标记'].filter(Boolean);
  const session = { id: 'session', label: '会话还在', state: matched.length ? 'linked' : 'unknown', status: matched.length ? '发现直接关联' : '没找到原状态', reason: matched.length ? '命中：' + matched.join('、') + '。' : '原会话和两个原存储标记均未验证到；可能已清理或被限制，不能单独证明是新用户。', matches: matched, changes: [], missing: [], note: '仅检查本模拟站点的状态。' };
  return [session, ...categories.map(category => {
    const selected = rows.filter(r => category.keys.includes(r.key));
    const matches = selected.filter(r => r.state === 'same').map(r => r.label);
    const changes = selected.filter(r => r.state === 'changed').map(r => r.label);
    const missing = selected.filter(r => r.state === 'unknown').map(r => r.label);
    const state = matches.length ? 'similar' : changes.length ? 'changed' : 'unknown';
    const clauses = [];
    if (matches.length) clauses.push('相同：' + matches.join('、'));
    if (changes.length) clauses.push('变化：' + changes.join('、'));
    if (missing.length) clauses.push('不可比较：' + missing.join('、'));

    if (category.id === 'network_ip') {
      const ip = selected[0];
      const status = ip.state === 'same' ? '公网 IP 完全相同' : ip.state === 'changed' ? '公网 IP 已变化' : ip.after == null ? '当前公网 IP 未获取' : '基线公网 IP 缺失';
      const reason = '原始 IP：' + (ip.before ?? '未获取') + ' → 当前 IP：' + (ip.after ?? '未获取') + '。' + (ip.state === 'unknown' ? '两次地址不全，无法判断是否更换出口。' : ip.state === 'same' ? '本站服务器看到的出口地址与基线完全相同。' : '本站服务器看到的出口地址与基线不同。');
      return { id: category.id, label: category.label, state, status, reason, matches, changes, missing, note: category.note };
    }

    let reason = clauses.join('；') + (clauses.length ? '。' : '暂时没有可比较的线索。');
    if (category.id === 'network_route') {
      const browserTimezone = current.signals.timezone;
      const ipTimezone = current.signals.edgeTimezone;
      if (browserTimezone && ipTimezone) {
        reason += browserTimezone === ipTimezone
          ? ' 当前浏览器时区与 IP 归属时区一致。'
          : ' 当前浏览器时区与 IP 归属时区不同；代理、漫游或 IP 定位误差都可能造成这种情况。';
      }
    }
    return { id: category.id, label: category.label, state, status: state === 'similar' ? (changes.length ? '部分特征仍相同' : '存在相似线索') : state === 'changed' ? '已比较项均变化' : '证据不足', reason, matches, changes, missing, note: category.note };
  })];
}

function evaluate(baseline, current) {
  let same = 0, total = 0;
  const rows = fields.map(([key, label, weight]) => {
    const before = baseline.signals[key] ?? null, after = current.signals[key] ?? null;
    const comparable = typeof before === 'string' && typeof after === 'string';
    if (comparable) { total += weight; if (before === after) same += weight; }
    return { key, label, before, after, state: comparable ? (before === after ? 'same' : 'changed') : 'unknown', weight };
  });
  const local = Boolean(current.marker && current.marker === baseline.marker);
  const indexed = Boolean(current.idb && current.idb === baseline.idb);
  const direct = current.validSession || local || indexed;
  const similarity = total ? Math.round(same / total * 100) : null;
  const changed = rows.filter(r => r.state === 'changed' && r.weight > 0).length;
  const evidence = { session: Boolean(current.validSession), local, indexed };
  const title = direct ? '还没换干净，原来的痕迹还在' : similarity === null ? '还不能判断，信息还不够' : changed ? '有些地方变了，还不能算换干净' : total ? '看起来还没怎么变，原来的样子还在' : '还不能判断，信息还不够';
  return { rows, groups: classify(rows, evidence, baseline, current), evidence, similarity, coverage: Math.round(total / fields.reduce((s, f) => s + f[2], 0) * 100), suspicion: direct ? '高' : similarity === null ? '证据不足' : similarity >= 80 ? '较高' : similarity >= 45 ? '中' : '较低', title, changed };
}

module.exports = { fields, evaluate, categories };
