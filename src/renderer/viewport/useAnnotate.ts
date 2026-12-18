import type { WebviewTag } from 'electron'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import {
  addAnnotatePin,
  type AnnotatePin,
  type AnnotatePinDraft,
  type AnnotateRect,
  buildAnnotatePrompt,
  clearAnnotatePins,
  compactIdentity,
  emptyAnnotateStack,
  packageAnnotateStack,
  type PackedAnnotation,
  padRect,
  removeAnnotatePin
} from '../../shared/annotate'
import { useChat } from '../chat/useChat'
import { POPOUT_SLOT } from './useTabs'
import {
  type AnnotatePageEvent,
  type AnnotatePinChrome,
  overlayBeginCaptureScript,
  overlayEndCaptureScript,
  overlayHideDraftScript,
  overlayHideHoverScript,
  overlayInstallScript,
  overlayShowDraftScript,
  overlayShowHoverScript,
  overlayShowPinsScript,
  overlayTeardownScript,
  overlayWaitScript
} from './picker'

let nextOverlaySession = 0
const CAPTURE_TIMEOUT_MS = 5_000

const toast = (detail: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail }))

function toPinChrome(pins: readonly AnnotatePin[]): AnnotatePinChrome[] {
  return pins.map(pin => ({
    kind: pin.kind,
    number: pin.number,
    rect: pin.rect,
    selector: pin.identity?.selector
  }))
}

async function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new Error('aborted')
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('capture timed out')), ms)
    const onAbort = () => { window.clearTimeout(timer); reject(new Error('aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => { window.clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(value) },
      error => { window.clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(error) }
    )
  })
}

async function captureCrop(wv: WebviewTag, rect: AnnotateRect, signal: AbortSignal): Promise<{ dataUrl: string; bytes: number }> {
  const contentsId = wv.getWebContentsId?.()
  if (typeof contentsId !== 'number') return { dataUrl: '', bytes: 0 }
  try {
    // Shoot anyway if the overlay cannot hide its other pins in time (a throttled page): a crop with a stray pin beats none.
    await withTimeout(wv.executeJavaScript(overlayBeginCaptureScript()), CAPTURE_TIMEOUT_MS, signal).catch(() => undefined)
    const viewport = (await withTimeout(
      wv.executeJavaScript('({ width: window.innerWidth, height: window.innerHeight })'),
      CAPTURE_TIMEOUT_MS,
      signal
    )) as { width: number; height: number }
    return await withTimeout(window.shell.captureWebviewCrop(contentsId, padRect(rect), viewport), CAPTURE_TIMEOUT_MS, signal)
  } catch {
    return { dataUrl: '', bytes: 0 }
  } finally {
    if (!signal.aborted) void wv.executeJavaScript(overlayEndCaptureScript()).catch(() => undefined)
  }
}

export interface WebviewAnnotateState {
  annotating: boolean
  flushing: boolean
  pins: AnnotatePin[]
  draft: AnnotatePinDraft | null
  draftNumber: number
  draftNote: string
  setDraftNote(value: string): void
  toggle(): void
  stop(): void
  resetPage(): void
  saveDraft(andFlush?: boolean): Promise<void>
  cancelDraft(): Promise<void>
  removePin(id: string): Promise<void>
  clearAll(): Promise<void>
  flushPins(overridePins?: readonly AnnotatePin[]): Promise<void>
}

/**
 * Puts comments into the message field of the conversation that is open: each screenshot is staged as an attachment, then
 * the text is added. Nothing is sent. The Workstation window also runs this for comments a browser window of its own hands
 * it (revision 52), so a comment reads the same wherever its page was.
 */
