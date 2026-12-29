import { object } from './localJson'

export const legacyLoadKey = 'tss'

// Call only after checking the original signed or hashed bytes. Never modify the cache.
export function normalizeLoad(input: unknown): Record<string, unknown> | null {
  const fields = object(input)
  if (!fields || !Object.hasOwn(fields, legacyLoadKey)) return fields
  const { [legacyLoadKey]: load, ...rest } = fields
  if (Object.hasOwn(rest, 'trainingLoad') && rest.trainingLoad !== load) {
    throw new Error('Conflicting workout metrics')
  }
  return { ...rest, trainingLoad: load }
}

export function normalizeWorkout(input: unknown) {
  const workout = object(input)
  return workout ? { ...workout, metrics: normalizeLoad(workout.metrics) } : input
}
