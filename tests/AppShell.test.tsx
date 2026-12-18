// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AppShell } from '../src/renderer/shell/AppShell'

afterEach(cleanup)

describe('AppShell', () => {
  it('renders the three named regions and two drag bars', () => {
    render(<AppShell left={<p>L</p>} center={<p>C</p>} right={<p>R</p>} />)
    expect(screen.getByRole('complementary', { name: 'Sessions' })).toBeTruthy()
    expect(screen.getByRole('main', { name: 'Canvas' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Context' })).toBeTruthy()
    expect(screen.getAllByRole('separator')).toHaveLength(2)
  })
  it('carries a collapse grip for each side column on its drag bar', () => {
    render(<AppShell left={null} center={null} right={null} />)
    expect(screen.getByRole('button', { name: 'Hide sessions column' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hide context column' })).toBeTruthy()
  })
  it('has no global header bar', () => {
    render(<AppShell left={null} center={null} right={null} />)
    expect(screen.queryByRole('banner')).toBeNull()
  })
})
