import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer, get as httpGet } from 'node:http'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromiumProbeValue, findExecutable, inspectChromium, inspectFirefox, inspectSafari, inspectWebkit, listenWithFallback, serve, STATUS_PROBE } from '../scripts/browser-check.mjs'
import { encodePng } from '../src/node/png.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

async function listen(server) {
  await listenWithFallback(server)
  return server.address().port
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve))
}

async function runFakeSafari(mode) {
  const requests = []
  const web = await serve(root, { safari: true, requests })
  const targetURL = `http://127.0.0.1:${web.address().port}/examples/browser/index.html`
  let deleted = false
  let probes = 0
  const driver = createServer(async (req, res) => {
    const reply = (value, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ value }))
    }
    const fetchText = (target) => new Promise((resolveText, rejectText) => {
      httpGet(target, { agent: false }, (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => resolveText(Buffer.concat(chunks).toString('utf8')))
      }).on('error', rejectText)
    })
    const path = req.url
    if (path === '/status') return reply({ ready: true })
    if (path === '/session' && req.method === 'POST') {
      return reply({ sessionId: 'fake-session', capabilities: { browserName: 'safari', browserVersion: '26.5', platformName: 'mac' } })
    }
    if (path === '/session/fake-session/url' && req.method === 'POST') {
      let input = ''
      for await (const chunk of req) input += chunk
      const url = JSON.parse(input).url
      const html = await fetchText(url)
      const recorder = html.indexOf('__browserCheckErrors')
      const module = html.indexOf('<script type="module"')
      if (recorder < 0 || recorder > module) {
        return reply({ error: 'javascript error', message: 'error recorder was not installed before modules' }, 500)
      }
      await fetchText(new URL('/examples/browser/demo.js', url))
      if (mode === 'missing-module') await fetchText(new URL('/examples/browser/missing-module.mjs', url))
      return reply(null)
    }
    if (path === '/session/fake-session/execute/sync' && req.method === 'POST') {
      let input = ''
      for await (const chunk of req) input += chunk
      const script = JSON.parse(input).script
      if (!script.includes('__browserCheckErrors') || !script.includes('canvas')) {
        return reply({ error: 'javascript error', message: 'status probe omitted diagnostics or canvas' }, 500)
      }
      if (mode === 'execute-error') return reply({ error: 'javascript error', message: 'probe failed' }, 500)
      probes += 1
      // Every screenshot mode keeps reporting the Safari 27 InvalidStateError
      // readback on every probe, with the canvas viewport rect for the
      // screenshot fallback.
      const canvas = mode.startsWith('screenshot-')
        ? { error: 'InvalidStateError: The object is in an invalid state.' }
        : { width: 10, height: 10, nonZeroPixels: 100 }
      // 'screenshot-offscreen' places the canvas rect past the screenshot.
      const canvasRect = mode === 'screenshot-offscreen'
        ? { x: 50, y: 50, width: 2, height: 2 }
        : { x: 0, y: 0, width: 2, height: 2 }
      return reply(JSON.stringify({ rendering: false, status: '20 passes', appContainer: true,
        canvas,
        canvasRect,
        dpr: 1,
        pageErrors: mode === 'page-error' ? ['early module exception'] : [] }))
    }
    if (path === '/session/fake-session/screenshot' && req.method === 'GET') {
      // 'screenshot-blank' serves an opaque black screenshot (alpha 255,
      // color 0) so the color-only count must report a blank canvas. Real
      // safaridriver returns the base64 image as the response value itself.
      if (mode === 'screenshot-undefined') return reply(undefined)
      if (mode === 'screenshot-not-png') return reply('not a png')
      const color = mode === 'screenshot-blank' ? 0 : 255
      const image = { width: 2, height: 2, data: new Uint8Array([
        color, 0, 0, 255, color, 0, 0, 255, color, 0, 0, 255, color, 0, 0, 255,
      ]) }
      return reply(encodePng(image).toString('base64'))
    }
    if (path === '/session/fake-session' && req.method === 'DELETE') {
      if (mode === 'delete-error') return reply({ error: 'unknown error', message: 'delete failed' }, 500)
      deleted = true
      return reply(null)
    }
    reply({ error: 'unknown command', message: path }, 404)
  })
  const port = await listen(driver)
  try {
    try {
      const result = await inspectSafari({ port, targetURL, requests, executable: 'safaridriver', timeout: 3000 })
      return { result, deleted, probes }
    } catch (error) {
      return { error, deleted, probes }
    }
  } finally {
    await close(driver)
    await close(web)
  }
}

