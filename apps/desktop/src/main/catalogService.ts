import { normalizeWorkout } from './WorkoutWire'
import { buildIdentity, productKey } from '../shared/buildIdentity'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { WORKOUT_FOCUSES, WORKOUT_KINDS } from '../shared/contracts'
import { workoutFocusLabels, workoutKindLabels } from '../shared/workoutLabels'
import type {
  BuiltInWorkout,
  CatalogQuery,
  CatalogSource,
  CatalogStatus,
  WorkoutDefinition,
  CatalogWorkout,
  DurationBucket,
  IntensityBucket,
  TrainingLoadBucket,
  WorkoutFocus,
  WorkoutKind,
  WorkoutPowerTarget,
  WorkoutSort,
  WorkoutStep
} from '../shared/contracts'

const TOP_LEVEL_KEYS = [
  'schemaVersion', 'id', 'revision', 'name', 'keyStructure', 'description',
  'classification', 'provenance', 'executionDefaults', 'metrics', 'steps'
]
const STEP_KEYS = [
  'id', 'name', 'phase', 'durationSeconds', 'powerTarget', 'cadenceTarget',
  'controlModePreset', 'cues'
]
const FOCUSES = new Set<WorkoutFocus>(WORKOUT_FOCUSES)
const KINDS = new Set<WorkoutKind>(WORKOUT_KINDS)
const PHASES = new Set(['WARMUP', 'WORK', 'RECOVERY', 'COOLDOWN'])

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`)
  return value as Record<string, unknown>
}

function exactKeys(value: Record<string, unknown>, expected: string[], label: string): void {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new Error(`${label} has unknown or missing fields`)
  }
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be non-empty text`)
  return value
}

function finite(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) throw new Error(`${label} is invalid`)
  return value
}

function positiveInteger(value: unknown, label: string): number {
  const number = finite(value, label, 1)
  if (!Number.isSafeInteger(number)) throw new Error(`${label} must be an integer`)
  return number
}

function nonNegativeInteger(value: unknown, label: string): number {
  const number = finite(value, label)
  if (!Number.isSafeInteger(number)) throw new Error(`${label} must be an integer`)
  return number
}

function parsePowerTarget(value: unknown, mode: unknown, label: string): WorkoutPowerTarget | null {
  if (value === null) {
    if (mode !== 'FREE_RIDE') throw new Error(`${label} without power target must preset FREE_RIDE`)
    return null
  }
  const target = record(value, `${label}.powerTarget`)
  if (target.basis !== 'FTP_RATIO') throw new Error(`${label} must use FTP_RATIO`)
  if (target.shape === 'STEADY') {
    exactKeys(target, ['basis', 'shape', 'value'], `${label}.powerTarget`)
    const ratio = finite(target.value, `${label}.powerTarget.value`, Number.MIN_VALUE)
    if (ratio > 2) throw new Error(`${label}.powerTarget.value exceeds 2`)
    return { basis: 'FTP_RATIO', shape: 'STEADY', value: ratio }
  }
  if (target.shape === 'RAMP') {
    exactKeys(target, ['basis', 'shape', 'start', 'end'], `${label}.powerTarget`)
    const start = finite(target.start, `${label}.powerTarget.start`, Number.MIN_VALUE)
    const end = finite(target.end, `${label}.powerTarget.end`, Number.MIN_VALUE)
    if (start > 2 || end > 2) throw new Error(`${label}.powerTarget ramp exceeds 2`)
    return { basis: 'FTP_RATIO', shape: 'RAMP', start, end }
  }
  throw new Error(`${label}.powerTarget shape is invalid`)
}

