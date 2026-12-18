// CONSENT: this probe sends real turns to the user's Hermes backend (model calls, cost, and capture by any memory provider
// such as Honcho). Run it only with the user's consent and only against the development copy (scripts/dev-restart.ps1),
// never the packaged app. Delete the sessions it prints afterwards: hermes sessions delete --yes <id>
//
// A conversation beside the right column, against the live gateway (development copy on 9333). Makes two short
// conversations, opens the first beside the second and checks: both work at once and nothing crosses, a message queued
// in the pane waits in the pane only, hw:compose goes to the field that last had focus, Esc in the pane stops only the
// pane, Swap carries a running reply into the right column, and a pane closed while it works hands its session to the list.
// The log and one capture go to PROBE_OUT (default: the system temp folder). Usage: node split-probe.mjs
// Afterwards: hermes sessions delete --yes <each id it prints>
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, long, word } from './probe-lib.mjs'
const OUT = process.env.PROBE_OUT || tmpdir()
const p = await connect(join(OUT, 'split-probe.log'))
const { log, sleep, ev, state, say, until, newSession, rowMenu, click, key, shot, errors } = p
const both = async () => ({ main: await state('main'), pane: await state('pane') })
const row = sid => ev(`const r = document.querySelector('aside[aria-label=Sessions] [data-session="${sid}"]'); return r ? { live: r.dataset.live ?? null, text: r.innerText.replace(/\\s+/g, ' ').slice(0, 70) } : null`)
const made = []
try {
  // ---- two conversations
  await newSession(); await say('main', word('alpha'))
  await until('first conversation', 'main', s => !s.busy && /alpha Took/.test(s.tail))
  const S1 = (await state('main')).id; made.push(S1)
  await newSession(); await say('main', word('beta'))
  await until('second conversation', 'main', s => !s.busy && /beta Took/.test(s.tail))
  const S2 = (await state('main')).id; made.push(S2)

  // ---- the first opens beside; the right column stays on the second
  log('open beside', await rowMenu(S1, 'Open beside')); await sleep(3500)
  log('beside', await both())

  // ---- both work at once; a message queued in the pane waits in the pane only
  await say('pane', long(20)); await sleep(700); await say('main', long(20))
  await sleep(6000); log('both running', await both())
  log('capture', await shot(join(OUT, 'split-both-running.png')))
  await say('pane', word('fig'), 2); await sleep(1500)
  log('queued', { pane: (await state('pane')).queue, main: (await state('main')).queue })
  await until('pane done', 'pane', s => !s.busy && s.queue.length === 0 && /fig Took/.test(s.tail), 150000)
  await until('right column done', 'main', s => !s.busy && /slept Took/.test(s.tail), 150000)

  // ---- hw:compose goes to the field that last had focus
  await ev(`window.__p.field('pane').focus()`); await sleep(200)
  await ev(`window.dispatchEvent(new CustomEvent('hw:compose', { detail: 'TO PANE' }))`); await sleep(300)
  await ev(`window.__p.field('main').focus()`); await sleep(200)
  await ev(`window.dispatchEvent(new CustomEvent('hw:compose', { detail: 'TO MAIN' }))`); await sleep(300)
  log('compose targets', { pane: (await state('pane')).field, main: (await state('main')).field })
  await ev(`for (const s of ['pane', 'main']) { const f = window.__p.field(s); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(f, ''); f.dispatchEvent(new Event('input', { bubbles: true })) }`)

  // ---- Esc in the pane's empty field stops the pane's reply, not the right column's
  await say('pane', long(30)); await sleep(600); await say('main', long(15)); await sleep(6000)
  await ev(`window.__p.field('pane').focus()`); await sleep(200); await key('Escape', 'Escape', 27)
  await sleep(3000); log('after Esc in the pane', await both())
  await until('right column finished its own', 'main', s => !s.busy && /slept Took/.test(s.tail), 120000)
  await until('pane idle', 'pane', s => !s.busy, 60000)

  // ---- Swap while the pane's reply runs: it goes on in the right column
  await say('pane', long(25)); await sleep(6000)
  log('swap', await click('pane', 'Swap with the right column')); await sleep(3500)
  log('after swap', await both())
  await until('the swapped reply finishes in the right column', 'main', s => !s.busy && /slept Took/.test(s.tail), 120000)

  // ---- a pane closed while it works: two clicks with a pause, the session goes on and its list row shows it
  await say('pane', long(25)); await sleep(6000)
  const closing = (await state('pane')).id
  log('close, first click', await click('pane', 'Close this conversation tab')); await sleep(900)
  log('close, second click', await click('pane', 'Close this conversation tab')); await sleep(2500)
  log('closed', { pane: (await state('pane')).id, row: await row(closing) })
  const t0 = Date.now(); while (Date.now() - t0 < 90000 && (await row(closing))?.live) await sleep(1500)
  log('row when its reply ended', await row(closing))
} catch (error) { log('PROBE ERROR', String(error?.stack ?? error)) }
log('sessions to delete', made)
log('exceptions', errors)
process.exit(0)
