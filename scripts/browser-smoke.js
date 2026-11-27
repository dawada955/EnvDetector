// Optional real Chrome smoke test, no package installation required.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const delay = ms => new Promise(r => setTimeout(r, ms));
async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'env-browser-'));
  const chrome = spawn(process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let ws;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; !fs.existsSync(portFile) && i < 100; i++) await delay(100);
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
    ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let seq = 0; const pending = new Map();
    ws.onmessage = event => { const m = JSON.parse(event.data); if (pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); } };
    const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async expression => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
    async function until(expression) { for (let i = 0; i < 120; i++) { if (await evaluate(expression)) return; await delay(150); } throw Error('Browser timeout: ' + expression); }
    const screenshot = async name => { const shot = await call('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true }); fs.writeFileSync(path.join(__dirname, '..', 'data', name), Buffer.from(shot.data, 'base64')); };
    await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await call('Page.navigate', { url: 'http://localhost:3000/' });
    await until("!!document.getElementById('check') && typeof runCheck === 'function'");
    assert.equal(await evaluate("document.querySelectorAll('#setup-page button.primary').length"), 1);
    assert.equal(await evaluate("document.getElementById('settings-open') === null"), true);
    assert.equal(await evaluate("document.getElementById('comparison-page').hidden"), true);
    for (const [width, height] of [[1366, 768], [1280, 720], [390, 844], [375, 667]]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 760 });
      assert.equal(await evaluate("document.getElementById('check').getBoundingClientRect().bottom <= innerHeight"), true);
    }
    await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await screenshot('ui-home.png');
    await evaluate("document.getElementById('check').click()");
    await until("document.getElementById('toast').open");
    assert.equal(await evaluate("document.getElementById('result').hidden"), true);
    assert.equal(await evaluate("location.search"), '');
    assert.equal(await evaluate("document.activeElement.id"), 'toast-copy');
    for (const [width, height] of [[1366, 768], [390, 844], [375, 667]]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 760 });
      const position = await evaluate("(() => { const r = document.getElementById('toast').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: innerWidth, height: innerHeight, top: r.top, bottom: r.bottom }; })()");
      assert.ok(Math.abs(position.x - position.width / 2) < 2);
      assert.ok(Math.abs(position.y - position.height / 2) < 2);
      assert.ok(position.top >= 0 && position.bottom <= position.height);
    }
    await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    const link = await evaluate('testLink()');
    await call('Browser.grantPermissions', { origin: 'http://localhost:3000', permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await call('Page.bringToFront');
    await evaluate("document.getElementById('toast-copy').onclick()");
    assert.match(await evaluate("document.getElementById('toast-copy').textContent"), /已复制/);
    assert.equal(await evaluate('navigator.clipboard.readText()'), link);
    await screenshot('ui-ready.png');
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await until("!document.getElementById('toast').open");
    assert.equal(await evaluate("document.activeElement.id"), 'check');
    console.log('PASS centered dialog on desktop/mobile; copy focus, clipboard, Escape and return focus');
    await call('Page.navigate', { url: link });
    await until("!!document.getElementById('result') && !document.getElementById('result').hidden");
    assert.equal(await evaluate("document.getElementById('setup-page').hidden"), true);
    assert.match(await evaluate("document.getElementById('title').textContent"), /还没换干净/);
    assert.equal(await evaluate("document.querySelectorAll('#cards .card').length"), 6);
    assert.match(await evaluate("document.getElementById('cards').textContent"), /网络归属/);
    assert.match(await evaluate("document.getElementById('cards').textContent"), /连接特征/);
    assert.match(await evaluate("document.getElementById('evidence-list').textContent"), /会话还在/);
    for (const [width, height] of [[1366, 768], [1280, 720], [390, 844], [375, 667]]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 760 });
      const bottom = await evaluate("document.getElementById('cards').getBoundingClientRect().bottom");
      assert.ok(bottom <= height, `result cards must fit ${width}x${height}, bottom=${bottom}`);
    }
    await screenshot('ui-mobile.png');
    await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate("document.querySelectorAll('details').length"), 0);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.table-wrap')).maxHeight"), 'none');
    await screenshot('ui-desktop.png');
    console.log('PASS report link auto-compares; compact cards fit desktop/mobile; evidence follows below');
    await call('Storage.clearDataForOrigin', { origin: 'http://localhost:3000', storageTypes: 'all' });
    await call('Page.navigate', { url: link });
    await until("!!document.getElementById('result') && !document.getElementById('result').hidden");
    assert.doesNotMatch(await evaluate("document.getElementById('title').textContent"), /关联证据/);
    console.log('PASS cleared browser state auto-evaluates without original session or markers');
    await call('Page.navigate', { url: link });
    await until("!!document.getElementById('result') && !document.getElementById('result').hidden");
    assert.match(await evaluate("document.getElementById('network').textContent"), /未获取到公网 IP/);
    console.log('PASS local development without a trusted visitor IP still completes comparison');
  } finally { ws?.close(); chrome.kill(); await delay(500); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
