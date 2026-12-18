import type { BrowserProfile } from '../../shared/browserProfiles'
import type { MailAccount } from './useTabs'

/** Dedicated mailboxes opened as isolated web apps inside a canvas tab:
 *  - Work Outlook and Work Gmail run in the `work` profile (`persist:hw-browser`).
 *  - Personal Gmail runs in the isolated `personal` profile (`persist:hw-browser-personal`) so
 *    both Google accounts stay signed in simultaneously without colliding. */
export const MAIL: Record<MailAccount, { label: string; address: string; url: string; profile: BrowserProfile; signIn: RegExp; note: string }> = {
  outlook: {
    label: 'Outlook',
    address: 'Work profile',
    url: 'https://outlook.office.com/mail/',
    profile: 'work',
    signIn: /login\.microsoftonline\.com|login\.live\.com|outlook\.office\.com\/owa\/auth/i,
    note: 'Sign in with your work Microsoft account inside this tab once. The Work session is shared across Azure, Teams, M365 and Outlook.'
  },
  'gmail-work': {
    label: 'Gmail (Work)',
    address: 'Work profile',
    url: 'https://mail.google.com/mail/u/0/',
    profile: 'work',
    signIn: /accounts\.google\.com/i,
    note: 'Sign in with your work Google account inside this tab once. Shared with Work Google Calendar, Drive and OAuth.'
  },
  gmail: {
    label: 'Gmail (Personal)',
    address: 'Personal profile',
    url: 'https://mail.google.com/mail/u/0/',
    profile: 'personal',
    signIn: /accounts\.google\.com/i,
    note: 'Sign in with your personal Google account inside this tab once. Runs in the Personal profile without signing out of Work.'
  }
}
