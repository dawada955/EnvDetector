// Optional Chrome smoke test. The third-party DNS service and STUN server are mocked.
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
    async function until(expression) { for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await delay(100); } throw Error('Browser timeout: ' + expression); }

    await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await call('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
    await until("!!document.getElementById('check') && typeof runCheck === 'function'");
    assert.equal(await evaluate("document.querySelectorAll('.hero button').length"), 1);
    assert.equal(await evaluate("document.querySelectorAll('dialog').length"), 0);
    assert.equal(await evaluate("document.getElementById('report').hidden"), true);
    for (const [width, height] of [[1366, 768], [1280, 720], [390, 844], [375, 667]]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
      assert.equal(await evaluate("document.getElementById('check').getBoundingClientRect().bottom <= innerHeight"), true);
    }
    await evaluate("window.RTCPeerConnection = undefined; window.Image = class { set src(value) { queueMicrotask(() => this.onerror?.()); } };");
    await evaluate("document.getElementById('check').click()");
    await until("!document.getElementById('report').hidden");
    assert.equal(await evaluate("document.querySelectorAll('#result-cards .result-card').length"), 3);
    assert.match(await evaluate("document.getElementById('dns-list').textContent"), /Example DNS/);
    assert.match(await evaluate("document.getElementById('network-details').textContent"), /WebRTC 公网候选/);
    assert.match(await evaluate("document.getElementById('summary-title').textContent"), /没有发现明显/);
    assert.equal(await evaluate("document.querySelectorAll('details').length"), 0);
    console.log('PASS one-button combined report, DNS evidence rendering and responsive home layout');
  } finally {
    global.fetch = originalFetch;
    if (server.listening) await new Promise(resolve => server.close(resolve));
    ws?.close(); chrome.kill(); await delay(300);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
