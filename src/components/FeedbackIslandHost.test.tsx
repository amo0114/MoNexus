import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import FeedbackIslandHost from './FeedbackIslandHost'
import { useAppStore, type Toast } from '../stores/appStore'

afterEach(() => {
  useAppStore.setState({ feedbackQueue: [] })
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('announces once and carries exact visible time from the navbar to search', () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const notice: Toast = { id: 1, message: '请求失败，请稍后重试', type: 'error' }
  useAppStore.setState({ feedbackQueue: [notice] })
  const { rerender } = render(<FeedbackIslandHost key="navbar" notice={notice} placement="navbar" suppressed={false} />)
  expect(screen.getByRole('alert')).toHaveTextContent(notice.message)
  act(() => vi.advanceTimersByTime(735))

  rerender(<FeedbackIslandHost key="navbar" notice={notice} placement="navbar" suppressed />)
  expect(screen.queryByRole('alert')).toBeNull()
  act(() => vi.advanceTimersByTime(10_000))
  expect(useAppStore.getState().feedbackQueue).toEqual([notice])

  rerender(<FeedbackIslandHost key="search" notice={notice} placement="search" suppressed={false} />)
  expect(screen.getByRole('alert')).toBeEmptyDOMElement()
  expect(screen.getByTestId('feedback-island-notice')).toHaveAttribute('data-placement', 'search')
  act(() => vi.advanceTimersByTime(3764))
  expect(useAppStore.getState().feedbackQueue).toEqual([notice])
  act(() => vi.advanceTimersByTime(1))
  expect(useAppStore.getState().feedbackQueue).toEqual([])
})