test('Safari WebDriver checks rendered canvas and closes its own session', async () => {
  const { result, deleted } = await runFakeSafari('pass')
  assert.equal(result.pass, true)
  assert.equal(result.browser.product, 'Safari 26.5')
  assert.equal(result.httpStatus, 200)
  assert.deepEqual(result.moduleFailures, [])
  assert.deepEqual(result.pageErrors, [])
  assert.equal(deleted, true)
})

test('Safari WebDriver rejects an early page error even when canvas rendered', async () => {
  const { result, deleted } = await runFakeSafari('page-error')
  assert.equal(result.pass, false)
  assert.deepEqual(result.pageErrors, ['early module exception'])
  assert.equal(deleted, true)
})

test('Safari WebDriver rejects a failed same-origin module request', async () => {
  const { result, deleted } = await runFakeSafari('missing-module')
  assert.equal(result.pass, false)
  assert.match(result.moduleFailures.join(' '), /404.*missing-module\.mjs/)
  assert.equal(deleted, true)
})

test('Safari WebDriver reads the canvas from a page screenshot when the JS readback is refused', async () => {
  const { result } = await runFakeSafari('screenshot-canvas')
  assert.equal(result.pass, true)
  assert.deepEqual(result.canvas, { width: 2, height: 2, nonZeroPixels: 4, readback: 'page-screenshot' })
})

test('Safari WebDriver rejects an opaque blank screenshot region by color, not alpha', async () => {
  const { result } = await runFakeSafari('screenshot-blank')
  assert.equal(result.pass, false)
  assert.deepEqual(result.canvas, { width: 2, height: 2, nonZeroPixels: 0, readback: 'page-screenshot' })
})

test('Windows discovery accepts Chrome under Program Files without PATH', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cpu-windows-chrome-'))
  try {
    const chrome = join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')
    mkdirSync(dirname(chrome), { recursive: true })
    writeFileSync(chrome, 'binary')
    assert.equal(findExecutable(null, 'chromium', { platform: 'win32', env: { ProgramFiles: dir, PATH: '' } }), chrome)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Safari WebDriver closes its session after a probe command error', async () => {
  const { error, deleted } = await runFakeSafari('execute-error')
  assert.match(String(error), /probe failed/)
  assert.equal(deleted, true)
})

test('Safari WebDriver reports failure to close its session', async () => {
  const { error, deleted } = await runFakeSafari('delete-error')
  assert.match(String(error), /delete failed/)
  assert.equal(deleted, false)
})

test('missing Safari driver fails promptly without opening a test server', () => {
  const missing = join(tmpdir(), 'cpu-no-such-safaridriver')
  const result = spawnSync(process.execPath, ['scripts/browser-check.mjs', '--browser', 'safari', '--executable', missing],
    { cwd: root, encoding: 'utf8', timeout: 5000 })
  assert.equal(result.status, 1)
  assert.match(result.stdout, /BROWSER-CHECK .*no safari executable found/)
})

// A stand-in for a Playwright browser type: it loads the served page through
// the real test server (so the recorder injection and request log are the real
// ones), answers the status probe, and records whether the browser closed.
function fakeWebkit(mode, { version = '15.4', userAgent = 'Mozilla/5.0 AppleWebKit/605.1.15 Version/15.4 Safari/605.1.15' } = {}) {
  const state = { closed: false, launched: null }
  const engine = {
    async launch(options) {
      state.launched = options
      const handlers = {}
      const page = {
        on(event, handler) { handlers[event] = handler },
        async goto(url) {
          const html = await new Promise((resolveText, rejectText) => {
            httpGet(url, { agent: false }, (response) => {
              const chunks = []
              response.on('data', (chunk) => chunks.push(chunk))
              response.on('end', () => resolveText(Buffer.concat(chunks).toString('utf8')))
            }).on('error', rejectText)
          })
          if (html.indexOf('__browserCheckErrors') < 0 || html.indexOf('__browserCheckErrors') > html.indexOf('<script type="module"')) {
            throw new Error('error recorder was not installed before modules')
          }
          if (mode === 'page-error') handlers.pageerror?.(new Error('uncaught module exception'))
          if (mode === 'request-failed') handlers.requestfailed?.({ url: () => new URL('/examples/browser/demo.js', url).href, failure: () => ({ errorText: 'net::ERR_ABORTED' }) })
          if (mode === 'goto-error') throw new Error('navigation timed out')
        },
        async evaluate(expression) {
          if (expression === 'navigator.userAgent') return userAgent
          if (!expression.includes('__browserCheckErrors') || !expression.includes('canvas')) throw new Error('status probe omitted diagnostics or canvas')
          return JSON.stringify({ rendering: false, status: '20 passes', appContainer: true,
            canvas: { width: 10, height: 10, nonZeroPixels: mode === 'blank' ? 0 : 100 }, pageErrors: [] })
        },
      }
      return { version: () => version, newPage: async () => page, close: async () => { state.closed = true } }
    },
  }
  return { engine, state }
}