export async function stageAnnotations(pins: readonly AnnotatePin[], fallbackUrl: string): Promise<{ added: number; droppedImages: number }> {
  const packed = packageAnnotateStack(pins)
  const attachBlob = useChat.getState().attachBlob
  const verified: PackedAnnotation[] = []
  let droppedImages = 0

  for (const item of packed) {
    if (!item.imageDataUrl) {
      verified.push(item)
      continue
    }
    const base64 = item.imageDataUrl.split(',')[1] ?? ''
    if (!base64) {
      verified.push({ ...item, imageDataUrl: '', imageBytes: 0 })
      continue
    }
    const beforeCount = useChat.getState().attachments.length
    await attachBlob(`Comment_${item.number}.png`, base64, item.imageBytes)
    const attached = useChat.getState().attachments.length > beforeCount
    if (attached) {
      verified.push(item)
    } else {
      droppedImages += 1
      verified.push({ ...item, imageDataUrl: '', imageBytes: 0 })
    }
  }

  // Rebuild each pin prompt cleanly if an image failed to stage so we never claim an unattached image.
  const finalItems = droppedImages > 0
    ? packageAnnotateStack(pins.map((p, idx) => (verified[idx]?.imageDataUrl ? p : { ...p, imageDataUrl: '', imageBytes: 0 })))
    : verified

  // The page the comments were made on: an in-page route change since then must not relabel them. A file tab keeps its path.
  const madeOn = pins[0]?.pageUrl && !pins[0].pageUrl.startsWith('file:') ? pins[0].pageUrl : fallbackUrl
  const prompt = buildAnnotatePrompt(finalItems, madeOn)
  if (prompt) window.dispatchEvent(new CustomEvent('hw:compose', { detail: { text: prompt, append: true } }))
  return { added: pins.length, droppedImages }
}

/**
 * Unified Inspect & Annotate controller for any `<webview>` tab (BrowserTab web/mail, HTML FileTab).
 *
 * Keeps all hooks unconditional, tears down cleanly on navigation / tab hide / conversation switch / unmount,
 * and hands cropped PNGs + Hermes-cohesive structured prompts straight into the active Composer without auto-sending.
 */
