import React, { useEffect, useState } from 'react'
import { fetchSummary, fetchTimeseries, fetchTopOffers, DashboardSummary, DashboardTimeseries, DashboardTopOffer } from '../../api/merchant/dashboard'
import { useDashboardStore } from '../../stores/dashboard'
import { useAppStore } from '../../stores/appStore'
import ErrorState from '../../components/ui/ErrorState'
import SummaryCards from './dashboard/SummaryCards'
import TrendChart from './dashboard/TrendChart'
import TopProducts from './dashboard/TopProducts'
import TopOffers from './dashboard/TopOffers'
import StatusBreakdown from './dashboard/StatusBreakdown'
import RangeFilter from './dashboard/RangeFilter'
import TrafficPanel from '../../components/TrafficPanel'
import WorkbenchSummary from '../../components/merchant/workbench/WorkbenchSummary'

export default function Dashboard() {
  const { range } = useDashboardStore()

  const [summary, setSummary] = useState<DashboardSummary>()
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [summaryError, setSummaryError] = useState(false)
  const [summaryReloadKey, setSummaryReloadKey] = useState(0)

  const [timeseries, setTimeseries] = useState<DashboardTimeseries>()
  const [timeseriesLoading, setTimeseriesLoading] = useState(true)
  const [timeseriesError, setTimeseriesError] = useState(false)
  const [timeseriesReloadKey, setTimeseriesReloadKey] = useState(0)

  const [topOffers, setTopOffers] = useState<DashboardTopOffer[]>([])
  const [topOffersLoading, setTopOffersLoading] = useState(true)
  const [topOffersError, setTopOffersError] = useState(false)
  const [topOffersReloadKey, setTopOffersReloadKey] = useState(0)

  useEffect(() => {
    let mounted = true
    setSummaryLoading(true)
    setSummaryError(false)
    fetchSummary()
      .then(data => {
        if (mounted) {
          setSummary(data)
          setSummaryError(false)
        }
      })
      .catch(() => {
        if (mounted) setSummaryError(true)
        useAppStore.getState().showToast('加载失败，请稍后重试', 'error')
      })
      .finally(() => {
        if (mounted) setSummaryLoading(false)
      })
    return () => { mounted = false }
  }, [summaryReloadKey])

  useEffect(() => {
    let mounted = true
    setTimeseriesLoading(true)
    setTimeseriesError(false)
    fetchTimeseries(range)
      .then(data => {
        if (mounted) {
          setTimeseries(data)
          setTimeseriesError(false)
        }
      })
      .catch(() => {
        if (mounted) setTimeseriesError(true)
        useAppStore.getState().showToast('加载失败，请稍后重试', 'error')
      })
      .finally(() => {
        if (mounted) setTimeseriesLoading(false)
      })
    return () => { mounted = false }
  }, [range, timeseriesReloadKey])

  useEffect(() => {
    let mounted = true
    setTopOffersLoading(true)
    setTopOffersError(false)
    fetchTopOffers(range)
      .then(data => {
        if (mounted) {
          setTopOffers(data.items)
          setTopOffersError(false)
        }
      })
      .catch(() => {
        if (mounted) setTopOffersError(true)
        useAppStore.getState().showToast('加载失败，请稍后重试', 'error')
      })
      .finally(() => {
        if (mounted) setTopOffersLoading(false)
      })
    return () => { mounted = false }
  }, [range, topOffersReloadKey])

  return (
    <div className="fade-in">
      <h1 className="font-heading text-2xl font-bold text-[var(--color-text)] mb-6">经营数据</h1>

      {/* Loads independently; a workbench failure never blocks these statistics. */}
      <WorkbenchSummary />

      {summaryError && !summary ? (
        <div className="card mb-6">
          <ErrorState
            title="经营概览加载失败"
            description="请检查网络后重试"
            onRetry={() => setSummaryReloadKey((k) => k + 1)}
            testId="merchant-dashboard-summary-error"
          />
        </div>
      ) : (
        <SummaryCards data={summary} loading={summaryLoading} />
      )}

      <div className="flex justify-between items-end mb-2">
        <RangeFilter />
      </div>

      {timeseriesError && !timeseriesLoading ? (
        <div className="card mb-6">
          <ErrorState
            title="趋势与状态分布加载失败"
            description="请检查网络后重试"
            onRetry={() => setTimeseriesReloadKey((k) => k + 1)}
            testId="merchant-dashboard-timeseries-error"
          />
        </div>
      ) : (
        <TrendChart data={timeseries?.points || []} loading={timeseriesLoading} />
      )}
      <TrafficPanel audience="merchant" range={range} />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <TopProducts data={timeseries?.top10 || []} loading={timeseriesLoading} />
        {topOffersError && !topOffersLoading ? (
          <div className="card">
            <ErrorState
              title="热门套餐加载失败"
              description="请检查网络后重试"
              onRetry={() => setTopOffersReloadKey((k) => k + 1)}
              testId="merchant-dashboard-top-offers-error"
            />
          </div>
        ) : (
          <TopOffers data={topOffers} loading={topOffersLoading} />
        )}
        <div className="md:col-span-2">
          <StatusBreakdown data={timeseries?.statusBreakdown} loading={timeseriesLoading} />
        </div>
      </div>
    </div>
  )
}