function parseStep(value: unknown, index: number): WorkoutStep {
  const step = record(value, `steps[${index}]`)
  exactKeys(step, STEP_KEYS, `steps[${index}]`)
  const id = text(step.id, `steps[${index}].id`)
  const name = text(step.name, `steps[${index}].name`)
  if (typeof step.phase !== 'string' || !PHASES.has(step.phase)) throw new Error(`steps[${index}].phase is invalid`)
  const durationSeconds = finite(step.durationSeconds, `steps[${index}].durationSeconds`, Number.MIN_VALUE)
  const controlModePreset = step.controlModePreset
  if (![null, 'ERG', 'FREE_RIDE'].includes(controlModePreset as null | string)) {
    throw new Error(`steps[${index}].controlModePreset is invalid`)
  }
  const cadence = step.cadenceTarget === null ? null : record(step.cadenceTarget, `steps[${index}].cadenceTarget`)
  if (cadence) {
    exactKeys(cadence, ['minRpm', 'maxRpm'], `steps[${index}].cadenceTarget`)
    positiveInteger(cadence.minRpm, `steps[${index}].cadenceTarget.minRpm`)
    positiveInteger(cadence.maxRpm, `steps[${index}].cadenceTarget.maxRpm`)
    if ((cadence.minRpm as number) > (cadence.maxRpm as number)) throw new Error(`steps[${index}].cadenceTarget is inverted`)
  }
  if (!Array.isArray(step.cues)) throw new Error(`steps[${index}].cues must be an array`)
  const cues = step.cues.map((item, cueIndex) => {
    const cue = record(item, `steps[${index}].cues[${cueIndex}]`)
    exactKeys(cue, ['offsetSeconds', 'text'], `steps[${index}].cues[${cueIndex}]`)
    const offsetSeconds = finite(cue.offsetSeconds, `steps[${index}].cues[${cueIndex}].offsetSeconds`)
    if (offsetSeconds >= durationSeconds) throw new Error(`steps[${index}].cue is outside the step`)
    return { offsetSeconds, text: text(cue.text, `steps[${index}].cues[${cueIndex}].text`) }
  })
  return {
    id,
    name,
    phase: step.phase as WorkoutStep['phase'],
    durationSeconds,
    powerTarget: parsePowerTarget(step.powerTarget, controlModePreset, `steps[${index}]`),
    cadenceTarget: cadence ? { minRpm: cadence.minRpm as number, maxRpm: cadence.maxRpm as number } : null,
    controlModePreset: controlModePreset as WorkoutStep['controlModePreset'],
    cues
  }
}

export function validateBuiltInWorkout(value: unknown): BuiltInWorkout {
  return validateWorkout(normalizeWorkout(value), 'BUILT_IN') as BuiltInWorkout
}

