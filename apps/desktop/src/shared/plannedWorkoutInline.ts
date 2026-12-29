import type {
  CatalogWorkout,
  PlannedWorkoutInlineStep,
  PlannedWorkoutInlineTarget,
  PlannedWorkoutItem,
  WorkoutFocus,
  WorkoutKind,
  WorkoutPowerTarget,
  WorkoutStep
} from './contracts'

export const PLANNED_INLINE_WORKOUT_PREFIX = 'planned:'
const DEFAULT_BASELINE_FTP_WATTS = 250

const ZONE_FTP_MIDPOINTS: Readonly<Record<number, number>> = {
  1: 0.5,
  2: 0.65,
  3: 0.83,
  4: 0.98,
  5: 1.13,
  6: 1.35,
  7: 1.6
}

export function plannedInlineWorkoutId(plannedWorkoutId: string): string {
  return `${PLANNED_INLINE_WORKOUT_PREFIX}${plannedWorkoutId}`
}

export function isPlannedInlineWorkoutId(workoutId: string): boolean {
  return workoutId.startsWith(PLANNED_INLINE_WORKOUT_PREFIX)
}

function clampFtpWatts(value?: number | null): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 100 && value <= 500) {
    return Math.round(value)
  }
  return DEFAULT_BASELINE_FTP_WATTS
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0.55
  return Math.round(Math.max(0.2, Math.min(2.5, value)) * 10000) / 10000
}

function toFtpRatio(raw: string, unit: '%FTP' | 'W', ftpWatts: number): number {
  const num = Number(raw)
  if (!Number.isFinite(num) || num <= 0) return 0.55
  return clampRatio(unit === '%FTP' ? num / 100 : num / ftpWatts)
}

function convertInlineTarget(
  target: PlannedWorkoutInlineTarget,
  ftpWatts: number
): WorkoutPowerTarget | null {
  switch (target.type) {
    case 'FREE':
      return null
    case 'FIXED':
      return {
        basis: 'FTP_RATIO',
        shape: 'STEADY',
        value: toFtpRatio(target.value, target.unit, ftpWatts)
      }
    case 'RAMP':
      return {
        basis: 'FTP_RATIO',
        shape: 'RAMP',
        start: toFtpRatio(target.start, target.unit, ftpWatts),
        end: toFtpRatio(target.end, target.unit, ftpWatts)
      }
    case 'RANGE': {
      const minRatio = toFtpRatio(target.min, target.unit, ftpWatts)
      const maxRatio = toFtpRatio(target.max, target.unit, ftpWatts)
      return {
        basis: 'FTP_RATIO',
        shape: 'STEADY',
        value: clampRatio((minRatio + maxRatio) / 2)
      }
    }
    case 'ZONE': {
      const fromRatio = ZONE_FTP_MIDPOINTS[target.from] ?? 0.65
      const toRatio = ZONE_FTP_MIDPOINTS[target.to] ?? fromRatio
      return {
        basis: 'FTP_RATIO',
        shape: 'STEADY',
        value: clampRatio((fromRatio + toRatio) / 2)
      }
    }
  }
}

export function estimatePlannedStepsMetrics(
  steps: ReadonlyArray<PlannedWorkoutInlineStep>,
  baselineFtpWatts = DEFAULT_BASELINE_FTP_WATTS
): { durationSeconds: number; intensityFactor: number; trainingLoad: number } {
  const ftpWatts = clampFtpWatts(baselineFtpWatts)
  let totalSeconds = 0
  let weightedPow4 = 0
  for (const step of steps) {
    const dur = Math.max(1, Math.round(step.durationSeconds))
    const converted = convertInlineTarget(step.target, ftpWatts)
    const meanRatio = converted === null
      ? 0.55
      : converted.shape === 'STEADY'
        ? converted.value
        : (converted.start + converted.end) / 2
    totalSeconds += dur
    weightedPow4 += dur * Math.pow(meanRatio, 4)
  }
  if (totalSeconds <= 0) {
    return { durationSeconds: 0, intensityFactor: 0.55, trainingLoad: 0 }
  }
  const intensityFactor = Math.round(Math.pow(weightedPow4 / totalSeconds, 0.25) * 100) / 100
  const trainingLoad = Math.max(1, Math.round((totalSeconds / 3600) * intensityFactor * intensityFactor * 100))
  return { durationSeconds: totalSeconds, intensityFactor, trainingLoad }
}

