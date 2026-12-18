import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'

// Variables only (no colour literals); light and dark both come from tokens.css.
const str = 'color-mix(in oklch, var(--ps) 60%, var(--tx2))'

export const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--tx3)', fontStyle: 'italic' },
    { tag: [t.string, t.special(t.string), t.regexp], color: str },
    { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.modifier, t.definitionKeyword, t.moduleKeyword], color: 'var(--ac)' },
    { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.name)], color: 'var(--nu)' },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.typeName, t.className, t.namespace], color: 'var(--tx)' },
    { tag: [t.heading, t.strong], color: 'var(--tx)', fontWeight: 'bold' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: [t.link, t.url], color: 'var(--nu)' },
    { tag: t.invalid, color: 'var(--rk)' }
  ])
)