export function validateWorkout(value: unknown, source: CatalogSource): WorkoutDefinition {
  const workout = record(value, 'workout')
  exactKeys(workout, TOP_LEVEL_KEYS, 'workout')
  if (workout.schemaVersion !== 1) throw new Error('workout.schemaVersion must be 1')
  const id = text(workout.id, 'workout.id')
  const revision = positiveInteger(workout.revision, 'workout.revision')
  const classification = record(workout.classification, 'workout.classification')
  exactKeys(classification, ['workoutFocus', 'kind', 'catalogRank'], 'workout.classification')
  if (!Array.isArray(classification.workoutFocus) || !classification.workoutFocus.length
    || new Set(classification.workoutFocus).size !== classification.workoutFocus.length
    || classification.workoutFocus.some((focus) => !FOCUSES.has(focus as WorkoutFocus))) {
    throw new Error('workout.classification.workoutFocus is invalid')
  }
  if (!KINDS.has(classification.kind as WorkoutKind)) throw new Error('workout.classification.kind is invalid')
  const provenance = record(workout.provenance, 'workout.provenance')
  exactKeys(provenance, ['source', 'sourceId', 'author'], 'workout.provenance')
  const author = text(provenance.author, 'workout.provenance.author')
  const sourceId = text(provenance.sourceId, 'workout.provenance.sourceId')
  if (provenance.source !== source || (source === 'BUILT_IN' &&
    (author !== (buildIdentity?.productName ?? 'CycleStop') || sourceId !== `${productKey}:${id}:r${revision}`))) {
    throw new Error('workout.provenance is invalid')
  }
  const defaults = record(workout.executionDefaults, 'workout.executionDefaults')
  exactKeys(defaults, ['baselineFtpWatts', 'intensityPercent', 'controlMode'], 'workout.executionDefaults')
  const baselineFtpWatts = positiveInteger(defaults.baselineFtpWatts, 'workout.executionDefaults.baselineFtpWatts')
  if (baselineFtpWatts < 100 || baselineFtpWatts > 500 || defaults.intensityPercent !== 100
    || (defaults.controlMode !== 'ERG' && defaults.controlMode !== 'FREE_RIDE')) {
    throw new Error('workout.executionDefaults is invalid')
  }
  const metrics = record(workout.metrics, 'workout.metrics')
  exactKeys(metrics, ['durationSeconds', 'stepCount', 'trainingLoad', 'intensityFactor'], 'workout.metrics')
  if (!Array.isArray(workout.steps) || !workout.steps.length) throw new Error('workout.steps is invalid')
  const steps = workout.steps.map(parseStep)
  if (new Set(steps.map((step) => step.id)).size !== steps.length) throw new Error('workout step ids must be unique')
  const durationSeconds = finite(metrics.durationSeconds, 'workout.metrics.durationSeconds')
  const stepCount = positiveInteger(metrics.stepCount, 'workout.metrics.stepCount')
  const trainingLoad = finite(metrics.trainingLoad, 'workout.metrics.trainingLoad')
  const intensityFactor = finite(metrics.intensityFactor, 'workout.metrics.intensityFactor')
  if (durationSeconds !== steps.reduce((sum, step) => sum + step.durationSeconds, 0) || stepCount !== steps.length) {
    throw new Error('workout metrics do not match steps')
  }
  return {
    schemaVersion: 1,
    id,
    revision,
    name: text(workout.name, 'workout.name'),
    keyStructure: text(workout.keyStructure, 'workout.keyStructure'),
    description: text(workout.description, 'workout.description'),
    classification: {
      workoutFocus: [...classification.workoutFocus] as WorkoutFocus[],
      kind: classification.kind as WorkoutKind,
      catalogRank: nonNegativeInteger(classification.catalogRank, 'catalogRank')
    },
    provenance: { source, sourceId, author },
    executionDefaults: {
      baselineFtpWatts,
      intensityPercent: 100,
      controlMode: defaults.controlMode as 'ERG' | 'FREE_RIDE'
    },
    metrics: { durationSeconds, stepCount, trainingLoad, intensityFactor },
    steps
  }
}

export function resolveWorkoutDirectory(options: {
  isPackaged: boolean
  appPath: string
  resourcesPath: string
}): string {
  return options.isPackaged
    ? resolve(options.resourcesPath, 'workouts')
    : resolve(options.appPath, 'resources/workouts')
}

function intensityBucket(intensityFactor: number): IntensityBucket {
  if (intensityFactor < 0.65) return 'EASY'
  if (intensityFactor < 0.80) return 'MODERATE'
  if (intensityFactor < 0.90) return 'HARD'
  return 'VERY_HARD'
}

function loadBucket(trainingLoad: number): TrainingLoadBucket {
  if (trainingLoad < 35) return 'LIGHT'
  if (trainingLoad <= 60) return 'MEDIUM'
  if (trainingLoad <= 90) return 'HEAVY'
  return 'EPIC'
}

export function durationBucket(seconds: number): DurationBucket {
  return seconds <= 1800 ? 'LE_30' : seconds <= 2700 ? 'M31_45' :
    seconds <= 3600 ? 'M46_60' : seconds <= 5400 ? 'M61_90' : 'GT_90'
}

