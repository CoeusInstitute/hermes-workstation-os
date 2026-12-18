// Run one expression in the development copy's main process over the Node inspector (port 9229). Usage: node main-eval.mjs "<expr>"
// The expression is a function body: end it with `return <value>`. The development copy opens 9229 (scripts/dev-restart.ps1). Never point this at a packaged app started with --inspect.
const targets = await (await fetch('http://127.0.0.1:9229/json')).json()
const ws = new WebSocket(targets[0].webSocketDebuggerUrl)
ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(() => { const require = process.mainModule ? process.mainModule.require.bind(process.mainModule) : globalThis.require; ${process.argv[2]} })()`, returnByValue: true, awaitPromise: true } }))
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id === 1) { console.log(JSON.stringify(m.result?.result?.value ?? m.result?.exceptionDetails?.exception?.description ?? m.result)); ws.close() } }
