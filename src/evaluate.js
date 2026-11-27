const fields = [ ['ua','浏览器 UA',8], ['platform','平台',4], ['language','语言',4], ['timezone','时区',6], ['screen','屏幕',5], ['ratio','像素比',3], ['cores','逻辑处理器',4], ['memory','设备内存',3], ['touch','触控点',2], ['canvas','Canvas 摘要',12], ['gpu','WebGL 渲染器',10], ['ip','网络连接地址',20] ];
fields.push(['publicIp', '公网 IP（本站入口）', 20]);
const categories = [
  { id: 'network', label: '网络出口', keys: ['publicIp', 'ip'], note: '相同出口可能由多人共享，只能作为弱关联线索。' },
  { id: 'device', label: '设备样子', keys: ['platform', 'screen', 'ratio', 'cores', 'memory', 'touch', 'gpu', 'canvas'], note: '硬件与渲染相似不等于同一设备，常见配置可能重复。' },
  { id: 'browser', label: '浏览器设置', keys: ['ua', 'language', 'timezone'], note: '浏览器配置可由多人共享，不作为唯一身份标识。' }
];
function classify(rows, evidence) {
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
    if (category.id === 'network') {
      const ip = selected.find(r => r.key === 'publicIp');
      const status = ip.state === 'same' ? '公网 IP 相同' : ip.state === 'changed' ? '公网 IP 已变化' : ip.after == null ? '当前公网 IP 未获取' : '基线公网 IP 缺失';
      const reason = '原始 IP：' + (ip.before ?? '未获取') + ' → 当前 IP：' + (ip.after ?? '未获取') + '。' + (ip.state === 'unknown' ? '两次地址不全，无法判断是否更换出口。' : ip.state === 'same' ? '本站服务器看到的公网出口与原始基线完全相同。' : '本站服务器看到的公网出口与原始基线不同。');
      return { id: category.id, label: category.label, state, status, reason, matches, changes, missing, note: 'IP 是否相同可以确定；相同 IP 不证明同一用户，也不代表所有流量均使用此出口。' };
    }
    return { id: category.id, label: category.label, state, status: state === 'similar' ? (changes.length ? '部分特征仍相同' : '存在相似线索') : state === 'changed' ? '已比较项均变化' : '证据不足', reason: clauses.join('；') + '。', matches, changes, missing, note: category.note };
  })];
}
function evaluate(baseline, current) {
  let same = 0, total = 0;
  const rows = fields.map(([key, label, weight]) => {
    const before = baseline.signals[key] ?? null, after = current.signals[key] ?? null;
    const comparable = typeof before === 'string' && typeof after === 'string';
    if (comparable) { total += weight; if (before === after) same += weight; }
    return { key, label, before, after, state: comparable ? (before === after ? 'same' : 'changed') : 'unknown' };
  });
  const local = Boolean(current.marker && current.marker === baseline.marker);
  const indexed = Boolean(current.idb && current.idb === baseline.idb);
  const direct = current.validSession || local || indexed;
  const similarity = total ? Math.round(same / total * 100) : null;
  const changed = rows.filter(r => r.state === 'changed').length;
  const evidence = { session: Boolean(current.validSession), local, indexed };
  const title = direct ? '还没换干净，原来的痕迹还在' : similarity === null ? '还不能判断，信息还不够' : changed ? '有些地方变了，还不能算换干净' : total ? '看起来还没怎么变，原来的样子还在' : '还不能判断，信息还不够';
  return { rows, groups: classify(rows, evidence), evidence, similarity, coverage: Math.round(total / fields.reduce((s, f) => s + f[2], 0) * 100), suspicion: direct ? '高' : similarity === null ? '证据不足' : similarity >= 80 ? '较高' : similarity >= 45 ? '中' : '较低', title, changed };
}
module.exports = { fields, evaluate, categories };
