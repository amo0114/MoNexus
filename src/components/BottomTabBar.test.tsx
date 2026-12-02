import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import BottomTabBar from './BottomTabBar'
import { useAppStore } from '../stores/appStore'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('reveals the hidden dock when a child tab receives focus', () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  vi.stubGlobal('scrollY', 0)
  render(<MemoryRouter><BottomTabBar /></MemoryRouter>)
  const bar = screen.getByTestId('bottom-tab-bar')

  vi.stubGlobal('scrollY', 100)
  fireEvent.scroll(window)
  act(() => vi.advanceTimersByTime(16))
  expect(bar).toHaveAttribute('data-hidden', 'true')
  expect(useAppStore.getState().tabbarHidden).toBe(true)

  const tab = screen.getByRole('tab', { name: '登录' })
  act(() => tab.focus())
  expect(tab).toHaveFocus()
  expect(bar).not.toHaveAttribute('data-hidden')
  expect(bar).toHaveStyle({ transform: 'translateY(0)' })
  expect(useAppStore.getState().tabbarHidden).toBe(false)
})
