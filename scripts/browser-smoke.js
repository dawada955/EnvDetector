// Optional Chrome smoke test. The DNS service is mocked and browser STUN is disabled.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { server } = require('../server');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'env-browser-'));
  const chrome = spawn(process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  const originalFetch = global.fetch;
  let ws;
  try {
    global.fetch = async (input, options) => {
      const url = String(input);
      if (url === 'https://dnsleak.dev/api/new') return Response.json({ testId: 'smoketest123', client: { ip: '198.51.100.10' }, hostnames: ['smoketest123-a01.t.dnsleak.dev', 'smoketest123-q01.t.dnsleak.dev'] });
      if (url === 'https://dnsleak.dev/api/result/smoketest123') return Response.json({
        testId: 'smoketest123', client: { ip: '198.51.100.10' }, lookups: 2, groups: [{ label: 'Example DNS' }],
        resolvers: [{ ip: '203.0.113.53', org: 'Example DNS', country: 'CN', role: 'resolver', status: 'matched', transport: 'udp' }],
        verdict: { status: 'no_leak', detail: 'sample result' }
      });
      return originalFetch(input, options);
    };
    await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', error => error ? reject(error) : resolve()));
    const port = server.address().port;
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; !fs.existsSync(portFile) && i < 100; i++) await delay(100);
    const debugPort = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const targets = await (await originalFetch('http://127.0.0.1:' + debugPort + '/json')).json();
    ws = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let seq = 0; const pending = new Map();
    ws.onmessage = event => { const message = JSON.parse(event.data); if (pending.has(message.id)) { const item = pending.get(message.id); pending.delete(message.id); message.error ? item.reject(Error(message.error.message)) : item.resolve(message.result); } };
    const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async expression => { const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }); if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
    async function until(expression) { for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await delay(100); } throw Error('Browser timeout: ' + expression + ' · ' + await evaluate("JSON.stringify({href:location.href,setup:document.getElementById('setup-page')?.hidden,comparison:document.getElementById('comparison-page')?.hidden,result:document.getElementById('result')?.hidden,status:document.getElementById('status')?.textContent,resources:performance.getEntriesByType('resource').map(item=>item.name)})")); }

    await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
    await until("!!document.getElementById('check') && typeof createLink === 'function' && window.EnvCompare");
    assert.equal(await evaluate("document.querySelectorAll('.setup-page button').length"), 1);
    assert.equal(await evaluate("document.querySelectorAll('dialog').length"), 1);
    assert.equal(await evaluate("document.getElementById('comparison-page').hidden"), true);
    for (const [width, height] of [[1366, 768], [1280, 720], [390, 844], [375, 667]]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
      assert.equal(await evaluate("document.getElementById('check').getBoundingClientRect().bottom <= innerHeight"), true);
    }
    await evaluate("window.RTCPeerConnection = undefined; window.Image = class { set src(value) { queueMicrotask(() => this.onerror?.()); } };");
    await evaluate("document.getElementById('check').click()");
    await until("document.getElementById('toast').open");
    const link = await evaluate("document.getElementById('toast-link').value");
    assert.match(link, /#baseline=/);
    assert.equal(await evaluate("localStorage.length"), 0);
    await call('Page.addScriptToEvaluateOnNewDocument', { source: "window.RTCPeerConnection = undefined; window.Image = class { set src(value) { queueMicrotask(() => this.onerror?.()); } };" });
    await call('Page.navigate', { url: link });
    await until("!document.getElementById('result').hidden");
    assert.equal(await evaluate("document.querySelectorAll('#cards .card').length"), 6);
    assert.match(await evaluate("document.getElementById('cards').textContent"), /VPN \/ 代理线索/);
    assert.match(await evaluate("document.getElementById('score').textContent"), /^\d+%$/);
    assert.match(await evaluate("document.getElementById('grade').textContent"), /较低|中|较高|非常高/);
    assert.match(await evaluate("document.getElementById('combination').textContent"), /组合判断：/);
    assert.equal(await evaluate("vpnCard({ vpn: true, proxy: true, service: 'Example VPN', source: 'proxycheck.io' }, { addresses: [] }, { signals: { publicIp: '203.0.113.1' } }).querySelector('strong').textContent"), '命中 VPN 出口线索');
    const evidence = await evaluate("document.getElementById('evidence-list').textContent");
    assert.match(evidence, /WebRTC 检查执行失败/);
    assert.match(evidence, /DNS 解析路径/);
    assert.match(await evaluate("rtcSummary({ addresses: [], status: 'timeout' })"), /超时/);
    assert.match(await evaluate("rtcSummary({ addresses: [], status: 'complete' })"), /收集已完成/);
    assert.match(await evaluate("rtcSummary({ addresses: [], status: 'unsupported' })"), /未开放 WebRTC/);
    assert.match(await evaluate("document.getElementById('title').textContent"), /多项特征和原来对上了|这回和原来的环境很像|还不能判断/);
    assert.equal(await evaluate("document.getElementById('setup-page').hidden"), true);
    console.log('PASS linked identity comparison, VPN and network path report, no browser storage, responsive home layout');
  } finally {
    global.fetch = originalFetch;
    if (server.listening) await new Promise(resolve => server.close(resolve));
    ws?.close(); chrome.kill(); await delay(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
