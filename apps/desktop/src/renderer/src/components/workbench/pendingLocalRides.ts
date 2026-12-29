import type {
  EmbeddedShellContextPendingRide,
  FitUploadState,
  HistoryRecord,
  HistorySummary,
  LocalFitStatus
} from '../../../../shared/contracts'
import type { ActivityResult } from '../../api'

export type PendingLocalRideInput = {
  item: HistorySummary
  uploadState: FitUploadState | null
  fitStatus: LocalFitStatus | null
  detail: HistoryRecord | null
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function finitePositive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function extractLocalRideMetrics(
  item: HistorySummary,
  detail: HistoryRecord | null
): {
  durationSeconds: number | null
  distanceM: number | null
  avgPowerW: number | null
  loadValue: number | null
} {
  let durationSeconds: number | null = null
  let distanceM: number | null = null
  let avgPowerW: number | null = null
  let loadValue: number | null = null

  if (detail?.recordKind === 'complete') {
    const result = detail.result as ActivityResult & Record<string, unknown>
    const rawDuration = finiteNonNegative(result.timing?.effectiveDurationSeconds)
    if (rawDuration !== null) {
      durationSeconds = Math.round(rawDuration)
    }

    const powerAvg = finiteNonNegative(result.telemetry?.power?.average)
    const segFinishPower = finiteNonNegative(result.segmentSummary?.lockedFinish?.avg_power_watts)
    const resolvedPower = powerAvg ?? segFinishPower
    if (resolvedPower !== null) {
      avgPowerW = Math.round(resolvedPower)
    }

    const explicitDistance =
      finitePositive(result.totalDistanceMeters) ??
      finitePositive(result.distanceMeters) ??
      finitePositive((result.telemetry as Record<string, unknown> | undefined)?.distanceMeters)
    if (explicitDistance !== null) {
      distanceM = Math.round(explicitDistance)
    } else if (result.segmentSummary?.completed && finitePositive(item.segment?.distanceMeters) !== null) {
      const laps = Math.max(1, result.segmentSummary.completedEfforts?.length ?? 1)
      distanceM = Math.round(item.segment!.distanceMeters * laps)
    }

    const explicitLoad =
      finitePositive(result.loadValue) ??
      finitePositive(result.estimatedLoad) ??
      finitePositive(result.trainingLoad)
    if (explicitLoad !== null) {
      loadValue = Math.round(explicitLoad)
    } else {
      const ftp = finitePositive(result.initialSetup?.baselineFtpWatts)
      const npOrAvg =
        finitePositive((result.telemetry?.power as Record<string, unknown> | undefined)?.normalized) ??
        finitePositive(resolvedPower)
      if (durationSeconds !== null && durationSeconds > 0 && npOrAvg !== null && ftp !== null) {
        const ifRatio = npOrAvg / ftp
        const estimated = Math.round((durationSeconds / 3600) * ifRatio * ifRatio * 100)
        if (estimated > 0) loadValue = estimated
      }
    }
  }

  if (durationSeconds === null && item.startedAt && item.endedAt) {
    const startMs = Date.parse(item.startedAt)
    const endMs = Date.parse(item.endedAt)
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      durationSeconds = Math.round((endMs - startMs) / 1000)
    }
  }

  return { durationSeconds, distanceM, avgPowerW, loadValue }
}

/**
 * Builds the pending local upload list pushed to the embedded Activities page and host badge.
 * Strict invariants:
 * - Excludes records without an available local `.fit` file (`!fitStatus?.available`), preventing
 *   00:00 interrupted empty records from inflating the pending-upload count or exposing upload CTAs.
 * - Preserves real duration / distance / avg power / load metrics from `HistoryRecord` details.
 */
export function buildPendingLocalRides(
  entries: ReadonlyArray<PendingLocalRideInput>
): EmbeddedShellContextPendingRide[] {
  const pending: EmbeddedShellContextPendingRide[] = []
  for (const { item, uploadState, fitStatus, detail } of entries) {
    if (!fitStatus?.available) continue
    if (
      !uploadState ||
      (uploadState.status !== 'not_uploaded' &&
        uploadState.status !== 'uploading' &&
        uploadState.status !== 'failed')
    ) {
      continue
    }
    const metrics = extractLocalRideMetrics(item, detail)
    pending.push({
      activityId: item.activityId,
      title: item.segment?.name ?? item.workout.name,
      endedAt: item.endedAt,
      durationSeconds: metrics.durationSeconds,
      distanceM: metrics.distanceM,
      avgPowerW: metrics.avgPowerW,
      loadValue: metrics.loadValue,
      isWalFallback: item.recordKind === 'desktop_fallback_incomplete',
      fitAvailable: true,
      uploadStatus:
        uploadState.status === 'uploading'
          ? 'uploading'
          : uploadState.status === 'failed'
            ? 'failed'
            : 'pending',
      uploadError: uploadState.status === 'failed' ? uploadState.message : null
    })
  }
  return pending
}

/**
 * Resolves the authoritative local activity title for Bridge v2 `upload` / `export` actions
 * (prefers `segment.name ?? workout.name` from `HistorySummary`, falling back to pending ride title).
 */
export function resolveLocalRideTitle(
  activityId: string,
  localHistory: ReadonlyArray<HistorySummary>,
  localPendingRides: ReadonlyArray<EmbeddedShellContextPendingRide>
): string | undefined {
  const fromHistory = localHistory.find(item => item.activityId === activityId)
  const historyTitle = (fromHistory?.segment?.name ?? fromHistory?.workout.name)?.trim()
  if (historyTitle) return historyTitle
  const fromPending = localPendingRides.find(item => item.activityId === activityId)?.title?.trim()
  return fromPending || undefined
}