export function useWebviewAnnotate(
  webviewRef: RefObject<WebviewTag | null>,
  opts: { ready: boolean; active: boolean; url: string; title: string }
): WebviewAnnotateState {
  const sessionId = useChat(s => s.sessionId)
  const [annotating, setAnnotating] = useState(false)
  const [flushing, setFlushing] = useState(false)
  const [stack, setStack] = useState(emptyAnnotateStack)
  const [draft, setDraft] = useState<AnnotatePinDraft | null>(null)
  const [draftNote, setDraftNote] = useState('')

  const stackRef = useRef(stack)
  stackRef.current = stack
  const draftRef = useRef(draft)
  draftRef.current = draft
  const noteRef = useRef(draftNote)
  noteRef.current = draftNote
  const optsRef = useRef(opts)
  optsRef.current = opts
  const loopRef = useRef<{ abort: AbortController; session: number } | null>(null)
  const convRef = useRef(sessionId)

  const teardownGuest = useCallback((session: number) => {
    const wv = webviewRef.current
    if (!wv) return
    try { void wv.executeJavaScript(overlayTeardownScript(session)).catch(() => undefined) } catch { /* webview detached */ }
  }, [webviewRef])

  const stop = useCallback(() => {
    const running = loopRef.current
    loopRef.current = null
    if (running) {
      running.abort.abort()
      teardownGuest(running.session)
    }
    setAnnotating(false)
    setDraft(null)
    setDraftNote('')
  }, [teardownGuest])

  // The page changed (navigation, reload): its pins are gone, and the user is told when queued ones went with it. Numbers go
  // on counting, so a batch still waiting in the message field never shares a Comment_N.png with a later one.
  const resetPage = useCallback(() => {
    stop()
    if (stackRef.current.pins.length) toast('Queued comments were cleared: the page changed.')
    setStack(clearAnnotatePins)
  }, [stop])

  // Switching conversations resets queued pins so comments for one chat never leak into another. A new conversation
  // getting its session (made at the first keystroke or the first attachment) is the same conversation: pins stay.
  useEffect(() => {
    if (convRef.current === sessionId) return
    const sameConversation = convRef.current === null && sessionId !== null && useChat.getState().warm === sessionId
    convRef.current = sessionId
    if (!sameConversation) { stop(); setStack(emptyAnnotateStack()) }
  }, [stop, sessionId])

  // Leaving a tab stops the active guest rAF overlay loop so hidden tabs burn zero idle CPU; queued pins survive.
  useEffect(() => {
    if (!opts.active && loopRef.current) stop()
  }, [opts.active, stop])

  // Unmount cleanup.
  useEffect(() => () => {
    const running = loopRef.current
    loopRef.current = null
    if (running) {
      running.abort.abort()
      teardownGuest(running.session)
    }
  }, [teardownGuest])

  const syncPinsToGuest = useCallback(async (pins: readonly AnnotatePin[]) => {
    const wv = webviewRef.current
    if (!wv || !loopRef.current) return
    await wv.executeJavaScript(overlayShowPinsScript(toPinChrome(pins))).catch(() => undefined)
  }, [webviewRef])

  // The card took the keyboard for the note; when it closes, the page gets it back so Esc still leaves the mode.
  // Only when nothing else holds it: the user may already be typing in the message field.
  const focusPage = useCallback(() => {
    const wv = webviewRef.current
    if (wv && loopRef.current && (!document.activeElement || document.activeElement === document.body)) wv.focus()
  }, [webviewRef])

  const cancelDraft = useCallback(async () => {
    setDraft(null)
    setDraftNote('')
    const wv = webviewRef.current
    if (wv && loopRef.current) {
      await wv.executeJavaScript(overlayHideDraftScript()).catch(() => undefined)
      window.setTimeout(focusPage, 0) // after the card has left the page
    }
  }, [focusPage, webviewRef])

  const flushPins = useCallback(async (overridePins?: readonly AnnotatePin[]) => {
    const pins = overridePins ?? stackRef.current.pins
    if (!pins.length || flushing) return
    setFlushing(true)
    try {
      // In a browser window of its own there is no message field: the comments go to the Workstation window, which stages them the same way.
      const { droppedImages } = POPOUT_SLOT ? await window.shell.popout.handoff([...pins], optsRef.current.url) : await stageAnnotations(pins, optsRef.current.url)
      const count = `${pins.length} ${pins.length === 1 ? 'comment' : 'comments'}`
      if (droppedImages > 0) toast(`Added ${count} (${droppedImages} screenshot${droppedImages === 1 ? '' : 's'} could not be attached)`)
      else if (POPOUT_SLOT) toast(`${count} added to the message field in the Workstation window.`)

      // Only what was handed over leaves the queue: a pin saved while this ran stays for the next batch.
      const sent = new Set(pins.map(pin => pin.id))
      setStack(s => ({ ...s, pins: s.pins.filter(pin => !sent.has(pin.id)) }))
      stop()
    } catch (error) {
      toast(`Could not add comments: ${String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`)
    } finally {
      setFlushing(false)
    }
  }, [flushing, stop])

  const saveDraft = useCallback(async (andFlush = false) => {
    const currentDraft = draftRef.current
    if (!currentDraft) return
    const nextStack = addAnnotatePin(stackRef.current, { ...currentDraft, note: noteRef.current.trim() })
    setStack(nextStack)
    setDraft(null)
    setDraftNote('')
    const wv = webviewRef.current
    if (wv && loopRef.current) {
      await wv.executeJavaScript(overlayShowPinsScript(toPinChrome(nextStack.pins))).catch(() => undefined)
      await wv.executeJavaScript(overlayHideDraftScript()).catch(() => undefined)
    }
    if (andFlush) await flushPins(nextStack.pins)
    else focusPage()
  }, [flushPins, focusPage, webviewRef])

  const removePin = useCallback(async (id: string) => {
    const nextStack = removeAnnotatePin(stackRef.current, id)
    setStack(nextStack)
    await syncPinsToGuest(nextStack.pins)
  }, [syncPinsToGuest])

  const clearAll = useCallback(async () => {
    setStack(clearAnnotatePins) // numbers go on counting: an earlier batch may still be in the message field
    setDraft(null)
    setDraftNote('')
    const wv = webviewRef.current
    if (wv && loopRef.current) {
      await wv.executeJavaScript(overlayHideDraftScript()).catch(() => undefined)
      await wv.executeJavaScript(overlayShowPinsScript([])).catch(() => undefined)
    }
  }, [webviewRef])

  const start = useCallback(async () => {
    const wv = webviewRef.current
    const current = optsRef.current
    if (!wv || !current.ready || current.url === 'about:blank') {
      toast('Open a page first before annotating.')
      return
    }
    stop()
    const abort = new AbortController()
    const session = ++nextOverlaySession
    loopRef.current = { abort, session }
    setAnnotating(true)

    try {
      await wv.executeJavaScript(overlayInstallScript(session))
      if (abort.signal.aborted) return
      if (stackRef.current.pins.length > 0) {
        await wv.executeJavaScript(overlayShowPinsScript(toPinChrome(stackRef.current.pins)))
      }
      wv.focus()
    } catch (error) {
      if (!abort.signal.aborted) {
        stop()
        toast(`Annotate unavailable: ${String((error as Error)?.message ?? error)}`)
      }
      return
    }

    let hoverSeq = 0
    while (!abort.signal.aborted) {
      let event: AnnotatePageEvent
      try {
        event = (await wv.executeJavaScript(overlayWaitScript())) as AnnotatePageEvent
      } catch {
        if (!abort.signal.aborted) stop() // the page went away under the overlay: never leave the button saying Annotating
        break
      }
      if (abort.signal.aborted) break

      if (!event || event.type === 'end') {
        if (draftRef.current) {
          await cancelDraft()
          continue
        }
        stop()
        break
      }

      if (event.type === 'reposition') {
        setDraft(prev => (prev ? { ...prev, rect: event.rect } : null))
        continue
      }

      if (event.type === 'hover-iframe') {
        const seq = ++hoverSeq
        const cid = (() => { try { return wv.getWebContentsId?.() } catch { return undefined } })()
        if (typeof cid === 'number') {
          void window.shell.annotateFrame(cid, {
            mode: 'hover',
            x: event.x,
            y: event.y,
            iframeSrc: event.iframe.src,
            iframeName: event.iframe.name,
            iframeRect: event.iframe.rect
          }).then(res => {
            if (abort.signal.aborted || seq !== hoverSeq) return
            if (res?.rect && res.label) {
              void wv.executeJavaScript(overlayShowHoverScript(res.rect, res.label)).catch(() => undefined)
            } else {
              void wv.executeJavaScript(overlayHideHoverScript()).catch(() => undefined)
            }
          }).catch(() => undefined)
        }
        continue
      }

      if (event.type === 'wheel-iframe') {
        const cid = (() => { try { return wv.getWebContentsId?.() } catch { return undefined } })()
        if (typeof cid === 'number') {
          void window.shell.annotateFrame(cid, {
            mode: 'wheel',
            x: event.x,
            y: event.y,
            iframeSrc: event.iframe.src,
            iframeName: event.iframe.name,
            iframeRect: event.iframe.rect,
            deltaX: event.deltaX,
            deltaY: event.deltaY
          }).catch(() => undefined)
        }
        continue
      }

      hoverSeq += 1
      let pickedKind: 'element' | 'area' = event.type === 'pick-area' ? 'area' : 'element'
      let pickedRect = event.type === 'pick-iframe' ? event.fallbackRect : event.rect
      let pickedIdentity = event.type === 'pick-element' ? compactIdentity(event.identity) : undefined

      if (event.type === 'pick-iframe') {
        const cid = (() => { try { return wv.getWebContentsId?.() } catch { return undefined } })()
        const res = typeof cid === 'number'
          ? await window.shell.annotateFrame(cid, {
              mode: 'pick',
              x: event.x,
              y: event.y,
              iframeSrc: event.iframe.src,
              iframeName: event.iframe.name,
              iframeRect: event.iframe.rect
            }).catch(() => null)
          : null
        if (abort.signal.aborted) break
        if (res?.rect && res.identity) {
          pickedKind = 'element'
          pickedRect = res.rect
          pickedIdentity = compactIdentity(res.identity)
        } else {
          pickedKind = 'area'
          pickedRect = event.fallbackRect
          pickedIdentity = undefined
        }
      }

      const number = stackRef.current.nextNumber
      await wv.executeJavaScript(overlayShowDraftScript(pickedRect, number)).catch(() => undefined)
      const shot = await captureCrop(wv, pickedRect, abort.signal)
      if (abort.signal.aborted) break

      const liveUrl = (() => { try { return wv.getURL() || optsRef.current.url } catch { return optsRef.current.url } })()
      const liveTitle = (() => { try { return wv.getTitle() || optsRef.current.title } catch { return optsRef.current.title } })()

      setDraft({
        kind: pickedKind,
        rect: pickedRect,
        pageUrl: liveUrl,
        pageTitle: liveTitle,
        note: '',
        imageDataUrl: shot.dataUrl,
        imageBytes: shot.bytes,
        ...(pickedIdentity ? { identity: pickedIdentity } : {})
      })
      setDraftNote('')
    }
  }, [cancelDraft, stop, webviewRef])

  const toggle = useCallback(() => {
    if (loopRef.current) stop()
    else void start()
  }, [start, stop])

  return {
    annotating,
    flushing,
    pins: stack.pins,
    draft,
    draftNumber: stack.nextNumber,
    draftNote,
    setDraftNote,
    toggle,
    stop,
    resetPage,
    saveDraft,
    cancelDraft,
    removePin,
    clearAll,
    flushPins
  }
}
