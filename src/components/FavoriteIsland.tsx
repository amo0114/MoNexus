import { useLayoutEffect, useState, type CSSProperties } from 'react'
import { Heart } from 'lucide-react'
import { type IslandNotice, useAppStore } from '../stores/appStore'
import { useFeedbackAnnouncement } from '../hooks/useFeedbackPresentation'
import { useMediaQuery } from '../hooks/useMediaQuery'
import HeartBurst from './ui/HeartBurst'
import './FavoriteIsland.css'

const EXIT_MS = 120
// Matches .favorite-island-layer[data-open='true'] opacity delay so the dismiss button
// is enabled only once the shell has expanded and the heart begins fading in.
const INTERACTIVE_DELAY_MS = 160

interface Props {
  notice: IslandNotice | null
  onOpenChange: (open: boolean) => void
  suppressed?: boolean
}

export default function FavoriteIsland({ notice, onOpenChange, suppressed = false }: Props) {
  const clearNotice = useAppStore((state) => state.clearIslandNotice)
  const [content, setContent] = useState<IslandNotice | null>(null)
  const [open, setOpen] = useState(false)
  const [interactive, setInteractive] = useState(false)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')

  useLayoutEffect(() => {
    if (suppressed) {
      setContent(null)
      setOpen(false)
      setInteractive(false)
      onOpenChange(false)
      return
    }
    if (!notice) {
      setOpen(false)
      setInteractive(false)
      const finishExit = () => {
        setContent(null)
        onOpenChange(false)
      }
      if (reducedMotion) {
        finishExit()
        return
      }
      // Keep navigation hidden until the outgoing heart is fully transparent.
      const timer = window.setTimeout(finishExit, EXIT_MS)
      return () => window.clearTimeout(timer)
    }
    setContent(notice)
    setInteractive(false)
    let nextFrame = 0
    let interactiveTimer = 0
    const frame = requestAnimationFrame(() => {
      nextFrame = requestAnimationFrame(() => {
        setOpen(true)
        onOpenChange(true)
        if (reducedMotion) {
          setInteractive(true)
        } else {
          interactiveTimer = window.setTimeout(() => setInteractive(true), INTERACTIVE_DELAY_MS)
        }
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(nextFrame)
      window.clearTimeout(interactiveTimer)
    }
  }, [notice, suppressed, reducedMotion, onOpenChange])

  const liked = content?.payload?.favorite === true
  const announcement = useFeedbackAnnouncement(notice, notice?.title ?? '', open && !suppressed)

  return (
    <div className="favorite-island-layer" data-open={open} aria-hidden={!open} style={{ '--favorite-island-close': `${EXIT_MS}ms` } as CSSProperties}>
      <span role="status" aria-atomic="true" className="sr-only">{announcement}</span>
      {content && (
        <button
          type="button"
          data-testid="favorite-island"
          data-liked={liked}
          className="favorite-island-feedback"
          tabIndex={interactive ? 0 : -1}
          disabled={!interactive}
          aria-label={`${content.title}，关闭提示`}
          onClick={() => clearNotice(content.id)}
          onKeyDown={(event) => { if (event.key === 'Escape') clearNotice(content.id) }}
        >
          <span className="favorite-island-symbol" key={content.id} aria-hidden="true">
            <span className="favorite-island-glow" />
            <span className="favorite-island-heart-motion">
              <Heart className="favorite-island-heart" size={42} strokeWidth={1.7} />
            </span>
            {liked && <HeartBurst distance={36} delay={200} />}
          </span>
        </button>
      )}
    </div>
  )
}