async function runFakeWebkit(mode) {
  const requests = []
  const web = await serve(root, { safari: true, requests })
  const baseURL = `http://127.0.0.1:${web.address().port}`
  const { engine, state } = fakeWebkit(mode)
  try {
    try {
      const result = await inspectWebkit({ engine, targetURL: `${baseURL}/examples/browser/index.html`, baseURL, requests, timeout: 3000 })
      return { result, state }
    } catch (error) {
      return { error, state }
    }
  } finally {
    await close(web)
  }
}

test('Playwright WebKit checks the rendered canvas and reports the engine version', async () => {
  const { result, state } = await runFakeWebkit('pass')
  assert.equal(result.pass, true)
  assert.equal(result.browser.product, 'WebKit 15.4')
  assert.match(result.browser.userAgent, /Version\/15\.4/)
  assert.equal(result.httpStatus, 200)
  assert.deepEqual(state.launched, { headless: true })
  assert.equal(state.closed, true)
})

test('Playwright WebKit rejects an engine page error even when canvas rendered', async () => {
  const { result, state } = await runFakeWebkit('page-error')
  assert.equal(result.pass, false)
  assert.deepEqual(result.pageErrors, ['uncaught module exception'])
  assert.equal(state.closed, true)
})

test('Playwright WebKit rejects a failed same-origin request', async () => {
  const { result } = await runFakeWebkit('request-failed')
  assert.equal(result.pass, false)
  assert.match(result.moduleFailures.join(' '), /failed .*demo\.js :: net::ERR_ABORTED/)
})

test('Playwright WebKit rejects a blank canvas', async () => {
  const { result } = await runFakeWebkit('blank')
  assert.equal(result.pass, false)
})

test('Playwright WebKit closes the browser after a navigation error', async () => {
  const { error, state } = await runFakeWebkit('goto-error')
  assert.match(String(error), /navigation timed out/)
  assert.equal(state.closed, true)
})

test('webkit without a Playwright package fails at argument parsing', () => {
  const result = spawnSync(process.execPath, ['scripts/browser-check.mjs', '--browser', 'webkit'],
    { cwd: root, encoding: 'utf8', timeout: 5000 })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /--browser webkit needs --playwright/)
})

// A stand-in for an attached Chromium DevTools session. Its first status probe
// answers as Chromium does when the probe runs before the document has a body:
// a TypeError with no string value. Later probes return the rendered status.
const BODY_NOT_READY = {
  result: { type: 'object', subtype: 'error', className: 'TypeError',
    description: "TypeError: Cannot read properties of null (reading 'classList')" },
  exceptionDetails: { exceptionId: 1, text: 'Uncaught', lineNumber: 21, columnNumber: 29 },
}

