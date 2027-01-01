import type { Festival2027Phase } from '../../types/config'

export interface FestivalPhaseCopy {
  mainTitle: string
  subTitle: string
  sealText: string
  navSealText: string
  yearLabel: string
  mobileBadge: string
  mobileTitle: string
  publicGreeting: string
  altLeft: string
  altRight: string
}

export const FESTIVAL_PHASE_COPY: Record<Exclude<Festival2027Phase, 'off'>, FestivalPhaseCopy> = {
  yuandan: {
    mainTitle: '元旦迎新',
    subTitle: '一元复始 · 万象更新',
    sealText: '新岁',
    navSealText: '2027 元旦',
    yearLabel: '2027',
    mobileBadge: '2027',
    mobileTitle: '元旦迎新',
    publicGreeting: '一元复始 · 万象更新',
    altLeft: '元旦初日松岳水墨插画',
    altRight: '元旦双鹤松溪水墨插画',
  },
  spring_prelude: {
    mainTitle: '三羊开泰',
    subTitle: '喜迎丁未 · 岁岁安康',
    sealText: '迎春',
    navSealText: '丁未',
    yearLabel: '2027',
    mobileBadge: '喜迎丁未',
    mobileTitle: '三羊开泰',
    publicGreeting: '喜迎丁未 · 岁岁安康',
    altLeft: '丁未祥羊绢灯插画',
    altRight: '梅枝盘长结与双羊插画',
  },
  spring_festival: {
    mainTitle: '三羊开泰',
    subTitle: '丁未新春 · 岁岁安康',
    sealText: '新春',
    navSealText: '丁未',
    yearLabel: '2027',
    mobileBadge: '丁未新春',
    mobileTitle: '三羊开泰',
    publicGreeting: '丁未新春 · 岁岁安康',
    altLeft: '丁未祥羊绢灯插画',
    altRight: '梅枝盘长结与双羊插画',
  },
}

export function resolveFestivalAssetUrl(
  phase: Exclude<Festival2027Phase, 'off'>,
  theme: string,
  size: 'desktop' | 'mobile',
): string {
  const px = size === 'desktop' ? '896' : '320'
  if (phase === 'yuandan') {
    return `/festival/suisijie-2027/dawn-${px}.avif`
  }
  if (theme === 'dark') {
    return `/festival/suisijie-2027/spring-night-${px}.avif`
  }
  return `/festival/suisijie-2027/spring-${px}.avif`
}
