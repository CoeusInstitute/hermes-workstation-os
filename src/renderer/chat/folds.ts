import { create } from 'zustand'

const KEY = 'hermes-workstation:v1:folds'
type Fold = 'thinking' | 'review' | 'process' | 'files'

// The running turn's tree of work starts folded (one line); the cards and session files panel start open.
const read = (): Record<Fold, boolean> => {
  try { const saved = JSON.parse((typeof localStorage !== 'undefined' && localStorage.getItem(KEY)) || '{}'); return { thinking: saved.thinking === true, review: saved.review === true, process: saved.process !== false, files: saved.files === true } }
  catch { return { thinking: false, review: false, process: true, files: false } }
}

/** Which of the transcript's own parts the user keeps folded: the streaming thought, the report after a turn, the running
 *  turn's tree of work, and the floating session files panel. A preference, kept across runs. */
interface FoldState extends Record<Fold, boolean> { toggle(which: Fold): void }
export const useFolds = create<FoldState>(set => ({
  ...read(),
  toggle: which => set(s => {
    const next = { thinking: s.thinking, review: s.review, process: s.process, files: s.files, [which]: !s[which] }
    try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* a blocked store only loses the preference */ }
    return next
  })
}))