function fakeChromium(mode) {
  const state = { evaluations: 0 }
  const baseURL = 'http://127.0.0.1:43117'
  const targetURL = `${baseURL}/examples/browser/index.html`
  const cdp = {
    handlers: [],
    emit(method, params) {
      for (const handler of this.handlers) handler({ method, params, sessionId: 'session-1' })
    },
    async send(method, params) {
      if (method === 'Target.createTarget') return { targetId: 'target-1' }
      if (method === 'Target.attachToTarget') return { sessionId: 'session-1' }
      if (['Page.enable', 'Network.enable', 'Runtime.enable'].includes(method)) return {}
      if (method === 'Page.navigate') {
        assert.equal(params.url, targetURL)
        this.emit('Network.responseReceived', { type: 'Document', response: { status: 200, url: targetURL } })
        this.emit('Network.requestWillBeSent', { requestId: 'module-1', request: { url: `${baseURL}/examples/browser/demo.js` } })
        if (mode === 'missing-module') {
          this.emit('Network.responseReceived', { type: 'Script', response: { status: 404, url: `${baseURL}/examples/browser/missing-module.mjs` } })
        }
        if (mode === 'page-error') this.emit('Runtime.exceptionThrown', { exceptionDetails: { text: 'Uncaught early module exception' } })
        return { frameId: 'frame-1' }
      }
      if (method === 'Runtime.evaluate') {
        state.evaluations += 1
        if (state.evaluations === 1 || mode === 'never-ready') return BODY_NOT_READY
        return { result: { type: 'string', value: JSON.stringify({ rendering: false, status: '20 passes', appContainer: true,
          canvas: { width: 256, height: 256, nonZeroPixels: mode === 'blank' ? 0 : 65536 }, pageErrors: [] }) } }
      }
      if (method === 'Browser.getVersion') return { product: 'HeadlessChrome/156.0.8078.4', userAgent: 'Mozilla/5.0 HeadlessChrome/156.0.8078.4' }
      throw new Error(`unexpected DevTools command ${method}`)
    },
  }
  return { cdp, state, baseURL, targetURL }
}

async function runFakeChromium(mode, timeout = 3000) {
  const { cdp, state, baseURL, targetURL } = fakeChromium(mode)
  const result = await inspectChromium({ cdp, baseURL, targetURL, executable: 'chrome-headless-shell', timeout, interval: 5 })
  return { result, state }
}

test('Chromium probe that runs before the page body exists retries instead of ending the check', async () => {
  const { result, state } = await runFakeChromium('pass')
  assert.equal(state.evaluations, 2)
  assert.equal(result.pass, true)
  assert.equal(result.httpStatus, 200)
  assert.deepEqual(result.canvas, { width: 256, height: 256, nonZeroPixels: 65536 })
  assert.deepEqual(result.moduleFailures, [])
  assert.deepEqual(result.pageErrors, [])
})

test('Chromium check still rejects an early page error after a not-ready probe', async () => {
  const { result } = await runFakeChromium('page-error')
  assert.equal(result.pass, false)
  assert.deepEqual(result.pageErrors, ['Uncaught early module exception'])
})

test('Chromium check still rejects a failed same-origin module after a not-ready probe', async () => {
  const { result } = await runFakeChromium('missing-module')
  assert.equal(result.pass, false)
  assert.match(result.moduleFailures.join(' '), /404 .*missing-module\.mjs/)
})

test('Chromium check still rejects a blank canvas after a not-ready probe', async () => {
  const { result } = await runFakeChromium('blank')
  assert.equal(result.pass, false)
  assert.equal(result.render.completed, true)
})

test('Chromium check fails at the deadline when the page never becomes ready', async () => {
  const { result, state } = await runFakeChromium('never-ready', 100)
  assert.equal(result.pass, false)
  assert.equal(result.render.completed, false)
  assert.ok(state.evaluations > 1)
})

const FIREFOX_92 = { version: '92.0', userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:92.0) Gecko/20100101 Firefox/92.0' }

async function runFakeFirefox(mode) {
  const requests = []
  const web = await serve(root, { safari: true, requests })
  const baseURL = `http://127.0.0.1:${web.address().port}`
  const { engine, state } = fakeWebkit(mode, FIREFOX_92)
  try {
    const result = await inspectFirefox({ engine, targetURL: `${baseURL}/examples/browser/index.html`, baseURL, requests, timeout: 3000 })
    return { result, state }
  } finally {
    await close(web)
  }
}

test('Playwright Firefox checks the rendered canvas and reports the Firefox version', async () => {
  const { result, state } = await runFakeFirefox('pass')
  assert.equal(result.pass, true)
  assert.equal(result.browser.product, 'Firefox 92.0')
  assert.match(result.browser.userAgent, /Firefox\/92\.0/)
  assert.equal(result.httpStatus, 200)
  assert.deepEqual(state.launched, { headless: true })
  assert.equal(state.closed, true)
})

