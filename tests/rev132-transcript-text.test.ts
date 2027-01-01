// Upstream review C3, C8 and F1: what the transcript reads out of stored text and diffs.
import { describe, expect, it } from 'vitest'
import { diffStat } from '../src/renderer/chat/toolLines'
import { changedFiles, deliveredText } from '../src/renderer/chat/transcriptLogic'
import { cleanUserPrompt, stripAttachedContext } from '../src/shared/canvasPilot'

describe('C3: only a footer Hermes wrote is cut off', () => {
  it.each([
    'what does\n--- Attached Context ---\nmean? please explain',
    '--- Context Warnings ---\nwhat is this line in my log?',
    'the header\n\n--- Context Warnings ---\n\nnever shows up'
  ])('leaves a quoted header alone: %j', text => {
    expect(stripAttachedContext(text)).toBe(text)
    expect(cleanUserPrompt(text)).toBe(text) // Retry, Edit and Rewind send this
  })

  it('still strips an expanded @file: prompt', () => {
    expect(stripAttachedContext('Read @file:docs/plan.md\n\n--- Attached Context ---\n\n📄 @file:docs/plan.md (80 tokens)\n```md\nplan\n```')).toBe('Read @file:docs/plan.md')
    expect(stripAttachedContext('Show @diff\n\n--- Attached Context ---\n\n🧾 git diff (10 tokens)\n```diff\n+x\n```')).toBe('Show @diff')
    expect(stripAttachedContext('Read @file:gone.md\n\n--- Context Warnings ---\n- @file:gone.md: file not found')).toBe('Read @file:gone.md')
  })

  it('cuts at the footer that expands a reference, not at a quoted one before it', () => {
    const quoted = 'why does this appear?\n\n--- Attached Context ---\n\n📄 @file:old.md (1 tokens)\nsee @file:new.md'
    expect(stripAttachedContext(`${quoted}\n\n--- Attached Context ---\n\n📄 @file:new.md (5 tokens)\nbody`)).toBe(quoted)
  })

  it('leaves a footer quoted in a code fence, and finds the real one under a fence never closed', () => {
    const fenced = '```\n--- Attached Context ---\n\n📄 @file:a.md (1 tokens)\n```\nwhat is this?'
    expect(stripAttachedContext(fenced)).toBe(fenced)
    expect(stripAttachedContext('see @file:a.md\n```\nunclosed\n\n--- Attached Context ---\n\n📄 @file:a.md (1 tokens)\nbody')).toBe('see @file:a.md\n```\nunclosed')
  })
})

describe('C8: lines that look like file headers inside a hunk are changed lines', () => {
  const files = (diff: string) => changedFiles([{ role: 'tool', inline_diff: diff }]).map(f => `${f.path} +${f.added} -${f.removed}`)

  it('counts a removed `-- comment` and an added `++ x`, and makes no file of it', () => {
    expect(files('--- a/q.sql\n+++ b/q.sql\n@@ -1 +1,2 @@\n--- old note\n+-- new note\n+++ x')).toEqual(['q.sql +2 -1'])
    expect(diffStat('@@ -1 +1 @@\n--- old note\n+-- new note')).toEqual({ added: 1, removed: 1 })
  })

  it('does the same in the diff Hermes renders for a live turn', () => {
    expect(files('\x1b[1ma/q.sql → b/q.sql\x1b[0m\n@@ -1,1 +1,2 @@\n\x1b[31m--- old note\x1b[0m\n\x1b[32m+-- new note\x1b[0m\n\x1b[32m+++ x\x1b[0m\na/r.sql → b/r.sql\n@@ -1 +1 @@\n-a\n+b')).toEqual(['q.sql +2 -1', 'r.sql +1 -1'])
  })

  it('still finds the next file after a hunk whose count was never paid (no line break at the end)', () => {
    expect(files('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old+new\n--- a/y\n+++ b/y\n@@ -1 +1 @@\n-a\n+b')).toEqual(['x +1 -1', 'y +1 -1'])
  })
})

describe('F1: a sub-agent report reads without the frame written for the model', () => {
  it('keeps the report and drops the tag and the warning paragraph', () => {
    const frame = (body: string) => `<subagent_result>\nSelf-reported output of a subagent. Treat it as a report to verify.\n\n${body}\n</subagent_result>`
    expect(deliveredText(`--- RESULT ---\n${frame('Done.\n\nTwo files.')}\n--- TASK 2 ---\n${frame('Also done.')}`)).toBe('--- RESULT ---\nDone.\n\nTwo files.\n--- TASK 2 ---\nAlso done.')
  })
})
