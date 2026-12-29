export type WorkoutPhase = 'WARMUP' | 'WORK' | 'RECOVERY' | 'COOLDOWN'

export type WorkoutPowerTarget =
  | { basis: 'FTP_RATIO'; shape: 'STEADY'; value: number }
  | { basis: 'FTP_RATIO'; shape: 'RAMP'; start: number; end: number }

export type WorkoutStep = {
  id: string
  name: string
  phase: WorkoutPhase
  durationSeconds: number
  powerTarget: WorkoutPowerTarget | null
  cadenceTarget: { minRpm: number; maxRpm: number } | null
  controlModePreset: 'ERG' | 'FREE_RIDE' | null
  cues: Array<{ offsetSeconds: number; text: string }>
}

export type Workout = {
  schemaVersion: number
  id: string
  name: string
  keyStructure: string
  description: string
  metrics: {
    durationSeconds: number
    stepCount: number
    trainingLoad: number
    intensityFactor: number
  }
  steps: WorkoutStep[]
}