test('Playwright Firefox rejects an engine page error and a blank canvas', async () => {
  assert.equal((await runFakeFirefox('page-error')).result.pass, false)
  assert.equal((await runFakeFirefox('blank')).result.pass, false)
})

test('firefox without a Playwright package fails at argument parsing', () => {
  const result = spawnSync(process.execPath, ['scripts/browser-check.mjs', '--browser', 'firefox'],
    { cwd: root, encoding: 'utf8', timeout: 5000 })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /--browser firefox needs --playwright/)
})

// The in-page status probe reads the demo canvas through a 2d context, with a
// copy-canvas fallback for engines that refuse the direct read (Safari 27
// reports InvalidStateError). These tests evaluate the probe against stub DOMs.
function stubDocument(canvas) {
  const copies = []
  return {
    copies,
    document: {
      getElementById: (id) => (id === 'canvas' ? canvas : id === 'status' ? { textContent: '1 passes' } : { offsetParent: {} }),
      createElement: () => {
        const copy = { width: 0, height: 0, bitmap: null }
        copy.getContext = () => ({
          drawImage(source) {
            copy.bitmap = source.bitmap
            copy.width = source.width
            copy.height = source.height
          },
          getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(copy.bitmap) }),
        })
        copies.push(copy)
        return copy
      },
      body: { classList: { contains: () => false } },
    },
    window: { __browserCheckErrors: [] },
  }
}

function runProbe(canvas) {
  const { document, window } = stubDocument(canvas)
  return JSON.parse(new Function('document', 'window', `return ${STATUS_PROBE}`)(document, window))
}

test('status probe reads a rendered 2d canvas directly', () => {
  const canvas = {
    width: 2, height: 2,
    bitmap: [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0],
    getContext: () => ({ getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(canvas.bitmap) }) }),
  }
  const probe = runProbe(canvas)
  assert.deepEqual(probe.canvas, { width: 2, height: 2, nonZeroPixels: 3 })
})

test('status probe falls back to a canvas copy when the direct read is refused', () => {
  const invalidState = new DOMException('The object is in an invalid state.', 'InvalidStateError')
  const canvas = {
    width: 2, height: 2,
    bitmap: [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0],
    getContext: () => { throw invalidState },
  }
  const { document, window, copies } = stubDocument(canvas)
  const probe = JSON.parse(new Function('document', 'window', `return ${STATUS_PROBE}`)(document, window))
  assert.equal(copies.length, 1)
  assert.deepEqual(probe.canvas, { width: 2, height: 2, nonZeroPixels: 3 })
})

test('status probe reports the error when every readback path is refused', () => {
  const invalidState = new DOMException('The object is in an invalid state.', 'InvalidStateError')
  const canvas = {
    width: 2, height: 2,
    getContext: (type) => { throw invalidState },
  }
  const { document, window } = stubDocument(canvas)
  // The copy canvas refuses its 2d context too, so the fallback rethrows.
  document.createElement = () => ({ width: 0, height: 0, getContext: () => null })
  const probe = JSON.parse(new Function('document', 'window', `return ${STATUS_PROBE}`)(document, window))
  assert.match(probe.canvas.error, /InvalidStateError/)
})

test('status probe reports no canvas for an empty or contextless canvas element', () => {
  // Zero-sized canvas: the probe skips the readback entirely.
  assert.deepEqual(runProbe({ width: 0, height: 0 }).canvas, null)
  // A canvas whose 2d context is unavailable is not an error, just unreadable.
  assert.deepEqual(runProbe({ width: 2, height: 2, getContext: () => null }).canvas, null)
})

test('status probe counts every painted pixel of a half-filled frame', () => {
  // Two of four pixels painted: a 50% fill is not more than half, so the
  // strict-majority check used by every inspector treats it as blank.
  const canvas = {
    width: 2, height: 2,
    bitmap: [1, 0, 0, 255, 1, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0],
    getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray(canvas.bitmap) }) }),
  }
  assert.equal(runProbe(canvas).canvas.nonZeroPixels, 2)
})

test('Safari WebDriver rejects a screenshot canvas region that falls outside the image', async () => {
  const { result, deleted } = await runFakeSafari('screenshot-offscreen')
  assert.equal(result.pass, false)
  assert.equal(result.canvas.error, 'canvas region is empty in the page screenshot')
  assert.equal(deleted, true)
})

