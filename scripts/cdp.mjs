// Dev helper: drive the running shell over the Chrome DevTools Protocol.
// Start the app with:  node_modules/electron/dist/electron.exe . --remote-debugging-port=9333
// Usage: node scripts/cdp.mjs eval "<js expression>"   |   node scripts/cdp.mjs shot <file.png>
const [mode, arg] = process.argv.slice(2)
const targets = await (await fetch('http://127.0.0.1:9333/json')).json()
// The app page, not the first page: a detached DevTools window is also a page target and sorts first.
const page = targets.find(t => t.type === 'page' && /out\/renderer\/index\.html$/.test(t.url)) ?? targets.find(t => t.type === 'page' && !t.url.startsWith('devtools:'))
if (!page) { console.error('CDP FAIL: no page target'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const send = (method, params = {}) => new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
ws.onmessage = e => { const m = JSON.parse(e.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result) } }
ws.onopen = async () => {
  try {
    if (mode === 'shot-when') {
      // Waits (up to 60 s) until a page expression is truthy, then captures at once: for states that last under a second.
      const [, , , predicate, file] = process.argv
      const { writeFileSync } = await import('node:fs')
      const until = Date.now() + 60_000
      let hit = false
      while (Date.now() < until && !hit) {
        hit = Boolean((await send('Runtime.evaluate', { expression: predicate, returnByValue: true })).result?.value)
        if (!hit) await new Promise(resolve => setTimeout(resolve, 120))
      }
      if (hit) { const { data } = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(file, Buffer.from(data, 'base64')) }
      console.log(hit ? `SHOT ${file}` : 'SHOT-WHEN TIMEOUT')
    } else if (mode === 'insert') {
      // Types into the composer without pressing Enter (for popovers that react to typing).
      await send('Runtime.evaluate', { expression: "document.querySelector('textarea[aria-label=Message]').focus()" })
      await send('Input.insertText', { text: arg })
      console.log('INSERTED')
    } else if (mode === 'type') {
      // Real input events into the composer, then Enter: exercises the same path as a person typing.
      await send('Runtime.evaluate', { expression: "document.querySelector('textarea[aria-label=Message]').focus()" })
      await send('Input.insertText', { text: arg })
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
      console.log('TYPED')
    } else if (mode === 'shot') {
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      const { writeFileSync } = await import('node:fs')
      writeFileSync(arg, Buffer.from(data, 'base64'))
      console.log(`SHOT ${arg}`)
    } else {
      const out = await send('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true })
      console.log(out.exceptionDetails ? `EVAL ERROR ${out.exceptionDetails.exception?.description ?? out.exceptionDetails.text}` : JSON.stringify(out.result.value))
    }
  } catch (error) { console.error('CDP FAIL:', error.message) }
  process.exit(0)
}
