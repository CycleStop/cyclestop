import { validateProfile } from '../shared/sceneWeather'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { CanonicalWorldDefinition } from '../shared/worldContracts'
import { arrayKeys, canonicalize, exact, finite, hashResource, idPattern, integer, text } from './canonicalRouteResource'

function validateWorldLandmarks(value: unknown): number {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    !Object.prototype.propertyIsEnumerable.call(value, 'totalWorldMeters')
  ) {
    throw new Error('Invalid world landmarks')
  }
  const total = integer((value as Record<string, unknown>).totalWorldMeters, 'world landmark totalWorldMeters', 5)
  if (total % 5 !== 0) throw new Error('Invalid world landmark totalWorldMeters alignment')
  for (const [key, marker] of Object.entries(value)) {
    if (integer(marker, `world landmark ${key}`, 0, total) % 5 !== 0) {
      throw new Error(`Invalid world landmark ${key} alignment`)
    }
  }
  return total
}

export function validateWorld(value: unknown): CanonicalWorldDefinition {
  const world = exact(
    value,
    ['schemaVersion', 'id', 'revision', 'name', 'geoAnchor', 'landmarks', 'profileGrid', 'contentHash'],
    'world'
  )
  const id = text(world.id, 'world id')
  if (world.schemaVersion !== 1 || !idPattern.test(id)) throw new Error('Invalid world identity')
  integer(world.revision, 'world revision', 1)
  text(world.name, 'world name')
  const geo = exact(world.geoAnchor, ['originLatDeg', 'originLonDeg', 'originAltitudeMeters'], 'geoAnchor')
  finite(geo.originLatDeg, 'originLatDeg', -85, 85)
  finite(geo.originLonDeg, 'originLonDeg', -180, 180)
  finite(geo.originAltitudeMeters, 'originAltitudeMeters')

  const total = validateWorldLandmarks(world.landmarks)

  const grid = exact(world.profileGrid, ['stepMeters', 'pointCount', ...arrayKeys], 'world grid')
  const count = integer(grid.pointCount, 'world pointCount', 2)
  if (grid.stepMeters !== 5 || (count - 1) * 5 !== total) throw new Error('Invalid world grid')
  for (const key of arrayKeys) {
    const array = grid[key]
    if (!Array.isArray(array) || array.length !== count) throw new Error(`Invalid world ${key} length`)
    const limit = key === 'gradePercent' ? 25 : key === 'curvature' ? 0.125 : Infinity
    for (const n of array) finite(n, key, -limit, limit)
  }
  if (import.meta.env.CYCLESTOP_PACK_MODE === 'official') {
    validateProfile(value as CanonicalWorldDefinition)
  }
  const { contentHash, ...payload } = world
  if (contentHash !== hashResource(payload)) throw new Error('World contentHash mismatch')
  return value as CanonicalWorldDefinition
}

export function resolveWorldDirectory(options: { isPackaged: boolean; appPath: string; resourcesPath: string }): string {
  return options.isPackaged ? resolve(options.resourcesPath, 'worlds') : resolve(options.appPath, 'resources/worlds')
}

export class WorldCatalogService {
  constructor(private readonly directory: string) {}

  async get(worldId: string): Promise<CanonicalWorldDefinition> {
    if (!idPattern.test(worldId)) throw new Error('Invalid world id')
    const bytes = await readFile(join(this.directory, worldId + '.json'))
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    const world = validateWorld(value)
    if (world.id !== worldId) throw new Error('World file does not match requested id')
    if (!bytes.equals(Buffer.from(canonicalize(value), 'utf8'))) throw new Error('Not canonical JCS')
    return world
  }
}
