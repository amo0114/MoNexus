import { useEffect, useState } from 'react'

export function useNavbarScroll(isMobileViewport: boolean) {
  const [isScrolled, setIsScrolled] = useState(false)

  useEffect(() => {
    const enterThreshold = isMobileViewport ? 44 : 36
    const exitThreshold = isMobileViewport ? 20 : 16
    let frame: number | null = null
    const onScroll = () => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        const y = window.scrollY
        setIsScrolled((previous) => y > enterThreshold ? true : y < exitThreshold ? false : previous)
      })
    }
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [isMobileViewport])

  return { isScrolled, navCompact: isMobileViewport && isScrolled }
}
