import { vi } from 'vitest'

// The conversation store reads a session's figures 900 ms after it is opened (`seedIdle` in useChat.ts). A store test ends
// sooner and takes its `window` away, so that timer threw "window is not defined" in a later test of the same file: 11
// unhandled errors, seen only when the whole suite runs (a file run alone ends before the timer). After a test, `window`
// answers anything with an empty result until the next test stubs its own.
const quiet: any = new Proxy(function () {}, { get: (_target, key) => (key === 'then' ? undefined : quiet), apply: () => Promise.resolve({}) })

/** Call it after `vi.unstubAllGlobals()` in the `afterEach` of a suite that opens conversations in the store. */
export const leaveQuietWindow = (): void => { vi.stubGlobal('window', quiet) }