function inferFocus(item: PlannedWorkoutItem, intensityFactor: number): WorkoutFocus[] {
  const role = item.trainingPlan?.slotRole
  if (role === 'recovery') return ['RECOVERY']
  if (role === 'endurance') return ['ENDURANCE']
  if (role === 'test') return ['THRESHOLD']
  if (intensityFactor < 0.6) return ['RECOVERY']
  if (intensityFactor < 0.76) return ['ENDURANCE']
  if (intensityFactor < 0.87) return ['TEMPO']
  if (intensityFactor < 0.94) return ['SWEET_SPOT']
  if (intensityFactor < 1.04) return ['THRESHOLD']
  if (intensityFactor < 1.18) return ['VO2_MAX']
  return ['ANAEROBIC']
}

function inferKind(item: PlannedWorkoutItem): WorkoutKind {
  const role = item.trainingPlan?.slotRole
  if (role === 'test') return 'ASSESSMENT'
  if (role === 'technique') return 'TECHNIQUE'
  return 'TRAINING'
}

export function buildInlineCatalogWorkout(
  item: PlannedWorkoutItem,
  baselineFtpWatts = DEFAULT_BASELINE_FTP_WATTS
): CatalogWorkout | null {
  const inline = item.inlineBody
  if (!inline || inline.steps.length === 0) return null
  if (!/^sha256:[a-f0-9]{64}$/.test(inline.contentHash)) return null

  const ftpWatts = clampFtpWatts(baselineFtpWatts)
  const steps: WorkoutStep[] = inline.steps.map(step => {
    const powerTarget = convertInlineTarget(step.target, ftpWatts)
    return {
      id: step.id,
      name: step.name,
      phase: step.phase,
      durationSeconds: Math.max(1, Math.round(step.durationSeconds)),
      powerTarget,
      cadenceTarget: step.cadenceTarget ? { ...step.cadenceTarget } : null,
      controlModePreset: powerTarget === null ? 'FREE_RIDE' : 'ERG',
      cues: (step.cues ?? []).map(cue => ({ offsetSeconds: cue.offsetSeconds, text: cue.text }))
    }
  })

  const computed = estimatePlannedStepsMetrics(inline.steps, ftpWatts)
  const allFree = steps.every(step => step.powerTarget === null)
  const revision =
    typeof item.revision === 'number' && Number.isInteger(item.revision) && item.revision >= 1
      ? item.revision
      : 1
  const trainingLoad =
    typeof item.trainingLoad === 'number' && Number.isFinite(item.trainingLoad) && item.trainingLoad > 0
      ? Math.round(item.trainingLoad)
      : computed.trainingLoad

  return {
    schemaVersion: 1,
    id: plannedInlineWorkoutId(item.id),
    revision,
    contentHash: inline.contentHash,
    name: item.title,
    keyStructure: item.trainingPlan?.priorityTag ?? '自定义结构化课表',
    description: inline.notes ?? item.description ?? '按计划课表步骤执行',
    classification: {
      workoutFocus: inferFocus(item, computed.intensityFactor),
      kind: inferKind(item),
      catalogRank: 999
    },
    provenance: {
      source: 'CLOUD_OFFICIAL',
      sourceId: item.workoutId ?? item.id,
      author: 'CycleStop'
    },
    executionDefaults: {
      baselineFtpWatts: ftpWatts,
      intensityPercent: 100,
      controlMode: allFree ? 'FREE_RIDE' : 'ERG'
    },
    metrics: {
      durationSeconds: computed.durationSeconds,
      stepCount: steps.length,
      trainingLoad,
      intensityFactor: computed.intensityFactor
    },
    steps
  }
}
