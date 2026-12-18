import { describe, expect, it } from 'vitest'
import { toolKind } from '../src/renderer/chat/stepIcon'
import { previewPlace } from '../src/renderer/ui/HoverPreview'

describe('the icon of a process line', () => {
  const kind = (name?: string) => toolKind(name).label

  it('names the kind of work a tool call is', () => {
    expect(kind('web_search')).toBe('Search')
    expect(kind('search_files')).toBe('Search') // a search, not a file read
    expect(kind('session_search')).toBe('Search')
    expect(kind('honcho_search')).toBe('Search') // a search, not memory
    expect(kind('terminal')).toBe('Terminal')
    expect(kind('execute_code')).toBe('Code')
    expect(kind('read_file')).toBe('Read a file')
    expect(kind('write_file')).toBe('Edit a file')
    expect(kind('patch')).toBe('Edit a file')
    expect(kind('web_extract')).toBe('Web')
    expect(kind('browser_exec')).toBe('Web')
    expect(kind('skill_view')).toBe('Skill')
    expect(kind('memory')).toBe('Memory')
    expect(kind('vault_capture')).toBe('Memory')
    expect(kind('delegate_task')).toBe('Sub-agent')
    expect(kind('vision_analyze')).toBe('Image')
    expect(kind('clarify')).toBe('Question')
    expect(kind('todo_list')).toBe('To-do list')
    expect(kind('cronjob_manage')).toBe('Schedule')
    expect(kind('mcp__notes__get_note')).toBe('Connected service')
  })

  it('falls back to the plain tool for a name it does not know, or none', () => {
    expect(kind('something_new')).toBe('Tool')
    expect(kind(undefined)).toBe('Tool')
  })
})

describe('where a hover preview goes', () => {
  const view = { width: 1680, height: 1000 }
  const size = { width: 340, height: 310 }

  it('sits centred above the chip, clear of it', () => {
    const at = { left: 1300, top: 900, bottom: 936, width: 200 }
    expect(previewPlace(at, size, view)).toEqual({ left: 1230, top: 582 })
  })

  it('stays inside the window at the right edge', () => {
    const place = previewPlace({ left: 1600, top: 900, bottom: 936, width: 70 }, size, view)
    expect(place.left + size.width).toBeLessThanOrEqual(view.width - 8)
  })

  it('goes below when there is no room above, never over the chip', () => {
    const at = { left: 400, top: 100, bottom: 136, width: 200 }
    expect(previewPlace(at, size, view).top).toBe(144)
  })
})
