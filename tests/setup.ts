import { beforeEach } from 'vitest'

// jsdom has no ResizeObserver; react-resizable-panels needs one.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
}

// Stores that persist (tabs, bookmarks) are tested in the plain Node environment, which has no browser storage. Without
// this the result depended on the Node version: Node 24 has no `localStorage` at all, the storage library swallowed that
// error and the tests passed by accident; Node 26 defines the global but leaves it empty, and the same tests crashed.
// A real in-memory store makes them mean the same thing everywhere. A DOM environment (jsdom) keeps its own.
if (typeof window === 'undefined') {
  const data = new Map<string, string>()
  const memory: Storage = {
    get length() { return data.size },
    clear: () => data.clear(),
    getItem: key => data.get(String(key)) ?? null,
    key: index => [...data.keys()][index] ?? null,
    removeItem: key => { data.delete(String(key)) },
    setItem: (key, value) => { data.set(String(key), String(value)) }
  }
  // defineProperty, not assignment, and without reading the existing global: Node 26's own getter warns when touched.
  Object.defineProperty(globalThis, 'localStorage', { value: memory, configurable: true, writable: true })
  beforeEach(() => data.clear()) // one test's saved state never reaches the next
} else {
  // Silence jsdom's unimplemented media/canvas stderr while preserving rejection/null semantics.
  if (typeof HTMLMediaElement !== 'undefined') {
    Object.defineProperty(HTMLMediaElement.prototype, 'play', { value: () => Promise.reject(new Error('media play unavailable in jsdom')), configurable: true, writable: true })
    Object.defineProperty(HTMLMediaElement.prototype, 'pause', { value: () => {}, configurable: true, writable: true })
  }
  if (typeof HTMLCanvasElement !== 'undefined') {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { value: () => null, configurable: true, writable: true })
  }
}
