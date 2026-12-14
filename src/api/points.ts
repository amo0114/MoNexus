import api from './client'
import type { PointsHistoryItem } from '../components/PointsHistorySheet'

export interface TierResponse {
  tier: 'bronze' | 'silver' | 'gold' | 'platinum'
  label: string
  tone: 'neutral' | 'info' | 'warning' | 'success'
  lifetimeEarnedPoints: number
  bonusBps: number
  thresholds: { silver: number; gold: number; platinum: number }
  nextTier: 'silver' | 'gold' | 'platinum' | null
  nextTierLabel: string | null
  pointsToNextTier: number
}

export interface CheckinLotSummary {
  id: number
  availablePoints: number
  frozenPoints: number
  expiresAt: string | null
  graceApplied: boolean
  createdAt: string
}

export interface WalletBreakdown {
  totalBalance: number
  generalBalance: number
  checkinBalance: number
  frozenBalance: number
  generalFrozen: number
  checkinFrozen: number
  expiringSoonCheckinPoints: number
  nextCheckinExpiresAt: string | null
  checkinDeductMaxBps: number
  checkinPointsTtlDays: number
  checkinLots: CheckinLotSummary[]
}

export async function getMemberTier(): Promise<TierResponse> {
  const res = await api.get<TierResponse>('/points/tier')
  return res.data
}

export async function getPointsHistory(): Promise<PointsHistoryItem[]> {
  const res = await api.get<PointsHistoryItem[]>('/points/history')
  return res.data
}

export async function getWalletBreakdown(): Promise<WalletBreakdown> {
  const res = await api.get<WalletBreakdown>('/points/wallet')
  return res.data
}
