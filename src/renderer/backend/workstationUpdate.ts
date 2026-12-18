import { create } from 'zustand'
import { buildWorkstationUpdatePrompt, type WorkstationUpdateInfo } from '../../shared/workstationUpdate'
import { NEW_SESSION_DRAFT_KEY, useDrafts } from '../chat/drafts'
import { useChat } from '../chat/useChat'
import { useSessions } from '../sessions/useSessions'
import { usePanelControl } from '../shell/panelControl'

interface WorkstationUpdateState {
  info: WorkstationUpdateInfo | null
  checking: boolean
  error: string | null
  check(): Promise<WorkstationUpdateInfo | null>
}

const cleanError = (error: unknown): string =>
  String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export const useWorkstationUpdate = create<WorkstationUpdateState>((set, get) => ({
  info: null,
  checking: false,
  error: null,
  check: async () => {
    if (get().checking) return get().info
    set({ checking: true, error: null })
    try {
      const info = await window.ops.workstationUpdateCheck()
      set({ info, checking: false, error: null })
      return info
    } catch (error) {
      set({ checking: false, error: cleanError(error) })
      return null
    }
  }
}))

export function hasNewSessionDraft(): boolean {
  return Boolean((useDrafts.getState().drafts[NEW_SESSION_DRAFT_KEY] ?? '').trim())
}

/**
 * Expands the right conversation column, switches to a New Session tab, and prefills
 * the Workstation update instructions into the composer WITHOUT submitting.
 * Returns `'confirm-draft'` when a New Session already holds an unsent draft and `force` is not set.
 */
export function launchWorkstationUpdate(options?: { force?: boolean }): 'launched' | 'confirm-draft' {
  if (!options?.force && hasNewSessionDraft()) return 'confirm-draft'
  usePanelControl.getState().expandRight()
  useSessions.getState().select(null)
  void useChat.getState().open(null)
  const prompt = buildWorkstationUpdatePrompt(useWorkstationUpdate.getState().info)
  useDrafts.getState().setDraft(NEW_SESSION_DRAFT_KEY, prompt)
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('section[aria-label="Context"] textarea')
      if (ta) {
        ta.focus()
        ta.setSelectionRange(ta.value.length, ta.value.length)
      }
    })
  }
  return 'launched'
}
