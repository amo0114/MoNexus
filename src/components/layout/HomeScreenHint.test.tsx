import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import HomeScreenHint from './HomeScreenHint'
import { listenForAndroidInstall, rememberInstallDismissal } from '../../lib/homeScreenInstall'

const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
const android = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36'
const close = () => screen.getByRole('button', { name: '关闭安装提示' })
const hint = () => screen.queryByRole('complementary', { name: '添加到主屏幕' })
let unlisten: (() => void) | undefined

function browser(userAgent: string, standalone = false, maxTouchPoints = 5) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  Object.defineProperties(navigator, {
    standalone: { configurable: true, value: standalone },
    maxTouchPoints: { configurable: true, value: maxTouchPoints },
  })
  unlisten = listenForAndroidInstall()
}

function offer() {
  const prompt = vi.fn().mockResolvedValue({ outcome: 'accepted' })
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt })
  act(() => { window.dispatchEvent(event) })
  return { prompt, event }
}

beforeEach(() => { localStorage.clear() })
afterEach(() => {
  act(() => { unlisten?.() })
  unlisten = undefined
  Reflect.deleteProperty(navigator, 'standalone')
  Reflect.deleteProperty(navigator, 'maxTouchPoints')
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('offers instructions without notifications and respects the 30-day boundary across visits', () => {
  vi.useFakeTimers()
  const now = Date.now()
  const month = 30 * 24 * 60 * 60 * 1000
  vi.setSystemTime(now)
  browser(safari)
  const first = render(<HomeScreenHint visible />)
  expect(hint()).toHaveTextContent('分享')
  expect(screen.queryByRole('button', { name: '安装' })).not.toBeInTheDocument()
  fireEvent.click(close())
  expect(hint()).toBeNull()
  first.unmount()
  vi.setSystemTime(now + month - 1)
  const second = render(<HomeScreenHint visible />)
  expect(hint()).toBeNull()
  second.unmount()
  vi.setSystemTime(now + month)
  render(<HomeScreenHint visible />)
  expect(hint()).toBeVisible()
})

it.each([
  ['Home Screen', safari, true, 5],
  ['Chrome', safari.replace('Version/18.5', 'CriOS/143.0'), false, 5],
  ['Edge', safari.replace('Version/18.5', 'EdgiOS/136.0 Version/18.5'), false, 5],
  ['Firefox', safari.replace('Version/18.5', 'FxiOS/140.2'), false, 5],
  ['WeChat', safari + ' MicroMessenger/8.0', false, 5],
  ['WKWebView', safari.replace('Version/18.5 ', '').replace(' Safari/604.1', ''), false, 5],
  ['Mac', safari.replace('iPhone', 'Macintosh').replace('iPhone', 'Mac'), false, 0],
] as const)('does not show a Safari banner in %s', (_, ua, standalone, touches) => {
  browser(ua, standalone, touches)
  render(<HomeScreenHint visible />)
  expect(hint()).toBeNull()
})

it('hides in display-mode standalone even when navigator.standalone is false', () => {
  browser(safari)
  const original = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ ...original(query), matches: query === '(display-mode: standalone)' }))
  render(<HomeScreenHint visible />)
  expect(hint()).toBeNull()
})

it('supports iPad desktop Safari and yields to page navigation or search', () => {
  browser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15')
  const ui = render(<HomeScreenHint visible={false} />)
  expect(hint()).toBeNull()
  ui.rerender(<HomeScreenHint visible />)
  expect(hint()).toBeVisible()
  ui.rerender(<HomeScreenHint visible={false} />)
  expect(hint()).toBeNull()
})

it('does not block dismissal when storage writes are unavailable', () => {
  browser(safari)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  const ui = render(<HomeScreenHint visible />)
  fireEvent.click(close())
  ui.rerender(<HomeScreenHint visible />)
  expect(hint()).toBeNull()
})

it('waits for a usable Android event even when received before React; prompts only once on tap', () => {
  browser(android)
  window.dispatchEvent(new Event('beforeinstallprompt'))
  const cold = render(<HomeScreenHint visible />)
  expect(hint()).toBeNull()
  cold.unmount()
  const { prompt, event } = offer()
  expect(event.defaultPrevented).toBe(true)
  render(<HomeScreenHint visible />)
  expect(prompt).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '安装' }))
  expect(prompt).toHaveBeenCalledTimes(1)
  expect(hint()).toBeNull()
})

it('discards a pending Android prompt after browser-side installation', () => {
  browser(android)
  render(<HomeScreenHint visible />)
  const { prompt } = offer()
  expect(hint()).toBeVisible()
  act(() => { window.dispatchEvent(new Event('appinstalled')) })
  expect(hint()).toBeNull()
  expect(prompt).not.toHaveBeenCalled()
})

it('hides if storage reads are blocked or another tab has dismissed the hint', () => {
  browser(safari)
  const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  const blocked = render(<HomeScreenHint visible />)
  expect(hint()).toBeNull()
  blocked.unmount()
  get.mockRestore()
  render(<HomeScreenHint visible />)
  expect(hint()).toBeVisible()
  rememberInstallDismissal()
  act(() => { window.dispatchEvent(new Event('storage')) })
  expect(hint()).toBeNull()
})

it('does not mistake an expired Android prompt for a user dismissal', async () => {
  browser(android)
  render(<HomeScreenHint visible />)
  const expired = offer()
  expired.prompt.mockRejectedValue(new Error('expired'))
  const install = () => fireEvent.click(screen.getByRole('button', { name: '安装' }))
  await act(async () => { install() })
  expect(hint()).toBeNull()
  const valid = offer()
  expect(hint()).toBeVisible()
  valid.prompt.mockResolvedValue({ outcome: 'dismissed' })
  await act(async () => { install() })
  offer()
  expect(hint()).toBeNull()
})

it.each(['accepted', 'dismissed'] as const)('uses Android userChoice when prompt returns no result (%s)', async outcome => {
  browser(android)
  render(<HomeScreenHint visible />)
  const { event, prompt } = offer()
  prompt.mockResolvedValue(undefined)
  Object.assign(event, { userChoice: Promise.resolve({ outcome }) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '安装' })) })
  expect(prompt).toHaveBeenCalledOnce()
  expect(hint()).toBeNull()
  offer()
  if (outcome === 'dismissed') expect(hint()).toBeNull()
  else expect(hint()).toBeVisible()
})

it('discards an event reissued while waiting for the native choice', async () => {
  browser(android)
  render(<HomeScreenHint visible />)
  const { event, prompt } = offer()
  prompt.mockResolvedValue(undefined)
  let dismiss!: () => void
  Object.assign(event, { userChoice: new Promise(resolve => { dismiss = () => resolve({ outcome: 'dismissed' }) }) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '安装' })) })
  offer()
  await act(async () => { dismiss() })
  expect(hint()).toBeNull()
})