test('Safari WebDriver rejects a screenshot readback with no image data', async () => {
  const { result, deleted } = await runFakeSafari('screenshot-undefined')
  assert.equal(result.pass, false)
  assert.match(result.canvas.error, /WebDriver returned no screenshot data/)
  assert.equal(deleted, true)
})

test('Safari WebDriver rejects a screenshot readback that is not a PNG', async () => {
  const { result, deleted } = await runFakeSafari('screenshot-not-png')
  assert.equal(result.pass, false)
  assert.match(result.canvas.error, /page screenshot readback failed: .*not a PNG/)
  assert.equal(deleted, true)
})

test('Chromium probe ignores a non-string or exception result and keeps polling', () => {
  assert.equal(chromiumProbeValue({ result: { type: 'string', value: '{"ok":true}' } }).ok, true)
  assert.equal(chromiumProbeValue({ result: { type: 'string', value: 'null' } }), null)
  assert.equal(chromiumProbeValue({ result: { type: 'number', value: 5 } }), null)
  assert.equal(chromiumProbeValue({ result: {}, exceptionDetails: { text: 'x' } }), null)
  assert.equal(chromiumProbeValue(undefined), null)
})

test('Chromium probe surfaces malformed probe JSON instead of treating it as not-ready', () => {
  // A truncated payload is a real defect, not a pre-body TypeError, so it must
  // throw rather than silently retry until the deadline.
  assert.throws(() => chromiumProbeValue({ result: { type: 'string', value: '{"a":' } }), SyntaxError)
})

test('Chromium check fails at navigation when the target reports an error', async () => {
  const { cdp } = fakeChromium('pass')
  cdp.send = async (method) => {
    if (method === 'Target.createTarget') return { targetId: 'target-1' }
    if (method === 'Target.attachToTarget') return { sessionId: 'session-1' }
    if (method === 'Page.navigate') return { errorText: 'net::ERR_NAME_NOT_RESOLVED' }
    return {}
  }
  await assert.rejects(
    inspectChromium({ cdp, baseURL: 'http://127.0.0.1:43117', targetURL: 'http://127.0.0.1:43117/examples/browser/index.html', timeout: 50 }),
    /navigation failed: net::ERR_NAME_NOT_RESOLVED/)
})

test('serve treats a root with a trailing separator the same as a bare root', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cpu-serve-root-'))
  const page = join(dir, 'examples', 'browser', 'index.html')
  mkdirSync(dirname(page), { recursive: true })
  writeFileSync(page, '<html><script type="module" src="demo.js"></script></html>')
  try {
    for (const served of [dir, `${dir}${sep}`, `${dir}${sep}.`]) {
      const requests = []
      const web = await serve(served, { safari: true, requests })
      try {
        const html = await new Promise((resolveText, rejectText) => {
          httpGet(`http://127.0.0.1:${web.address().port}/examples/browser/index.html`, { agent: false }, (response) => {
            const chunks = []
            response.on('data', (chunk) => chunks.push(chunk))
            response.on('end', () => resolveText(Buffer.concat(chunks).toString('utf8')))
          }).on('error', rejectText)
        })
        assert.match(html, /__browserCheckErrors/)
        assert.equal(requests.at(-1).status, 200)
        // A traversal attempt still resolves outside the root and is refused.
        const outside = await new Promise((resolveStatus) => {
          httpGet(`http://127.0.0.1:${web.address().port}/..%2fescape.txt`, { agent: false }, (response) => {
            response.resume()
            response.on('end', () => resolveStatus(response.statusCode))
          })
        })
        assert.equal(outside, 403)
      } finally {
        await close(web)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('findExecutable ignores PATH entries that hold a directory, not a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cpu-path-scan-'))
  try {
    const empty = join(dir, 'empty')
    const real = join(dir, 'real')
    mkdirSync(empty, { recursive: true })
    mkdirSync(real, { recursive: true })
    mkdirSync(join(empty, 'chromium'), { recursive: true })
    writeFileSync(join(real, 'chromium'), 'binary')
    assert.equal(findExecutable(null, 'chromium', { platform: 'linux', env: { PATH: `${empty}::${real}` } }),
      join(real, 'chromium'))
    assert.equal(findExecutable(null, 'chromium', { platform: 'linux', env: { PATH: '' } }), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
