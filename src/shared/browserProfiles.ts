/**
 * Isolated browser profiles for daily driving:
 * - `work` maps to the primary `persist:hw-browser` partition for work accounts (Microsoft 365,
 *   Google Workspace, GitHub, cloud consoles, etc.).
 * - `personal` maps to `persist:hw-browser-personal` so personal Gmail, Calendar, Drive, and
 *   OAuth popups stay completely isolated without signing out of Work.
 * - Local `file:` tabs always stay in cookie-less `hw-file-pages` regardless of profile.
 *
 * Customization tip: users or their Hermes agent can edit `label` and `accounts` below to
 * reflect their own work and personal setups.
 */

export type BrowserProfile = 'work' | 'personal'

export const WORK_PARTITION = 'persist:hw-browser'
export const PERSONAL_PARTITION = 'persist:hw-browser-personal'
export const FILE_PARTITION = 'hw-file-pages'
export const BROWSER_PARTITIONS = [WORK_PARTITION, PERSONAL_PARTITION] as const

export interface BrowserProfileMeta {
  id: BrowserProfile
  label: string
  accounts: string
  partition: string
  tone: 'ac' | 'ps'
}

export const BROWSER_PROFILES: Record<BrowserProfile, BrowserProfileMeta> = {
  work: {
    id: 'work',
    label: 'Work',
    accounts: 'Work accounts · M365, Google Workspace, GitHub',
    partition: WORK_PARTITION,
    tone: 'ac'
  },
  personal: {
    id: 'personal',
    label: 'Personal',
    accounts: 'Personal accounts · Gmail, Calendar, personal apps',
    partition: PERSONAL_PARTITION,
    tone: 'ps'
  }
}

export const normalizeProfile = (raw: unknown): BrowserProfile => (raw === 'personal' ? 'personal' : 'work')

export const partitionForProfile = (profile?: BrowserProfile | null): string =>
  profile === 'personal' ? PERSONAL_PARTITION : WORK_PARTITION

export const isBrowserPartition = (partition: string | null | undefined): boolean =>
  partition === WORK_PARTITION || partition === PERSONAL_PARTITION

export const profileOfPartition = (partition: string | null | undefined): BrowserProfile | null =>
  partition === PERSONAL_PARTITION ? 'personal' : partition === WORK_PARTITION ? 'work' : null
