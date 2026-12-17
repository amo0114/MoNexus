import { Skeleton } from '../ui/Skeleton'

export default function ProfileCheckinSkeleton() {
  return (
    <div className="space-y-5" aria-hidden="true">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-2">
          <Skeleton className="h-7 w-32 max-w-full" />
          <Skeleton className="h-3 w-40 max-w-full" />
        </div>
        <Skeleton className="h-10 w-24 shrink-0 rounded-xl" />
      </div>
      <Skeleton className="h-36 w-full rounded-xl" />
      <Skeleton className="h-32 w-full rounded-xl" />
      <Skeleton className="profile-heatmap-stable w-full rounded-xl" />
    </div>
  )
}