const sorters: Record<Exclude<WorkoutSort, 'DEFAULT' | 'NAME_ASC' | 'NAME_DESC'>, (a: CatalogWorkout, b: CatalogWorkout) => number> = {
  DURATION_ASC: (a, b) => a.metrics.durationSeconds - b.metrics.durationSeconds,
  DURATION_DESC: (a, b) => b.metrics.durationSeconds - a.metrics.durationSeconds,
  INTENSITY_ASC: (a, b) => a.metrics.intensityFactor - b.metrics.intensityFactor,
  INTENSITY_DESC: (a, b) => b.metrics.intensityFactor - a.metrics.intensityFactor,
  LOAD_ASC: (a, b) => a.metrics.trainingLoad - b.metrics.trainingLoad,
  LOAD_DESC: (a, b) => b.metrics.trainingLoad - a.metrics.trainingLoad
}

const DEMO_ERG_WORKOUT_RAW = {
  schemaVersion: 1,
  id: 'demo-erg-basics',
  revision: 1,
  name: '基础 ERG 示范训练',
  keyStructure: '3m 热身 + 6m 稳态有氧 + 3m 放松',
  description: '原创合成示范 ERG 课程，不依赖官方课程库，离线即可体验目标功率控阻、强度调节与本地 FIT 落盘。',
  classification: {
    workoutFocus: ['ENDURANCE'],
    kind: 'TRAINING',
    catalogRank: 1
  },
  provenance: {
    source: 'BUILT_IN',
    sourceId: 'cyclestop-cyclekit:demo-erg-basics:r1',
    author: 'CycleStop'
  },
  executionDefaults: {
    baselineFtpWatts: 200,
    intensityPercent: 100,
    controlMode: 'ERG'
  },
  metrics: {
    durationSeconds: 720,
    stepCount: 3,
    trainingLoad: 10,
    intensityFactor: 0.67
  },
  steps: [
    {
      id: 'demo-erg-warmup',
      name: '轻松热身',
      phase: 'WARMUP',
      durationSeconds: 180,
      powerTarget: { basis: 'FTP_RATIO', shape: 'RAMP', start: 0.5, end: 0.65 },
      cadenceTarget: { minRpm: 80, maxRpm: 90 },
      controlModePreset: 'ERG',
      cues: [{ offsetSeconds: 0, text: '保持均匀踏频，完成基础热身。' }]
    },
    {
      id: 'demo-erg-steady',
      name: '稳态有氧巡航',
      phase: 'WORK',
      durationSeconds: 360,
      powerTarget: { basis: 'FTP_RATIO', shape: 'STEADY', value: 0.75 },
      cadenceTarget: { minRpm: 85, maxRpm: 95 },
      controlModePreset: 'ERG',
      cues: [{ offsetSeconds: 0, text: '进入目标功率稳态段，可尝试微调强度或切换自由骑行。' }]
    },
    {
      id: 'demo-erg-cooldown',
      name: '放松恢复',
      phase: 'COOLDOWN',
      durationSeconds: 180,
      powerTarget: { basis: 'FTP_RATIO', shape: 'RAMP', start: 0.6, end: 0.45 },
      cadenceTarget: { minRpm: 75, maxRpm: 85 },
      controlModePreset: 'ERG',
      cues: [{ offsetSeconds: 0, text: '逐步降低阻力，平缓结束训练。' }]
    }
  ]
} as const

export class CatalogService {
  private cloud: { workouts: CatalogWorkout[]; sortKeys: ReadonlyMap<string, string>; catalogVersion: string; syncedAt: string } | null = null

  private constructor(private readonly builtIns: CatalogWorkout[]) {}
  private get workouts() { return this.cloud?.workouts ?? this.builtIns }

  static empty(): CatalogService {
    return new CatalogService([])
  }

  /**
   * Minimal original synthetic ERG workout catalog for `demo` / public mode when
   * official curated `resources/workouts/` assets are absent.
   */
  static demoDefault(): CatalogService {
    const workout = validateBuiltInWorkout(DEMO_ERG_WORKOUT_RAW)
    const canonicalBytes = Buffer.from(JSON.stringify(DEMO_ERG_WORKOUT_RAW), 'utf8')
    const contentHash = `sha256:${createHash('sha256').update(canonicalBytes).digest('hex')}`
    return new CatalogService([{ ...workout, contentHash }])
  }

