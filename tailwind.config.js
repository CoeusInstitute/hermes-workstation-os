/** @type {import('tailwindcss').Config} */
const token = name => `oklch(var(--${name}-c) / <alpha-value>)`

// The palette is replaced, not extended: a colour outside the Workstation design tokens does not exist here.
module.exports = {
  content: ['./src/renderer/**/*.{html,ts,tsx}'],
  theme: {
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      bg: token('bg'), bg2: token('bg2'), bg3: token('bg3'), sb: token('sb'), sunk: token('sunk'),
      sf: token('sf'), sf2: token('sf2'), sf3: token('sf3'), sf4: token('sf4'), pop: token('pop'),
      ln: token('ln'), ln2: token('ln2'),
      tx: token('tx'), tx2: token('tx2'), tx3: token('tx3'), n1: token('n1'), n2: token('n2'),
      ac: token('ac'), act: token('act'), aci: token('aci'),
      rk: token('rk'), ps: token('ps'), ng: token('ng'), nu: token('nu'),
      // Whole colours in tokens.css (mixes, some with their own alpha), not channel triplets: no /alpha modifier on these.
      'ln-soft': 'var(--ln-soft)', rks: 'var(--rks)', plate: 'var(--plate)', well: 'var(--well)'
    },
    borderRadius: { none: '0', sm: 'var(--r-chip)', DEFAULT: 'var(--r-control)', md: 'var(--r-control)', lg: 'var(--r-card)', xl: 'var(--r-modal)', full: '9999px' },
    fontFamily: { sans: 'var(--font-sans)', mono: 'var(--font-mono)' },
    fontSize: { xs: ['12px', '16px'], sm: ['13px', '18px'], base: ['14px', '20px'], md: ['16px', '24px'], lg: ['20px', '26px'] },
    fontWeight: { normal: '400', medium: '500', semibold: '600' },
    boxShadow: { none: 'none', card: 'var(--shc)', pop: 'var(--sh2)', modal: 'var(--sh3)', edge: 'var(--shedge)', head: 'var(--shhead)' }
  }
}