  activeMetadata(): Pick<CatalogStatus, 'source' | 'catalogVersion' | 'syncedAt' | 'workoutCount'> {
    return { source: this.cloud ? 'CLOUD_OFFICIAL' : 'BUILT_IN',
      catalogVersion: this.cloud?.catalogVersion ?? 'built-in-v1',
      syncedAt: this.cloud?.syncedAt ?? null, workoutCount: this.workouts.length }
  }

  activateVerifiedOfficial(workouts: CatalogWorkout[], sortKeys: ReadonlyMap<string, string>, catalogVersion: string, syncedAt: string) {
    this.cloud = { workouts, sortKeys, catalogVersion, syncedAt }
  }

  static async load(directory: string): Promise<CatalogService> {
    const names = (await readdir(directory)).filter((name) => name.endsWith('.json')).sort()
    if (names.length !== 7) throw new Error(`built-in catalog requires exactly 7 workouts; found ${names.length}`)
    const workouts = await Promise.all(names.map(async (name) => {
      const bytes = await readFile(join(directory, name))
      let value: unknown
      try { value = JSON.parse(bytes.toString('utf8')) } catch (error) {
        throw new Error(`${name}: invalid JSON: ${error}`)
      }
      const workout = validateBuiltInWorkout(value)
      return { ...workout, contentHash: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
    }))
    if (new Set(workouts.map((workout) => workout.id)).size !== workouts.length) {
      throw new Error('built-in catalog workout ids must be unique')
    }
    return new CatalogService(workouts)
  }

  query(query: CatalogQuery): CatalogWorkout[] {
    const tokens = query.search.toLocaleLowerCase('zh-CN').split(/\s+/).filter(Boolean)
    const result = this.workouts.filter((workout) => {
      const { classification, metrics, executionDefaults } = workout
      const searchable = tokens.length ? [
        workout.name, workout.keyStructure, workout.description,
        ...classification.workoutFocus.map(focus => workoutFocusLabels[focus]),
        workoutKindLabels[classification.kind],
        `${Math.round(metrics.durationSeconds / 60)}分钟`,
        executionDefaults.controlMode
      ].join(' ').toLocaleLowerCase('zh-CN') : ''
      return tokens.every(token => searchable.includes(token))
        && (!query.workoutFocus || workout.classification.workoutFocus.includes(query.workoutFocus))
        && (!query.durationBucket || durationBucket(workout.metrics.durationSeconds) === query.durationBucket)
        && (!query.kind || classification.kind === query.kind)
        && (!query.intensityBucket || intensityBucket(metrics.intensityFactor) === query.intensityBucket)
        && (!query.loadBucket || loadBucket(metrics.trainingLoad) === query.loadBucket)
        && (!query.controlMode || executionDefaults.controlMode === query.controlMode)
    })
    const nameKey = (workout: CatalogWorkout) => this.cloud?.sortKeys.get(workout.id) ?? workout.name
    const byName = (a: CatalogWorkout, b: CatalogWorkout) => nameKey(a).localeCompare(nameKey(b), 'zh-CN')
    const sorter = query.sort === 'DEFAULT' ? (a: CatalogWorkout, b: CatalogWorkout) => a.classification.catalogRank - b.classification.catalogRank
      : query.sort === 'NAME_ASC' ? byName : query.sort === 'NAME_DESC' ? (a: CatalogWorkout, b: CatalogWorkout) => byName(b, a)
        : sorters[query.sort]
    const sorted = [...result].sort((a, b) => sorter(a, b) || byName(a, b) || a.id.localeCompare(b.id))
    return structuredClone(sorted)
  }

  get(id: string): CatalogWorkout | null {
    const workout = this.workouts.find((item) => item.id === id)
    return workout ? structuredClone(workout) : null
  }
}
