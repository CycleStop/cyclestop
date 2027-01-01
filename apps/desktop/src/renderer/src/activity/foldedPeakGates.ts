import * as T from 'three'
import { getGateArt, type GateArtKind, type GateArtSlot } from './gateArtProvider'
import type {
  GateFrameBasis,
  GatePhase,
  GateQualityTier,
  ResolvedWorkoutGateVisual,
  ScheduledSegmentGate,
  WorkoutGateOutput
} from './gateScheduler'
import { computeGateBasis, isSegmentGateVisible } from './gateScheduler'
import type { SceneRoute } from './routeModel'

// ---------------------------------------------------------------------------
// 1. Authoritative Budgets & Dimensional Constants (Folded Peak spec §1, §5)
// ---------------------------------------------------------------------------

export const FOLDED_PEAK_DIMENSIONS = Object.freeze({
  standardRoadWidth: 7.0,
  start: Object.freeze({ width: 10.92, topY: 4.10, clearanceY: 3.26, zMin: -0.55, zMax: 0.58, footX: 4.52 }),
  split: Object.freeze({ width: 9.44, topY: 3.90, clearanceY: 3.36, zMin: -0.34, zMax: 0.32, footX: 4.24 }),
  finish: Object.freeze({ width: 10.94, topY: 4.10, clearanceY: 3.22, zMin: -0.55, zMax: 0.58, footX: 4.52 }),
  workout: Object.freeze({ width: 10.00, topY: 3.94, clearanceY: 3.36, zMin: -0.16, zMax: 0.24, footX: 4.225 })
})

export type GateBudgetSpec = Readonly<{
  maxTrisStart: number
  maxTrisSplit: number
  maxTrisFinish: number
  maxTrisWorkout: number
  maxTrisLayer: number
  maxDrawCalls: number
  atlasWidth: number
  atlasHeight: number
  useFadeTexture: boolean
  maxTextureBytes: number
}>

export const GATE_TIER_BUDGETS: Readonly<Record<GateQualityTier, GateBudgetSpec>> = Object.freeze({
  high: Object.freeze({
    maxTrisStart: 520,
    maxTrisSplit: 260,
    maxTrisFinish: 640,
    maxTrisWorkout: 220,
    maxTrisLayer: 960,
    maxDrawCalls: 2,
    atlasWidth: 1024,
    atlasHeight: 512,
    useFadeTexture: true,
    maxTextureBytes: Math.round(2.73 * 1024 * 1024)
  }),
  standard: Object.freeze({
    maxTrisStart: 320,
    maxTrisSplit: 156,
    maxTrisFinish: 400,
    maxTrisWorkout: 144,
    maxTrisLayer: 560,
    maxDrawCalls: 2,
    atlasWidth: 1024,
    atlasHeight: 256,
    useFadeTexture: true,
    maxTextureBytes: Math.round(1.40 * 1024 * 1024)
  }),
  low: Object.freeze({
    maxTrisStart: 176,
    maxTrisSplit: 80,
    maxTrisFinish: 208,
    maxTrisWorkout: 72,
    maxTrisLayer: 280,
    maxDrawCalls: 1,
    atlasWidth: 512,
    atlasHeight: 256,
    useFadeTexture: false,
    maxTextureBytes: Math.round(0.67 * 1024 * 1024)
  }),
  webgpu_compat: Object.freeze({
    maxTrisStart: 120,
    maxTrisSplit: 60,
    maxTrisFinish: 144,
    maxTrisWorkout: 56,
    maxTrisLayer: 200,
    maxDrawCalls: 1,
    atlasWidth: 512,
    atlasHeight: 256,
    useFadeTexture: false,
    maxTextureBytes: Math.round(0.67 * 1024 * 1024)
  })
})

export const GATE_COLORS = Object.freeze({
  shell: '#F6F5F0',
  shellShade: '#D7DAD5',
  carbon: '#0F1218',
  carbonLight: '#28303B',
  carbonMid: '#1C222B',
  finRed: '#E03A2D',
  finRedDark: '#A5271B',
  gold: '#FFE39A',
  bootTrim: '#59626A',
  barrierTop: '#AEB4AD'
})

// ---------------------------------------------------------------------------
// 2. Indexed Geometry Batcher (Hard-Edge Normals + Baked Vertex Shading)
// ---------------------------------------------------------------------------

type Vec2 = readonly [number, number]
type UVRect = Readonly<{ u0: number; v0: number; u1: number; v1: number }>

const WHITE_UV: UVRect = Object.freeze({ u0: 0.004, v0: 0.96, u1: 0.02, v1: 0.992 })

const _tmpColor = new T.Color()

function hexToRgb(hex: string, shade = 1): [number, number, number] {
  _tmpColor.set(hex)
  return [
    Math.min(1, _tmpColor.r * shade),
    Math.min(1, _tmpColor.g * shade),
    Math.min(1, _tmpColor.b * shade)
  ]
}

/**
 * Simple ear-clipping triangulator for 2D simple polygons (CCW or CW).
 * Returns index triples forming CCW triangles in XY.
 */
export function triangulatePolygon2D(pts: readonly Vec2[]): number[] {
  const n = pts.length
  if (n < 3) return []
  if (n === 3) return [0, 1, 2]

  let area2 = 0
  for (let i = 0; i < n; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % n]
    area2 += a[0] * b[1] - b[0] * a[1]
  }
  const indices = area2 >= 0
    ? Array.from({ length: n }, (_, i) => i)
    : Array.from({ length: n }, (_, i) => n - 1 - i)

  const out: number[] = []
  let guard = 0
  while (indices.length > 3 && guard < n * n) {
    guard++
    let clipped = false
    for (let i = 0; i < indices.length; i++) {
      const prev = indices[(i - 1 + indices.length) % indices.length]
      const curr = indices[i]
      const next = indices[(i + 1) % indices.length]
      const a = pts[prev], b = pts[curr], c = pts[next]
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
      if (cross <= 1e-9) continue
      let inside = false
      for (let j = 0; j < indices.length; j++) {
        const idx = indices[j]
        if (idx === prev || idx === curr || idx === next) continue
        if (pointInTri2D(pts[idx], a, b, c)) {
          inside = true
          break
        }
      }
      if (!inside) {
        out.push(prev, curr, next)
        indices.splice(i, 1)
        clipped = true
        break
      }
    }
    if (!clipped) break
  }
  if (indices.length === 3) {
    out.push(indices[0], indices[1], indices[2])
  } else if (indices.length > 3) {
    for (let i = 1; i < indices.length - 1; i++) {
      out.push(indices[0], indices[i], indices[i + 1])
    }
  }
  return out
}

function pointInTri2D(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  const c1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
  const c2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0])
  const c3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0])
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9
}

export class IndexedMeshBuilder {
  readonly positions: number[] = []
  readonly normals: number[] = []
  readonly uvs: number[] = []
  readonly colors: number[] = []
  readonly indices: number[] = []
  private vertexCount = 0

  get triangleCount(): number {
    return this.indices.length / 3
  }

  private pushVertex(
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    u: number, v: number,
    r: number, g: number, b: number
  ): number {
    this.positions.push(x, y, z)
    this.normals.push(nx, ny, nz)
    this.uvs.push(u, v)
    this.colors.push(r, g, b)
    return this.vertexCount++
  }

  /**
   * Adds a quad in spec coordinates (x right, y up, z along travel) mapped to Three.js (x, y, -z).
   * Vertices p0->p1->p2->p3 should be CCW when viewed from the front normal side.
   */
  addQuad3D(
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    p3: readonly [number, number, number],
    hexOrColors: string | readonly [string, string, string, string],
    uv: UVRect = WHITE_UV,
    shade = 1,
    basis?: GateFrameBasis,
    flipV = false
  ): void {
    const q0 = transformSpecPoint(p0, basis)
    const q1 = transformSpecPoint(p1, basis)
    const q2 = transformSpecPoint(p2, basis)
    const q3 = transformSpecPoint(p3, basis)
    const ux = q1[0] - q0[0], uy = q1[1] - q0[1], uz = q1[2] - q0[2]
    const vx = q2[0] - q0[0], vy = q2[1] - q0[1], vz = q2[2] - q0[2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const nl = Math.hypot(nx, ny, nz) || 1
    nx /= nl; ny /= nl; nz /= nl

    const c0 = hexToRgb(typeof hexOrColors === 'string' ? hexOrColors : hexOrColors[0], shade)
    const c1 = hexToRgb(typeof hexOrColors === 'string' ? hexOrColors : hexOrColors[1], shade)
    const c2 = hexToRgb(typeof hexOrColors === 'string' ? hexOrColors : hexOrColors[2], shade)
    const c3 = hexToRgb(typeof hexOrColors === 'string' ? hexOrColors : hexOrColors[3], shade)

    const vLo = flipV ? uv.v1 : uv.v0
    const vHi = flipV ? uv.v0 : uv.v1
    const i0 = this.pushVertex(q0[0], q0[1], q0[2], nx, ny, nz, uv.u0, vLo, c0[0], c0[1], c0[2])
    const i1 = this.pushVertex(q1[0], q1[1], q1[2], nx, ny, nz, uv.u1, vLo, c1[0], c1[1], c1[2])
    const i2 = this.pushVertex(q2[0], q2[1], q2[2], nx, ny, nz, uv.u1, vHi, c2[0], c2[1], c2[2])
    const i3 = this.pushVertex(q3[0], q3[1], q3[2], nx, ny, nz, uv.u0, vHi, c3[0], c3[1], c3[2])
    this.indices.push(i0, i1, i2, i0, i2, i3)
  }

  /**
   * Extrudes a 2D XY polygon between spec Z planes `zFrontSpec` (<) and `zRearSpec` (>).
   * Spec coordinates map to Three.js via (x, y, -z), so `zFrontSpec` faces oncoming riders (+Z_3js).
   */
  addExtrusion(
    loopXY: readonly Vec2[],
    zFrontSpec: number,
    zRearSpec: number,
    hex: string,
    options?: {
      basis?: GateFrameBasis
      includeSides?: boolean
      includeBack?: boolean
      uv?: UVRect
    }
  ): void {
    const n = loopXY.length
    if (n < 3) return
    const tris = triangulatePolygon2D(loopXY)
    if (tris.length === 0) return
    const basis = options?.basis
    const uv = options?.uv ?? WHITE_UV
    const includeSides = options?.includeSides ?? true
    const includeBack = options?.includeBack ?? true
    const uMid = (uv.u0 + uv.u1) * 0.5
    const vMid = (uv.v0 + uv.v1) * 0.5

    // Front face (at zFrontSpec -> higher z in 3JS, facing oncoming rider)
    const frontC = hexToRgb(hex, 1.0)
    const fn = transformSpecDir([0, 0, -1], basis)
    const frontBase = this.vertexCount
    for (let i = 0; i < n; i++) {
      const p = transformSpecPoint([loopXY[i][0], loopXY[i][1], zFrontSpec], basis)
      this.pushVertex(p[0], p[1], p[2], fn[0], fn[1], fn[2], uMid, vMid, frontC[0], frontC[1], frontC[2])
    }
    for (let i = 0; i < tris.length; i += 3) {
      this.indices.push(frontBase + tris[i], frontBase + tris[i + 1], frontBase + tris[i + 2])
    }

    // Back face (at zRearSpec -> lower z in 3JS, reverse winding)
    if (includeBack) {
      const backC = hexToRgb(hex, 0.80)
      const bn = transformSpecDir([0, 0, 1], basis)
      const backBase = this.vertexCount
      for (let i = 0; i < n; i++) {
        const p = transformSpecPoint([loopXY[i][0], loopXY[i][1], zRearSpec], basis)
        this.pushVertex(p[0], p[1], p[2], bn[0], bn[1], bn[2], uMid, vMid, backC[0], backC[1], backC[2])
      }
      for (let i = 0; i < tris.length; i += 3) {
        this.indices.push(backBase + tris[i], backBase + tris[i + 2], backBase + tris[i + 1])
      }
    }

    // Side quads with hard-edge normals and directional baked shading
    if (includeSides) {
      let area2 = 0
      for (let i = 0; i < n; i++) {
        const a = loopXY[i], b = loopXY[(i + 1) % n]
        area2 += a[0] * b[1] - b[0] * a[1]
      }
      const ccwLoop = area2 >= 0 ? loopXY : [...loopXY].reverse()
      for (let i = 0; i < n; i++) {
        const a = ccwLoop[i]
        const b = ccwLoop[(i + 1) % n]
        const dx = b[0] - a[0]
        const dy = b[1] - a[1]
        if (Math.hypot(dx, dy) < 1e-5) continue
        // Outward normal in XY for CCW polygon is (dy, -dx)
        const shade = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 1.04 : 0.66) : 0.82
        this.addQuad3D(
          [a[0], a[1], zFrontSpec],
          [a[0], a[1], zRearSpec],
          [b[0], b[1], zRearSpec],
          [b[0], b[1], zFrontSpec],
          hex,
          uv,
          shade,
          basis
        )
      }
    }
  }

  /**
   * Adds a flat front-facing or back-facing graphic plane (FrontSide non-mirrored typography).
   */
  addGraphicPlane(
    cx: number, cy: number, zSpec: number,
    width: number, height: number,
    uv: UVRect,
    backFacing: boolean,
    basis?: GateFrameBasis,
    tintHex = '#FFFFFF'
  ): void {
    const hw = width * 0.5
    const hh = height * 0.5
    if (!backFacing) {
      // Facing oncoming rider: left = cx - hw, right = cx + hw
      this.addQuad3D(
        [cx - hw, cy - hh, zSpec],
        [cx + hw, cy - hh, zSpec],
        [cx + hw, cy + hh, zSpec],
        [cx - hw, cy + hh, zSpec],
        tintHex,
        uv,
        1,
        basis
      )
    } else {
      // Facing backward (+Z travel): viewer looks from +Z toward -Z, so viewer's left is cx + hw!
      this.addQuad3D(
        [cx + hw, cy - hh, zSpec],
        [cx - hw, cy - hh, zSpec],
        [cx - hw, cy + hh, zSpec],
        [cx + hw, cy + hh, zSpec],
        tintHex,
        uv,
        1,
        basis
      )
    }
  }

  toBufferGeometry(): T.BufferGeometry {
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    geo.setAttribute('normal', new T.Float32BufferAttribute(this.normals, 3))
    geo.setAttribute('uv', new T.Float32BufferAttribute(this.uvs, 2))
    geo.setAttribute('color', new T.Float32BufferAttribute(this.colors, 3))
    geo.setIndex(this.indices)
    geo.computeBoundingSphere()
    return geo
  }
}

function transformSpecPoint(
  p: readonly [number, number, number],
  basis?: GateFrameBasis
): readonly [number, number, number] {
  if (!basis) return [p[0], p[1], -p[2]]
  const [x, y, z] = p
  return [
    basis.position[0] + x * basis.right[0] + y * basis.up[0] + z * basis.forward[0],
    basis.position[1] + x * basis.right[1] + y * basis.up[1] + z * basis.forward[1],
    basis.position[2] + x * basis.right[2] + y * basis.up[2] + z * basis.forward[2]
  ]
}

function transformSpecDir(
  d: readonly [number, number, number],
  basis?: GateFrameBasis
): readonly [number, number, number] {
  if (!basis) return [d[0], d[1], -d[2]]
  // Note: input dir is in Three.js local space where (0,0,-1) = front = -forward, (0,0,1) = back = +forward
  const [x, y, z] = d
  return [
    x * basis.right[0] + y * basis.up[0] + z * basis.forward[0],
    x * basis.right[1] + y * basis.up[1] + z * basis.forward[1],
    x * basis.right[2] + y * basis.up[2] + z * basis.forward[2]
  ]
}

function reflectXY(pts: readonly Vec2[], dir: 1 | -1): Vec2[] {
  return dir === 1 ? pts.map(([x, y]) => [x, y] as const) : pts.map(([x, y]) => [-x, y] as const)
}

function shiftShoulderXY(pts: readonly Vec2[], dir: 1 | -1, halfWidthDelta: number): Vec2[] {
  return pts.map(([x, y]) => [dir * (x + halfWidthDelta), y] as const)
}

// ---------------------------------------------------------------------------
// 3. Shared Pre-Baked 64x256 RGBA8 Fade Ramp & Shared Typography Atlas (§5)
// ---------------------------------------------------------------------------

/**
 * Generates the spec-mandated 64x256 RGBA8 white fade ramp (64 KiB, no mipmaps):
 * Longitudinal alpha stops at t = 0 / 0.08 / 0.28 / 0.62 / 1 -> 0.97 / 0.80 / 0.40 / 0.10 / 0.
 * Row y=0..7 stores solid alpha = 0.91 for the dark workout cartridge backing.
 */
export function createSharedFadeRampTexture(): T.DataTexture {
  const w = 64
  const h = 256
  const data = new Uint8Array(w * h * 4)
  const stops: readonly [number, number][] = [
    [0.00, 0.97],
    [0.08, 0.80],
    [0.28, 0.40],
    [0.62, 0.10],
    [1.00, 0.00]
  ]
  const sampleAlpha = (t: number): number => {
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, a0] = stops[i]
      const [t1, a1] = stops[i + 1]
      if (t >= t0 && t <= t1) {
        const u = (t - t0) / Math.max(1e-6, t1 - t0)
        // Smoothstep interpolation between spec knots
        const s = u * u * (3 - 2 * u)
        return a0 + (a1 - a0) * s
      }
    }
    return 0
  }

  for (let y = 0; y < h; y++) {
    // v=0 (bottom rows 0..7) -> fixed 0.91 cartridge alpha row; v=0.04..1 -> fade ramp
    const alpha = y < 8 ? 0.91 : sampleAlpha((y - 8) / (h - 9))
    const aByte = Math.max(0, Math.min(255, Math.round(alpha * 255)))
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4
      data[idx] = 255
      data[idx + 1] = 255
      data[idx + 2] = 255
      data[idx + 3] = aByte
    }
  }
  const tex = new T.DataTexture(data, w, h, T.RGBAFormat, T.UnsignedByteType)
  tex.wrapS = T.ClampToEdgeWrapping
  tex.wrapT = T.ClampToEdgeWrapping
  tex.minFilter = T.LinearFilter
  tex.magFilter = T.LinearFilter
  tex.generateMipmaps = false
  tex.colorSpace = T.NoColorSpace
  tex.needsUpdate = true
  return tex
}

const FADE_RAMP_UV: UVRect = Object.freeze({ u0: 0.1, v0: 0.04, u1: 0.9, v1: 0.99 })
const FADE_CARTRIDGE_UV: UVRect = Object.freeze({ u0: 0.1, v0: 0.005, u1: 0.9, v1: 0.025 })

export type GateAtlasRegions = Readonly<{
  white: UVRect
  startTitle: UVRect
  finishTitle: UVRect
  startBrandLeft: UVRect
  startBrandBack: UVRect
  finishBrandLeft: UVRect
  finishBrandRight: UVRect
  finishBrandBack: UVRect
  chevronRed: UVRect
  checker4: UVRect
  checker3: UVRect
  uciFinishStrip: UVRect
  splitLabel: UVRect
  workoutLabel: UVRect
}>

export type GateAtlasHandle = {
  texture: T.CanvasTexture
  regions: GateAtlasRegions
  width: number
  height: number
  setSplitLabel(label: string): void
  setWorkoutLabel(visual: ResolvedWorkoutGateVisual): void
  dispose(): void
}

function drawGenericSlashMotif(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number
): void {
  if (
    typeof ctx.save !== 'function' ||
    typeof ctx.beginPath !== 'function' ||
    typeof ctx.moveTo !== 'function'
  ) {
    ctx.fillStyle = GATE_COLORS.carbon
    ctx.fillRect(x, y + h * 0.25, w * 0.72, h * 0.5)
    ctx.fillStyle = GATE_COLORS.finRed
    ctx.fillRect(x + w * 0.78, y + h * 0.25, w * 0.20, h * 0.5)
    return
  }
  ctx.save()
  ctx.translate(x + w * 0.5, y + h * 0.5)
  const sx = w / 100
  const sy = h / 24
  ctx.scale(sx, sy)
  ctx.fillStyle = GATE_COLORS.carbon
  ctx.beginPath()
  ctx.moveTo(-46, 8); ctx.lineTo(-40, -8); ctx.lineTo(-31, -8); ctx.lineTo(-37, 8); ctx.closePath()
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(-28, 8); ctx.lineTo(-21, -8); ctx.lineTo(30, -8); ctx.lineTo(23, 8); ctx.closePath()
  ctx.fill()
  ctx.fillStyle = GATE_COLORS.finRed
  ctx.beginPath()
  ctx.moveTo(28, 8); ctx.lineTo(35, -8); ctx.lineTo(45, -8); ctx.lineTo(38, 8); ctx.closePath()
  ctx.fill()
  ctx.restore()
}

function drawBrandSlot(
  ctx: CanvasRenderingContext2D,
  kind: GateArtKind,
  slot: GateArtSlot,
  x: number, y: number, w: number, h: number,
  bgHex: string
): void {
  ctx.fillStyle = bgHex
  ctx.fillRect(x, y, w, h)
  const padX = Math.max(4, Math.round(w * 0.04))
  const padY = Math.max(3, Math.round(h * 0.08))
  const innerW = Math.max(8, w - padX * 2)
  const innerH = Math.max(8, h - padY * 2)
  const art = getGateArt(kind, slot, { width: innerW, height: innerH })
  if (art && typeof ctx.drawImage === 'function') {
    ctx.drawImage(art, x + padX, y + padY, innerW, innerH)
  } else {
    drawGenericSlashMotif(ctx, x + padX, y + padY, innerW, innerH)
  }
}

function drawChecker(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number,
  cols: number, rows: number
): void {
  const cw = w / cols
  const ch = h / rows
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? GATE_COLORS.shell : GATE_COLORS.carbon
      ctx.fillRect(x + c * cw, y + r * ch, cw + 0.5, ch + 0.5)
    }
  }
}

function drawPhaseSymbol(
  ctx: CanvasRenderingContext2D,
  phase: GatePhase,
  cx: number, cy: number, size: number,
  color: string
): void {
  if (
    typeof ctx.save !== 'function' ||
    typeof ctx.beginPath !== 'function' ||
    typeof ctx.stroke !== 'function'
  ) {
    ctx.fillStyle = color
    ctx.fillRect(cx - size * 0.35, cy - size * 0.35, size * 0.7, size * 0.7)
    return
  }
  ctx.save()
  ctx.translate(cx, cy)
  const k = size / 40
  ctx.scale(k, k)
  ctx.strokeStyle = color
  ctx.lineWidth = 4.6
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  if (phase === 'warmup') {
    ctx.moveTo(-17, 12); ctx.lineTo(-7, 12)
    ctx.moveTo(-5, 2); ctx.lineTo(5, 2)
    ctx.moveTo(7, -8); ctx.lineTo(17, -8)
  } else if (phase === 'work') {
    ctx.moveTo(-14, 13); ctx.lineTo(0, 0); ctx.lineTo(14, 13)
    ctx.moveTo(-14, -1); ctx.lineTo(0, -14); ctx.lineTo(14, -1)
  } else if (phase === 'recovery') {
    ctx.moveTo(-14, -13); ctx.lineTo(0, 0); ctx.lineTo(14, -13)
    ctx.moveTo(-14, 1); ctx.lineTo(0, 14); ctx.lineTo(14, 1)
  } else if (phase === 'free') {
    if (typeof ctx.arc === 'function') ctx.arc(0, 0, 14, 0.48, Math.PI * 2 - 0.48, false)
  } else if (phase === 'cooldown') {
    ctx.moveTo(-17, -8); ctx.lineTo(-7, -8)
    ctx.moveTo(-5, 2); ctx.lineTo(5, 2)
    ctx.moveTo(7, 12); ctx.lineTo(17, 12)
  } else if (phase === 'complete') {
    ctx.moveTo(-6, -14); ctx.lineTo(-15, -14); ctx.lineTo(-15, 14); ctx.lineTo(-6, 14)
    ctx.moveTo(6, -14); ctx.lineTo(15, -14); ctx.lineTo(15, 14); ctx.lineTo(6, 14)
  } else {
    ctx.moveTo(-12, 0); ctx.lineTo(12, 0)
  }
  ctx.stroke()
  ctx.restore()
}

export function createGateAtlas(tier: GateQualityTier): GateAtlasHandle {
  const budget = GATE_TIER_BUDGETS[tier]
  const W = budget.atlasWidth
  const H = budget.atlasHeight
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const px = (nx: number) => Math.round(nx * W)
  const py = (ny: number) => Math.round(ny * H)
  const bleed = 4

  // Note: CanvasTexture flipY is true by default -> canvas top (y=0) maps to v=1, bottom (y=H) to v=0!
  const rectToUV = (x: number, y: number, w: number, h: number): UVRect => ({
    u0: (x + bleed * 0.5) / W,
    u1: (x + w - bleed * 0.5) / W,
    v0: 1 - (y + h - bleed * 0.5) / H,
    v1: 1 - (y + bleed * 0.5) / H
  })

  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, W, H)

  // Row 0 (top 25%): solid white corner + START title + FINISH title
  const whiteBox = { x: 0, y: 0, w: Math.max(16, px(0.03)), h: Math.max(16, py(0.06)) }
  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(whiteBox.x, whiteBox.y, whiteBox.w, whiteBox.h)

  const startBox = { x: px(0.04), y: py(0.02), w: px(0.45), h: py(0.20) }
  ctx.fillStyle = GATE_COLORS.shell
  ctx.fillRect(startBox.x, startBox.y, startBox.w, startBox.h)
  ctx.fillStyle = GATE_COLORS.carbon
  ctx.font = `900 ${Math.round(startBox.h * 0.72)}px system-ui, "Helvetica Neue", Arial, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('START', startBox.x + startBox.w * 0.5, startBox.y + startBox.h * 0.53, startBox.w * 0.90)

  const finishBox = { x: px(0.51), y: py(0.02), w: px(0.47), h: py(0.20) }
  ctx.fillStyle = GATE_COLORS.carbon
  ctx.fillRect(finishBox.x, finishBox.y, finishBox.w, finishBox.h)
  ctx.fillStyle = GATE_COLORS.shell
  ctx.font = `900 ${Math.round(finishBox.h * 0.72)}px system-ui, "Helvetica Neue", Arial, sans-serif`
  ctx.fillText('FINISH', finishBox.x + finishBox.w * 0.5, finishBox.y + finishBox.h * 0.53, finishBox.w * 0.90)

  // Row 1 (24%..46%): Brand lockup slots (START left, START back, FINISH left/right, FINISH back)
  const startBrandLeftBox = { x: px(0.02), y: py(0.25), w: px(0.30), h: py(0.18) }
  const finishBrandLeftBox = { x: px(0.34), y: py(0.25), w: px(0.30), h: py(0.18) }
  const finishBrandRightBox = { x: px(0.66), y: py(0.25), w: px(0.32), h: py(0.18) }
  drawBrandSlot(ctx, 'start', 'front.left', startBrandLeftBox.x, startBrandLeftBox.y, startBrandLeftBox.w, startBrandLeftBox.h, GATE_COLORS.shell)
  drawBrandSlot(ctx, 'finish', 'front.left', finishBrandLeftBox.x, finishBrandLeftBox.y, finishBrandLeftBox.w, finishBrandLeftBox.h, GATE_COLORS.shell)
  drawBrandSlot(ctx, 'finish', 'front.right', finishBrandRightBox.x, finishBrandRightBox.y, finishBrandRightBox.w, finishBrandRightBox.h, GATE_COLORS.shell)

  // Row 2 (46%..68%): Back brand slots + chevrons + checkers
  const startBrandBackBox = { x: px(0.02), y: py(0.47), w: px(0.28), h: py(0.18) }
  const finishBrandBackBox = { x: px(0.32), y: py(0.47), w: px(0.28), h: py(0.18) }
  drawBrandSlot(ctx, 'start', 'back.center', startBrandBackBox.x, startBrandBackBox.y, startBrandBackBox.w, startBrandBackBox.h, GATE_COLORS.shell)
  drawBrandSlot(ctx, 'finish', 'back.center', finishBrandBackBox.x, finishBrandBackBox.y, finishBrandBackBox.w, finishBrandBackBox.h, GATE_COLORS.shell)

  const chevronBox = { x: px(0.62), y: py(0.47), w: px(0.14), h: py(0.18) }
  ctx.fillStyle = GATE_COLORS.shell
  ctx.fillRect(chevronBox.x, chevronBox.y, chevronBox.w, chevronBox.h)
  ctx.fillStyle = GATE_COLORS.finRed
  const chX = chevronBox.x, chY = chevronBox.y, chW = chevronBox.w, chH = chevronBox.h
  if (typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function') {
    for (const offset of [0.16, 0.48]) {
      ctx.beginPath()
      ctx.moveTo(chX + chW * offset, chY + chH * 0.86)
      ctx.lineTo(chX + chW * (offset + 0.24), chY + chH * 0.14)
      ctx.lineTo(chX + chW * (offset + 0.40), chY + chH * 0.14)
      ctx.lineTo(chX + chW * (offset + 0.16), chY + chH * 0.86)
      ctx.closePath()
      ctx.fill()
    }
  } else {
    ctx.fillRect(chX + chW * 0.2, chY + chH * 0.2, chW * 0.22, chH * 0.6)
    ctx.fillRect(chX + chW * 0.56, chY + chH * 0.2, chW * 0.22, chH * 0.6)
  }

  const checker4Box = { x: px(0.78), y: py(0.47), w: px(0.09), h: py(0.18) }
  const checker3Box = { x: px(0.89), y: py(0.47), w: px(0.09), h: py(0.18) }
  drawChecker(ctx, checker4Box.x, checker4Box.y, checker4Box.w, checker4Box.h, 4, 4)
  drawChecker(ctx, checker3Box.x, checker3Box.y, checker3Box.w, checker3Box.h, 3, 3)

  // Row 3 (69%..98%): UCI finish ground strip (left) + SPLIT dynamic label (middle) + WORKOUT dynamic label (right)
  const uciBox = { x: px(0.02), y: py(0.70), w: px(0.32), h: py(0.26) }
  ctx.fillStyle = GATE_COLORS.shell
  ctx.fillRect(uciBox.x, uciBox.y, uciBox.w, uciBox.h)
  // UCI finish strip: 2 checker rows top, 0.04 gap, 0.34 white, 0.04 carbon center, 0.34 white, 0.04 gap, 2 checker rows bottom
  const checkerBandH = Math.round(uciBox.h * 0.24)
  drawChecker(ctx, uciBox.x, uciBox.y, uciBox.w, checkerBandH, 32, 2)
  drawChecker(ctx, uciBox.x, uciBox.y + uciBox.h - checkerBandH, uciBox.w, checkerBandH, 32, 2)
  ctx.fillStyle = GATE_COLORS.carbon
  ctx.fillRect(uciBox.x, uciBox.y + Math.round(uciBox.h * 0.48), uciBox.w, Math.max(2, Math.round(uciBox.h * 0.04)))

  const splitBox = { x: px(0.36), y: py(0.70), w: px(0.16), h: py(0.26) }
  const workoutBox = { x: px(0.54), y: py(0.70), w: px(0.44), h: py(0.26) }

  let lastSplit = ''
  let lastWorkoutKey = ''

  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.magFilter = T.LinearFilter
  texture.generateMipmaps = true

  function setSplitLabel(label: string) {
    if (label === lastSplit) return
    lastSplit = label
    ctx.fillStyle = GATE_COLORS.carbon
    ctx.fillRect(splitBox.x, splitBox.y, splitBox.w, splitBox.h)
    ctx.fillStyle = GATE_COLORS.gold
    ctx.font = `900 ${Math.round(splitBox.h * 0.70)}px system-ui, "Helvetica Neue", Arial, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, splitBox.x + splitBox.w * 0.5, splitBox.y + splitBox.h * 0.53, splitBox.w * 0.86)
    texture.needsUpdate = true
  }

  function setWorkoutLabel(visual: ResolvedWorkoutGateVisual) {
    const key = `${visual.phase}:${visual.label}:${visual.color}`
    if (key === lastWorkoutKey) return
    lastWorkoutKey = key
    ctx.fillStyle = GATE_COLORS.carbon
    ctx.fillRect(workoutBox.x, workoutBox.y, workoutBox.w, workoutBox.h)
    const iconSize = Math.round(workoutBox.h * 0.54)
    const padX = Math.round(workoutBox.w * 0.07)
    const iconCx = workoutBox.x + padX + iconSize * 0.55
    const cy = workoutBox.y + workoutBox.h * 0.52
    drawPhaseSymbol(ctx, visual.phase, iconCx, cy, iconSize, visual.color)

    const textLeft = iconCx + iconSize * 0.75
    const maxTextW = workoutBox.x + workoutBox.w - padX - textLeft
    ctx.fillStyle = GATE_COLORS.shell
    ctx.font = `900 ${Math.round(workoutBox.h * 0.58)}px system-ui, "Helvetica Neue", Arial, sans-serif`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(visual.label, textLeft, cy, Math.max(20, maxTextW))
    texture.needsUpdate = true
  }

  setSplitLabel('S2')
  setWorkoutLabel({
    zoneId: 'Z2',
    color: '#2B90D9',
    endColor: '#2B90D9',
    isRamp: false,
    phase: 'work',
    label: 'Z2 ENDURANCE'
  })

  const regions: GateAtlasRegions = Object.freeze({
    white: WHITE_UV,
    startTitle: rectToUV(startBox.x, startBox.y, startBox.w, startBox.h),
    finishTitle: rectToUV(finishBox.x, finishBox.y, finishBox.w, finishBox.h),
    startBrandLeft: rectToUV(startBrandLeftBox.x, startBrandLeftBox.y, startBrandLeftBox.w, startBrandLeftBox.h),
    startBrandBack: rectToUV(startBrandBackBox.x, startBrandBackBox.y, startBrandBackBox.w, startBrandBackBox.h),
    finishBrandLeft: rectToUV(finishBrandLeftBox.x, finishBrandLeftBox.y, finishBrandLeftBox.w, finishBrandLeftBox.h),
    finishBrandRight: rectToUV(finishBrandRightBox.x, finishBrandRightBox.y, finishBrandRightBox.w, finishBrandRightBox.h),
    finishBrandBack: rectToUV(finishBrandBackBox.x, finishBrandBackBox.y, finishBrandBackBox.w, finishBrandBackBox.h),
    chevronRed: rectToUV(chevronBox.x, chevronBox.y, chevronBox.w, chevronBox.h),
    checker4: rectToUV(checker4Box.x, checker4Box.y, checker4Box.w, checker4Box.h),
    checker3: rectToUV(checker3Box.x, checker3Box.y, checker3Box.w, checker3Box.h),
    uciFinishStrip: rectToUV(uciBox.x, uciBox.y, uciBox.w, uciBox.h),
    splitLabel: rectToUV(splitBox.x, splitBox.y, splitBox.w, splitBox.h),
    workoutLabel: rectToUV(workoutBox.x, workoutBox.y, workoutBox.w, workoutBox.h)
  })

  return {
    texture,
    regions,
    width: W,
    height: H,
    setSplitLabel,
    setWorkoutLabel,
    dispose() {
      texture.dispose()
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Four-Gate Folded Peak Geometry Builders (Exact §1, §2, §3 Coordinates)
// ---------------------------------------------------------------------------

export function appendStartGateGeometry(
  structOut: IndexedMeshBuilder,
  gfxOut: IndexedMeshBuilder,
  regions: GateAtlasRegions,
  tier: GateQualityTier,
  basis?: GateFrameBasis,
  anchorDropM = 0.26
): void {
  const halfDelta = Math.max(0, ((basis?.widthMeters ?? 7.0) - 7.0) * 0.5)
  const full = tier === 'high'
  const std = tier === 'standard'
  const low = tier === 'low' || tier === 'webgpu_compat'
  const includeSides = full
  const includePrimarySides = full || std
  const includeBack = tier !== 'webgpu_compat'

  // Rear black wing (top Y = 4.10, skylight slit = 0.15)
  const rw = 5.46 + halfDelta
  structOut.addExtrusion(
    [[-rw, 4.10], [-rw + 0.34, 3.79], [rw - 0.34, 3.79], [rw, 4.10]],
    0.32, 0.58, GATE_COLORS.carbon, { basis, includeSides, includeBack }
  )

  // Shoulders (dual open ribs with 8.4 deg inward taper, ZERO pillar waist badges!)
  for (const d of [-1, 1] as const) {
    // Inner white shell
    structOut.addExtrusion(
      shiftShoulderXY(
        low
          ? [[4.08, 0.53], [4.46, 0.53], [4.13, 2.74], [4.14, 3.73], [3.72, 2.97]]
          : [[4.08, 0.53], [4.46, 0.53], [4.13, 2.74], [4.67, 3.46], [4.14, 3.73], [3.72, 2.97]],
        d, halfDelta
      ),
      -0.41, -0.15, GATE_COLORS.shell, { basis, includeSides: includePrimarySides, includeBack }
    )
    // Continuous thin red line on START white shell ONLY (zero square patches!)
    const sx0 = d * (4.16 + halfDelta), sx1 = d * (4.205 + halfDelta)
    const sx2 = d * (3.888 + halfDelta), sx3 = d * (3.843 + halfDelta)
    gfxOut.addQuad3D(
      d === 1 ? [sx0, 0.72, -0.415] : [sx1, 0.72, -0.415],
      d === 1 ? [sx1, 0.72, -0.415] : [sx0, 0.72, -0.415],
      d === 1 ? [sx2, 2.87, -0.415] : [sx3, 2.87, -0.415],
      d === 1 ? [sx3, 2.87, -0.415] : [sx2, 2.87, -0.415],
      GATE_COLORS.finRed, WHITE_UV, 1, basis
    )
    // Outer rear dark rib (reverse flare creating open Folded Peak aperture)
    structOut.addExtrusion(
      shiftShoulderXY([[4.47, 0.35], [4.86, 0.35], [5.13, 3.70], [4.74, 3.68]], d, halfDelta),
      0.13, 0.58, GATE_COLORS.carbon, { basis, includeSides, includeBack }
    )
    if (full || std) {
      // Dark inner core rib + twin clamp brackets
      structOut.addExtrusion(
        shiftShoulderXY([[4.17, 0.35], [4.68, 0.35], [4.20, 2.72], [3.79, 2.89]], d, halfDelta),
        -0.18, 0.24, GATE_COLORS.carbonMid, { basis, includeSides: full, includeBack: false }
      )
      structOut.addExtrusion(
        reflectXY([[1.04, 3.64], [1.21, 3.64], [1.45, 3.97], [1.28, 3.97]], d),
        -0.18, 0.45, GATE_COLORS.carbon, { basis, includeSides: full, includeBack: false }
      )
    }
    // Protective crash boot + vertical gravity anchor extending into terrain
    const footMinY = -Math.max(0.26, anchorDropM)
    structOut.addExtrusion(
      shiftShoulderXY(
        low
          ? [[4.03, footMinY], [5.01, footMinY], [4.87, 0.72], [4.09, 0.72]]
          : [[4.03, footMinY], [5.01, footMinY], [5.01, 0.31], [4.87, 0.72], [4.09, 0.72], [4.03, 0.39]],
        d, halfDelta
      ),
      -0.64, 0.64, GATE_COLORS.carbon, { basis, includeSides, includeBack }
    )
    // Red boot horizontal stripe (NO square badge)
    gfxOut.addQuad3D(
      d === 1 ? [4.08 + halfDelta, 0.44, -0.644] : [-(4.95 + halfDelta), 0.44, -0.644],
      d === 1 ? [4.95 + halfDelta, 0.44, -0.644] : [-(4.08 + halfDelta), 0.44, -0.644],
      d === 1 ? [4.91 + halfDelta, 0.57, -0.644] : [-(4.10 + halfDelta), 0.57, -0.644],
      d === 1 ? [4.10 + halfDelta, 0.57, -0.644] : [-(4.91 + halfDelta), 0.57, -0.644],
      GATE_COLORS.finRed, WHITE_UV, 1, basis
    )
    // Twin forward-raking staggered red slash blades (high/std: 2 per side; low/compat: 1 per side)
    const bladeIndices = low ? [0] : [0, 1]
    for (const i of bladeIndices) {
      const bx = 4.00 + i * 0.34
      structOut.addExtrusion(
        shiftShoulderXY([[bx, 3.04], [bx + 0.18, 3.04], [bx + 0.76, 3.82], [bx + 0.56, 3.82]], d, halfDelta),
        -0.55 + i * 0.075, -0.26, GATE_COLORS.finRed, { basis, includeSides, includeBack }
      )
    }
  }

  // Front fascia (bone white, top 3.82, center clearance 3.26)
  const fw = 5.27 + halfDelta
  structOut.addExtrusion(
    [
      [-fw, 3.82], [fw, 3.82], [fw - 0.55, 3.24], [3.60 + halfDelta, 3.36],
      [1.82, 3.36], [1.53, 3.26], [-1.53, 3.26], [-1.82, 3.36],
      [-(3.60 + halfDelta), 3.36], [-(fw - 0.55), 3.24]
    ],
    -0.38, 0.04, GATE_COLORS.shell, { basis, includeSides: includePrimarySides, includeBack }
  )
  // Front & back typography + brand lockup (left shoulder ONLY on front; center on back)
  gfxOut.addGraphicPlane(0, 3.59, -0.391, 2.25, 0.42, regions.startTitle, false, basis)
  gfxOut.addGraphicPlane(-2.75 - halfDelta * 0.5, 3.59, -0.390, 1.65, 0.367, regions.startBrandLeft, false, basis)
  gfxOut.addGraphicPlane(2.76 + halfDelta * 0.5, 3.58, -0.390, 1.35, 0.38, regions.chevronRed, false, basis)
  if (includeBack) {
    gfxOut.addGraphicPlane(0, 3.57, 0.050, 1.72, 0.38, regions.startBrandBack, true, basis)
  }

  // Ground markings (+0.012m lifted above road surface)
  const gw = 3.50 + halfDelta
  const grade = basis?.grade ?? 0
  const roadY = (z: number) => 0.012 + z * grade
  // 0.20 m bone-white start line
  gfxOut.addQuad3D(
    [-gw, roadY(-0.10), -0.10], [gw, roadY(-0.10), -0.10],
    [gw, roadY(0.10), 0.10], [-gw, roadY(0.10), 0.10],
    GATE_COLORS.shell, WHITE_UV, 1, basis
  )
  if (full || std) {
    // 3 staggered start grid boxes
    const rows = full ? 3 : 2
    for (const d of [-1, 1] as const) {
      for (let i = 0; i < rows; i++) {
        const z = -1.35 - i * 1.42
        const x0 = d === 1 ? 0.83 : -2.62
        const x1 = d === 1 ? 2.62 : -0.83
        gfxOut.addQuad3D(
          [x0, roadY(z), z], [x1, roadY(z), z],
          [x1, roadY(z + 0.07), z + 0.07], [x0, roadY(z + 0.07), z + 0.07],
          GATE_COLORS.shell, WHITE_UV, 1, basis
        )
      }
    }
    // Flat-foot barriers (3/side on high, 2/side on std) + 1 short feather flag/side (high)
    appendChuteAccessories(structOut, gfxOut, false, full ? 3 : 2, full ? 1 : 0, halfDelta, basis)
  }
}

export function appendSplitGateGeometry(
  structOut: IndexedMeshBuilder,
  gfxOut: IndexedMeshBuilder,
  regions: GateAtlasRegions,
  tier: GateQualityTier,
  basis?: GateFrameBasis,
  mirror = false,
  anchorDropM = 0.26
): void {
  const halfDelta = Math.max(0, ((basis?.widthMeters ?? 7.0) - 7.0) * 0.5)
  const dir: 1 | -1 = mirror ? -1 : 1
  const full = tier === 'high'
  const low = tier === 'low' || tier === 'webgpu_compat'
  const includeSides = full
  const includeBack = tier !== 'webgpu_compat'
  const footMinY = -Math.max(0.26, anchorDropM)

  // Right (or mirrored left) main cantilever mast
  structOut.addExtrusion(
    shiftShoulderXY([[4.05, 0.38], [4.46, 0.38], [4.72, 3.86], [4.36, 3.90]], dir, halfDelta),
    0.02, 0.32, GATE_COLORS.carbon, { basis, includeSides, includeBack }
  )
  structOut.addExtrusion(
    shiftShoulderXY([[4.03, 0.38], [4.22, 0.38], [3.96, 3.24], [4.06, 3.74], [3.72, 3.42]], dir, halfDelta),
    -0.24, 0.10, GATE_COLORS.shell, { basis, includeSides, includeBack }
  )
  // Opposite low repeater column (2.08m high)
  structOut.addExtrusion(
    shiftShoulderXY([[4.06, 0.34], [4.38, 0.34], [4.32, 2.08], [4.06, 1.90]], -dir as 1 | -1, halfDelta),
    -0.18, 0.18, GATE_COLORS.carbon, { basis, includeSides, includeBack }
  )
  // Cantilever upper carbon wing (top Y = 3.90)
  structOut.addExtrusion(
    reflectXY([[-1.43, 3.69], [4.28 + halfDelta, 3.47], [4.90 + halfDelta, 3.90], [-1.11, 3.90]], dir),
    0.04, 0.32, GATE_COLORS.carbon, { basis, includeSides, includeBack }
  )
  if (!low) {
    // White lower cantilever return
    structOut.addExtrusion(
      reflectXY([[1.00, 3.45], [3.98 + halfDelta, 3.29], [4.32 + halfDelta, 3.59], [1.16, 3.60]], dir),
      -0.16, 0.02, GATE_COLORS.shell, { basis, includeSides: full, includeBack: false }
    )
    // Twin shoulder red fins tucked on main shoulder
    for (const i of full ? [0, 1] : [0]) {
      structOut.addExtrusion(
        shiftShoulderXY([[3.64 + i * 0.25, 3.32], [3.79 + i * 0.25, 3.32], [4.14 + i * 0.25, 3.82], [3.99 + i * 0.25, 3.82]], dir, halfDelta),
        -0.34, -0.15, GATE_COLORS.finRed, { basis, includeSides: full, includeBack: false }
      )
    }
  }
  // Center warm-gold timing box (Y = 3.36..3.86)
  structOut.addExtrusion(
    [[-0.91, 3.36], [0.80, 3.36], [1.03, 3.86], [-0.68, 3.86]],
    -0.26, 0.13, GATE_COLORS.carbon, { basis, includeSides, includeBack }
  )
  gfxOut.addQuad3D(
    [-0.91, 3.36, -0.268], [0.80, 3.36, -0.268],
    [0.82, 3.40, -0.268], [-0.89, 3.40, -0.268],
    GATE_COLORS.gold, WHITE_UV, 1, basis
  )
  gfxOut.addGraphicPlane(0.04, 3.61, -0.270, 0.76, 0.35, regions.splitLabel, false, basis)
  if (includeBack) {
    gfxOut.addGraphicPlane(0.04, 3.61, 0.328, 0.76, 0.35, regions.splitLabel, true, basis)
  }

  // Feet & directly printed column-face S2/S3 repeater (NO hanging square plate!)
  for (const d of [-1, 1] as const) {
    structOut.addExtrusion(
      shiftShoulderXY([[3.94, footMinY], [4.54, footMinY], [4.54, 0.31], [4.40, 0.72], [4.00, 0.72], [3.94, 0.39]], d, halfDelta),
      -0.39, 0.39, GATE_COLORS.carbon, { basis, includeSides, includeBack }
    )
    if (!low) {
      structOut.addExtrusion(
        shiftShoulderXY([[4.06, 0.48], [4.38, 0.48], [4.41, 1.70], [4.28, 1.97], [4.06, 1.82]], d, halfDelta),
        -0.255, 0.15, GATE_COLORS.carbonMid, { basis, includeSides: full, includeBack: false }
      )
    }
    gfxOut.addGraphicPlane(d * (4.18 + halfDelta), 1.55, -0.262, 0.33, 0.22, regions.splitLabel, false, basis)
  }

  // Ground line: 0.10m bone-white center + 0.04m carbon hairlines at +/- 0.15m
  const gw = 3.50 + halfDelta
  const grade = basis?.grade ?? 0
  const roadY = (z: number) => 0.012 + z * grade
  gfxOut.addQuad3D(
    [-gw, roadY(-0.05), -0.05], [gw, roadY(-0.05), -0.05],
    [gw, roadY(0.05), 0.05], [-gw, roadY(0.05), 0.05],
    GATE_COLORS.shell, WHITE_UV, 1, basis
  )
  if (!low) {
    for (const z0 of [-0.17, 0.13]) {
      gfxOut.addQuad3D(
        [-gw, roadY(z0), z0], [gw, roadY(z0), z0],
        [gw, roadY(z0 + 0.04), z0 + 0.04], [-gw, roadY(z0 + 0.04), z0 + 0.04],
        GATE_COLORS.carbon, WHITE_UV, 1, basis
      )
    }
  }
}

export function appendFinishGateGeometry(
  structOut: IndexedMeshBuilder,
  gfxOut: IndexedMeshBuilder,
  regions: GateAtlasRegions,
  tier: GateQualityTier,
  basis?: GateFrameBasis,
  anchorDropM = 0.26
): void {
  const halfDelta = Math.max(0, ((basis?.widthMeters ?? 7.0) - 7.0) * 0.5)
  const full = tier === 'high'
  const std = tier === 'standard'
  const low = tier === 'low' || tier === 'webgpu_compat'
  const includeSides = full
  const includePrimarySides = full || std
  const includeBack = tier !== 'webgpu_compat'
  const footMinY = -Math.max(0.26, anchorDropM)

  // Rear bone-white wing (top Y = 4.10, central skylight slit = 0.13)
  const rw = 5.46 + halfDelta
  structOut.addExtrusion(
    [[-rw, 4.10], [-rw + 0.34, 3.79], [rw - 0.34, 3.79], [rw, 4.10]],
    0.32, 0.58, GATE_COLORS.shell, { basis, includeSides, includeBack }
  )

  // Shoulders: clean solid bone-white inner shell (ZERO badges/stripes!), RED outer flare rib, GOLD boot strip
  for (const d of [-1, 1] as const) {
    structOut.addExtrusion(
      shiftShoulderXY(
        low
          ? [[4.08, 0.53], [4.46, 0.53], [4.13, 2.74], [4.14, 3.73], [3.72, 2.97]]
          : [[4.08, 0.53], [4.46, 0.53], [4.13, 2.74], [4.67, 3.46], [4.14, 3.73], [3.72, 2.97]],
        d, halfDelta
      ),
      -0.41, -0.15, GATE_COLORS.shell, { basis, includeSides: includePrimarySides, includeBack }
    )
    // Red outer flared rib (signature FINISH cue)
    structOut.addExtrusion(
      shiftShoulderXY([[4.51, 0.54], [4.72, 0.55], [5.18, 3.56], [4.94, 3.50]], d, halfDelta),
      -0.10, 0.12, GATE_COLORS.finRed, { basis, includeSides, includeBack }
    )
    // Rear dark structural rib
    structOut.addExtrusion(
      shiftShoulderXY([[4.47, 0.35], [4.86, 0.35], [5.13, 3.70], [4.74, 3.68]], d, halfDelta),
      0.13, 0.58, GATE_COLORS.carbon, { basis, includeSides, includeBack }
    )
    if (full || std) {
      structOut.addExtrusion(
        reflectXY([[1.04, 3.64], [1.21, 3.64], [1.45, 3.97], [1.28, 3.97]], d),
        -0.18, 0.45, GATE_COLORS.carbon, { basis, includeSides: full, includeBack: false }
      )
    }
    // Crash boot + vertical anchor + warm gold boot bar (NO square badge)
    structOut.addExtrusion(
      shiftShoulderXY(
        low
          ? [[4.03, footMinY], [5.01, footMinY], [4.87, 0.72], [4.09, 0.72]]
          : [[4.03, footMinY], [5.01, footMinY], [5.01, 0.31], [4.87, 0.72], [4.09, 0.72], [4.03, 0.39]],
        d, halfDelta
      ),
      -0.64, 0.64, GATE_COLORS.carbon, { basis, includeSides, includeBack }
    )
    gfxOut.addQuad3D(
      d === 1 ? [4.08 + halfDelta, 0.44, -0.644] : [-(4.95 + halfDelta), 0.44, -0.644],
      d === 1 ? [4.95 + halfDelta, 0.44, -0.644] : [-(4.08 + halfDelta), 0.44, -0.644],
      d === 1 ? [4.91 + halfDelta, 0.57, -0.644] : [-(4.10 + halfDelta), 0.57, -0.644],
      d === 1 ? [4.10 + halfDelta, 0.57, -0.644] : [-(4.91 + halfDelta), 0.57, -0.644],
      GATE_COLORS.gold, WHITE_UV, 1, basis
    )
    // Left & right bone-white front wings (X 1.67..5.47, top 3.79)
    structOut.addExtrusion(
      reflectXY(
        [[1.67, 3.53], [2.12, 3.24], [3.56 + halfDelta, 3.24], [4.77 + halfDelta, 3.21], [5.47 + halfDelta, 3.79], [1.85, 3.69]],
        d
      ),
      -0.36, 0.13, GATE_COLORS.shell, { basis, includeSides: includePrimarySides, includeBack }
    )
    // Twin shoulder horizontal lockups (1.36 x 0.302 m) + outer shoulder checkers
    gfxOut.addGraphicPlane(
      d * (2.87 + halfDelta * 0.5), 3.475, -0.370, 1.36, 0.302,
      d === -1 ? regions.finishBrandLeft : regions.finishBrandRight, false, basis
    )
    gfxOut.addGraphicPlane(d * (3.95 + halfDelta), 3.34, -0.406, 0.35, 0.35, regions.checker4, false, basis)
    // Twin red slash blades
    for (const i of low ? [0] : [0, 1]) {
      const bx = 4.00 + i * 0.34
      structOut.addExtrusion(
        shiftShoulderXY([[bx, 3.04], [bx + 0.18, 3.04], [bx + 0.76, 3.82], [bx + 0.56, 3.82]], d, halfDelta),
        -0.55 + i * 0.075, -0.26, GATE_COLORS.finRed, { basis, includeSides, includeBack }
      )
    }
  }

  // Underhung matte-carbon timing cartridge (Y = 3.22..3.84, Z = -0.42..+0.22, ZERO fake stopwatch!)
  structOut.addExtrusion(
    [[-1.89, 3.84], [1.89, 3.84], [1.69, 3.31], [1.50, 3.22], [-1.50, 3.22], [-1.69, 3.31]],
    -0.42, 0.22, GATE_COLORS.carbon, { basis, includeSides, includeBack }
  )
  // 0.03 m warm gold lower trim
  gfxOut.addQuad3D(
    [-1.57, 3.26, -0.430], [1.57, 3.26, -0.430],
    [1.57, 3.29, -0.430], [-1.57, 3.29, -0.430],
    GATE_COLORS.gold, WHITE_UV, 1, basis
  )
  // Front FINISH typography + 3x3 flanking checkers
  gfxOut.addGraphicPlane(0, 3.535, -0.432, 2.15, 0.35, regions.finishTitle, false, basis)
  for (const d of [-1, 1] as const) {
    gfxOut.addGraphicPlane(d * 1.43, 3.54, -0.432, 0.28, 0.28, regions.checker3, false, basis)
  }
  // Back centered brand lockup + 3x3 flanking checkers
  if (includeBack) {
    gfxOut.addGraphicPlane(0, 3.535, 0.230, 1.65, 0.36, regions.finishBrandBack, true, basis)
    for (const d of [-1, 1] as const) {
      gfxOut.addGraphicPlane(d * 1.43, 3.54, 0.230, 0.28, 0.28, regions.checker3, true, basis)
    }
  }

  // Ground UCI road sprint finish line (Z -0.80..+0.80, single merged UV strip)
  const gw = 3.50 + halfDelta
  const grade = basis?.grade ?? 0
  const roadY = (z: number) => 0.012 + z * grade
  gfxOut.addQuad3D(
    [-gw, roadY(-0.80), -0.80], [gw, roadY(-0.80), -0.80],
    [gw, roadY(0.80), 0.80], [-gw, roadY(0.80), 0.80],
    '#FFFFFF', regions.uciFinishStrip, 1, basis
  )

  if (full || std) {
    // Barriers (8/side = 16m on high; 4/side on standard) & feather flags (4/side on high; 2/side on std)
    appendChuteAccessories(structOut, gfxOut, true, full ? 8 : 4, full ? 4 : 2, halfDelta, basis)
  }
}

function appendChuteAccessories(
  structOut: IndexedMeshBuilder,
  gfxOut: IndexedMeshBuilder,
  isFinish: boolean,
  barrierCountPerSide: number,
  flagCountPerSide: number,
  halfDelta: number,
  basis?: GateFrameBasis
): void {
  const grade = basis?.grade ?? 0
  const roadY = (z: number) => z * grade

  // Flat-foot angled barriers (length 1.98m, height 0.94m, base 0.18m outside road edge, top tilted outward 0.127m)
  for (const d of [-1, 1] as const) {
    const baseX = d * (3.68 + halfDelta)
    const topX = d * (3.807 + halfDelta)
    for (let j = 0; j < barrierCountPerSide; j++) {
      const z0 = -0.84 - j * 2.0
      const z1 = z0 - 1.98
      const y0 = roadY(z0), y1 = roadY(z1)
      const light = j % 3 === 1
      const c = light ? GATE_COLORS.shell : GATE_COLORS.carbon
      // Inner-facing angled panel (faces roadway)
      if (d === 1) {
        structOut.addQuad3D([baseX, y0, z0], [baseX, y1, z1], [topX, y1 + 0.94, z1], [topX, y0 + 0.94, z0], c, WHITE_UV, 0.95, basis)
      } else {
        structOut.addQuad3D([baseX, y1, z1], [baseX, y0, z0], [topX, y0 + 0.94, z0], [topX, y1 + 0.94, z1], c, WHITE_UV, 0.95, basis)
      }
      // Red diagonal accent stripe on every other barrier
      if (j % 2 === 0) {
        const s0 = z0 - 0.30, s1 = z0 - 0.65
        const sy0 = roadY(s0), sy1 = roadY(s1)
        const bx = d * (3.67 + halfDelta), tx = d * (3.795 + halfDelta)
        if (d === 1) {
          gfxOut.addQuad3D([bx, sy0 + 0.14, s0], [bx, sy1 + 0.14, s1], [tx, sy1 + 0.86, s1], [tx, sy0 + 0.86, s0], GATE_COLORS.finRed, WHITE_UV, 1, basis)
        } else {
          gfxOut.addQuad3D([bx, sy1 + 0.14, s1], [bx, sy0 + 0.14, s0], [tx, sy0 + 0.86, s0], [tx, sy1 + 0.86, s1], GATE_COLORS.finRed, WHITE_UV, 1, basis)
        }
      }
    }

    // Alternating red/black feather flags (fixed curved profile, opaque)
    for (let j = 0; j < flagCountPerSide; j++) {
      const z = isFinish ? -1.70 - j * 3.30 : -1.25
      const h = isFinish ? 2.96 - j * 0.14 : 2.62
      const xAxis = d * (isFinish ? 4.64 + halfDelta : 5.05 + halfDelta)
      const yBase = roadY(z)
      const flagColor = j % 2 === 0 ? GATE_COLORS.finRed : GATE_COLORS.carbon
      // Pole (2 tris)
      structOut.addQuad3D(
        [xAxis - 0.02, yBase, z], [xAxis + 0.02, yBase, z],
        [xAxis + 0.02, yBase + h, z], [xAxis - 0.02, yBase + h, z],
        GATE_COLORS.carbon, WHITE_UV, 0.9, basis
      )
      // Flag blade (2 tris, front-facing)
      const xOuter = xAxis + d * 0.45
      gfxOut.addQuad3D(
        d === 1 ? [xAxis, yBase + h - 1.95, z] : [xOuter, yBase + h - 1.65, z],
        d === 1 ? [xOuter, yBase + h - 1.65, z] : [xAxis, yBase + h - 1.95, z],
        d === 1 ? [xOuter, yBase + h - 0.18, z] : [xAxis, yBase + h, z],
        d === 1 ? [xAxis, yBase + h, z] : [xOuter, yBase + h - 0.18, z],
        flagColor, WHITE_UV, 1, basis
      )
    }
  }
}

export function appendWorkoutGateGeometry(
  opaqueOut: IndexedMeshBuilder,
  transparentOut: IndexedMeshBuilder | null,
  regions: GateAtlasRegions,
  tier: GateQualityTier,
  visual: ResolvedWorkoutGateVisual,
  mode: 'full' | 'road',
  pulseGain: number,
  basis?: GateFrameBasis
): void {
  const halfDelta = Math.max(0, ((basis?.widthMeters ?? 7.0) - 7.0) * 0.5)
  const low = tier === 'low' || tier === 'webgpu_compat' || !transparentOut
  const includeSides = tier === 'high'
  const grade = basis?.grade ?? 0
  const roadY = (z: number) => 0.014 + z * grade
  const edgeX = 4.18 + halfDelta
  const pulseColor = scaleHexBrightness(visual.color, pulseGain)

  // 1. Ground light strip (ALWAYS rendered in both 'full' and 'road' modes)
  if (!low && transparentOut) {
    // Feathered ground strip from pillar feet (v0 = alpha 0.97) inward toward road center (v1 = alpha 0.00)
    for (const d of [-1, 1] as const) {
      const xOut = d * edgeX
      const xMid = 0
      if (d === 1) {
        transparentOut.addQuad3D(
          [xOut, roadY(-0.31), -0.31], [xOut, roadY(0.31), 0.31],
          [xMid, roadY(0.31), 0.31], [xMid, roadY(-0.31), -0.31],
          pulseColor, FADE_RAMP_UV, 0.72, basis
        )
      } else {
        transparentOut.addQuad3D(
          [xOut, roadY(0.31), 0.31], [xOut, roadY(-0.31), -0.31],
          [xMid, roadY(-0.31), -0.31], [xMid, roadY(0.31), 0.31],
          pulseColor, FADE_RAMP_UV, 0.72, basis
        )
      }
      opaqueOut.addQuad3D(
        d === 1 ? [d * 3.48, roadY(-0.028), -0.028] : [xOut, roadY(-0.028), -0.028],
        d === 1 ? [xOut, roadY(-0.028), -0.028] : [d * 3.48, roadY(-0.028), -0.028],
        d === 1 ? [xOut, roadY(0.028), 0.028] : [d * 3.48, roadY(0.028), 0.028],
        d === 1 ? [d * 3.48, roadY(0.028), 0.028] : [xOut, roadY(0.028), 0.028],
        GATE_COLORS.shell, WHITE_UV, 1, basis
      )
    }
  } else {
    // Low / webgpu_compat: crisp opaque 0.13 m side strips, zero transparent blending
    for (const d of [-1, 1] as const) {
      const xIn = d * (1.95 + halfDelta * 0.5)
      const xOut = d * edgeX
      opaqueOut.addQuad3D(
        d === 1 ? [xIn, roadY(-0.065), -0.065] : [xOut, roadY(-0.065), -0.065],
        d === 1 ? [xOut, roadY(-0.065), -0.065] : [xIn, roadY(-0.065), -0.065],
        d === 1 ? [xOut, roadY(0.065), 0.065] : [xIn, roadY(0.065), 0.065],
        d === 1 ? [xIn, roadY(0.065), 0.065] : [xOut, roadY(0.065), 0.065],
        visual.color, WHITE_UV, 1, basis
      )
    }
  }

  if (mode === 'road') return

  // 2. Carbon micro-ribs & Folded Peak thin wings (top Y = 3.94, clearance Y = 3.36)
  const rw = 5.00 + halfDelta
  opaqueOut.addExtrusion(
    [[-rw, 3.94], [-rw + 0.17, 3.82], [rw - 0.17, 3.82], [rw, 3.94]],
    0.12, 0.24, GATE_COLORS.carbon, { basis, includeSides, includeBack: false }
  )

  for (const d of [-1, 1] as const) {
    // Inner 8.4 deg carbon micro-rib (0.12 x 0.13 m)
    opaqueOut.addExtrusion(
      shiftShoulderXY([[4.16, 0], [4.28, 0], [3.86, 2.87], [4.48, 3.64], [4.24, 3.64], [3.73, 2.91]], d, halfDelta),
      -0.065, 0.065, GATE_COLORS.carbon, { basis, includeSides, includeBack: false }
    )
    if (tier === 'high' || tier === 'standard') {
      // Outer slender blade + front shoulder wing + compact 0.24m foot
      opaqueOut.addExtrusion(
        shiftShoulderXY([[4.23, 0], [4.31, 0], [4.71, 3.72], [4.57, 3.72]], d, halfDelta),
        0.09, 0.19, GATE_COLORS.carbonMid, { basis, includeSides: false, includeBack: false }
      )
      opaqueOut.addExtrusion(
        reflectXY([[1.72, 3.54], [4.28 + halfDelta, 3.54], [4.88 + halfDelta, 3.78], [1.72, 3.66]], d),
        -0.12, 0.02, GATE_COLORS.carbon, { basis, includeSides: false, includeBack: false }
      )
      opaqueOut.addExtrusion(
        shiftShoulderXY([[4.09, 0], [4.36, 0], [4.30, 0.24], [4.15, 0.24]], d, halfDelta),
        -0.16, 0.16, GATE_COLORS.carbon, { basis, includeSides: false, includeBack: false }
      )
    }
    // Outer zone-color accent slash tip
    const tipPts = shiftShoulderXY([[4.57, 3.62], [4.66, 3.62], [4.91, 3.88], [4.82, 3.88]], d, halfDelta)
    opaqueOut.addQuad3D(
      d === 1 ? [tipPts[0][0], tipPts[0][1], -0.07] : [tipPts[1][0], tipPts[1][1], -0.07],
      d === 1 ? [tipPts[1][0], tipPts[1][1], -0.07] : [tipPts[0][0], tipPts[0][1], -0.07],
      d === 1 ? [tipPts[2][0], tipPts[2][1], -0.07] : [tipPts[3][0], tipPts[3][1], -0.07],
      d === 1 ? [tipPts[3][0], tipPts[3][1], -0.07] : [tipPts[2][0], tipPts[2][1], -0.07],
      pulseColor, WHITE_UV, 1, basis
    )

    // 3. Glowing Inner Rim (high/std: 3 mitred non-overlapping feathered quads; low/compat: 0.035m crisp solid inner line)
    if (!low && transparentOut) {
      const edge: Vec2[] = [
        [d * (4.16 + halfDelta), 0.03],
        [d * (3.73 + halfDelta), 2.91],
        [d * (4.19 + halfDelta), 3.54],
        [d * 1.70, 3.54]
      ]
      const inner: Vec2[] = [
        [d * (3.32 + halfDelta), 0.03],
        [d * (2.75 + halfDelta), 2.64],
        [d * (3.06 + halfDelta), 2.95],
        [d * 1.70, 3.17]
      ]
      for (let j = 0; j < 3; j++) {
        const a = edge[j], b = edge[j + 1], c = inner[j + 1], e = inner[j]
        // Map v=v0 (alpha=0.97) along outer rib edge (a->b) and v=v1 (alpha=0) along inner clear aperture (e->c)
        if (d === 1) {
          transparentOut.addQuad3D(
            [a[0], a[1], -0.13], [b[0], b[1], -0.13],
            [c[0], c[1], -0.13], [e[0], e[1], -0.13],
            pulseColor, FADE_RAMP_UV, 1, basis
          )
        } else {
          transparentOut.addQuad3D(
            [b[0], b[1], -0.13], [a[0], a[1], -0.13],
            [e[0], e[1], -0.13], [c[0], c[1], -0.13],
            pulseColor, FADE_RAMP_UV, 1, basis
          )
        }
        // Crisp 0.045m inner color core stripe along outer edge
        const nx = inner[j][0] - edge[j][0], ny = inner[j][1] - edge[j][1]
        const nl = Math.hypot(nx, ny) || 1
        const wCore = 0.045
        const aIn: Vec2 = [a[0] + (nx / nl) * wCore, a[1] + (ny / nl) * wCore]
        const bIn: Vec2 = [b[0] + (nx / nl) * wCore, b[1] + (ny / nl) * wCore]
        if (d === 1) {
          opaqueOut.addQuad3D(
            [a[0], a[1], -0.135], [b[0], b[1], -0.135],
            [bIn[0], bIn[1], -0.135], [aIn[0], aIn[1], -0.135],
            pulseColor, WHITE_UV, 1, basis
          )
        } else {
          opaqueOut.addQuad3D(
            [b[0], b[1], -0.135], [a[0], a[1], -0.135],
            [aIn[0], aIn[1], -0.135], [bIn[0], bIn[1], -0.135],
            pulseColor, WHITE_UV, 1, basis
          )
        }
      }
    } else {
      // Low / webgpu_compat: 0.035m crisp solid zone-color inner wireframe
      const pA = [d * (4.16 + halfDelta), 0.22, -0.08] as const
      const pB = [d * (3.765 + halfDelta), 2.90, -0.08] as const
      const pC = [d * (3.80 + halfDelta), 2.90, -0.08] as const
      const pD = [d * (4.20 + halfDelta), 0.22, -0.08] as const
      opaqueOut.addQuad3D(
        d === 1 ? pA : pD, d === 1 ? pD : pA, d === 1 ? pC : pB, d === 1 ? pB : pC,
        visual.color, WHITE_UV, 1, basis
      )
      opaqueOut.addQuad3D(
        d === 1 ? [1.70, 3.54, -0.13] : [-(4.24 + halfDelta), 3.54, -0.13],
        d === 1 ? [4.24 + halfDelta, 3.54, -0.13] : [-1.70, 3.54, -0.13],
        d === 1 ? [4.20 + halfDelta, 3.58, -0.13] : [-1.70, 3.58, -0.13],
        d === 1 ? [1.70, 3.58, -0.13] : [-(4.20 + halfDelta), 3.58, -0.13],
        visual.color, WHITE_UV, 1, basis
      )
    }
  }

  // 4. Center Workout Zone Cartridge (Y = 3.36..3.86, 91% dark carbon in full, solid in low)
  if (!low && transparentOut) {
    // Seamless top-center feather below cartridge so the light curtain has zero seam at x = +/-1.70
    transparentOut.addQuad3D(
      [1.70, 3.36, -0.13], [-1.70, 3.36, -0.13],
      [-1.70, 3.17, -0.13], [1.70, 3.17, -0.13],
      pulseColor, FADE_RAMP_UV, 1, basis
    )
    transparentOut.addQuad3D(
      [-1.76, 3.36, -0.155], [1.76, 3.36, -0.155],
      [1.96, 3.86, -0.155], [-1.96, 3.86, -0.155],
      GATE_COLORS.carbon, FADE_CARTRIDGE_UV, 1, basis
    )
  } else {
    opaqueOut.addQuad3D(
      [-1.76, 3.36, -0.155], [1.76, 3.36, -0.155],
      [1.96, 3.86, -0.155], [-1.96, 3.86, -0.155],
      GATE_COLORS.carbon, WHITE_UV, 1, basis
    )
  }
  // Bottom 0.05m zone bar (RAMP dual-color vertex interpolation left -> right!)
  const leftBarColor = pulseColor
  const rightBarColor = visual.isRamp ? scaleHexBrightness(visual.endColor, pulseGain) : pulseColor
  opaqueOut.addQuad3D(
    [-1.76, 3.36, -0.160], [1.76, 3.36, -0.160],
    [1.79, 3.41, -0.160], [-1.79, 3.41, -0.160],
    [leftBarColor, rightBarColor, rightBarColor, leftBarColor],
    WHITE_UV, 1, basis
  )
  // Typography + phase symbol plane (+0.006m in front of cartridge backing, writing depth)
  opaqueOut.addGraphicPlane(0, 3.635, -0.162, 3.10, 0.39, regions.workoutLabel, false, basis)
}

function scaleHexBrightness(hex: string, gain: number): string {
  if (Math.abs(gain - 1) < 1e-3) return hex
  _tmpColor.set(hex)
  _tmpColor.r = Math.min(1, _tmpColor.r * gain)
  _tmpColor.g = Math.min(1, _tmpColor.g * gain)
  _tmpColor.b = Math.min(1, _tmpColor.b * gain)
  return '#' + _tmpColor.getHexString()
}

// ---------------------------------------------------------------------------
// 5. Batched 4-Gate Layer Controller (Strictly <= 2 DC high/std, 1 DC low/compat)
// ---------------------------------------------------------------------------

export type GateLayerStats = Readonly<{
  drawCalls: number
  triangles: number
  opaqueTriangles: number
  transparentTriangles: number
  visibleSegmentGates: number
  workoutVisible: boolean
  textureBytes: number
}>

export type FoldedPeakGateLayer = {
  readonly root: T.Group
  update(params: {
    route: SceneRoute
    riderS: number
    segmentGates: readonly ScheduledSegmentGate[]
    workoutGate: WorkoutGateOutput | null
    turnaroundMeters?: number | null
  }): GateLayerStats
  getStats(): GateLayerStats
  dispose(): void
}

function tagGateNode(node: T.Object3D): void {
  node.userData.externalWorldResource = true
  node.userData.skipArtMaterial = true
}

function createPrecompileDummyGeometry(): T.BufferGeometry {
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute([0, -1000, 0, 0, -1000, 0, 0, -1000, 0], 3))
  geo.setAttribute('normal', new T.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 2))
  geo.setAttribute('color', new T.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3))
  geo.setIndex([0, 1, 2])
  geo.computeBoundingSphere()
  return geo
}

export function createFoldedPeakGateLayer(
  scene: T.Object3D,
  tier: GateQualityTier
): FoldedPeakGateLayer {
  const budget = GATE_TIER_BUDGETS[tier]
  const low = tier === 'low' || tier === 'webgpu_compat'
  const root = new T.Group()
  root.name = 'Active segment markers'
  tagGateNode(root)

  const atlas = createGateAtlas(tier)
  const fadeTex = budget.useFadeTexture ? createSharedFadeRampTexture() : null

  const opaqueMat = new T.MeshBasicMaterial({
    map: atlas.texture,
    vertexColors: true,
    toneMapped: false,
    side: T.FrontSide
  })
  const structLitMat = low
    ? null
    : new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.58,
        metalness: 0.14,
        side: T.FrontSide
      })
  const transparentMat = fadeTex
    ? new T.MeshBasicMaterial({
        map: fadeTex,
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        toneMapped: false,
        side: T.FrontSide
      })
    : null

  const opaqueMesh = new T.Mesh(createPrecompileDummyGeometry(), opaqueMat)
  opaqueMesh.name = 'FoldedPeakGatesOpaque'
  opaqueMesh.frustumCulled = false
  opaqueMesh.visible = false
  tagGateNode(opaqueMesh)

  // Two mutually exclusive secondary meshes so WebGPU precompiles both materials once at startup
  // without ever swapping `.material` at runtime, while active draw calls remain strictly <= 2!
  const structLitMesh = !low && structLitMat
    ? new T.Mesh(createPrecompileDummyGeometry(), structLitMat)
    : null
  if (structLitMesh) {
    structLitMesh.name = 'FoldedPeakGatesStruct'
    structLitMesh.frustumCulled = false
    structLitMesh.visible = false
    tagGateNode(structLitMesh)
  }

  const transparentMesh = !low && transparentMat
    ? new T.Mesh(createPrecompileDummyGeometry(), transparentMat)
    : null
  if (transparentMesh) {
    transparentMesh.name = 'FoldedPeakGatesLightCurtain'
    transparentMesh.frustumCulled = false
    transparentMesh.visible = false
    tagGateNode(transparentMesh)
  }

  root.add(opaqueMesh)
  if (structLitMesh) root.add(structLitMesh)
  if (transparentMesh) root.add(transparentMesh)
  scene.add(root)

  let lastSignature = ''
  let lastRoute: SceneRoute | undefined
  let disposed = false
  const emptyStats: GateLayerStats = Object.freeze({
    drawCalls: 0,
    triangles: 0,
    opaqueTriangles: 0,
    transparentTriangles: 0,
    visibleSegmentGates: 0,
    workoutVisible: false,
    textureBytes: estimateAtlasBytes(atlas.width, atlas.height, Boolean(fadeTex))
  })
  const emptyGates = Object.freeze([])
  const visibleSegs: ScheduledSegmentGate[] = []
  let lastStats = emptyStats

  function update(params: {
    route: SceneRoute
    riderS: number
    segmentGates: readonly ScheduledSegmentGate[]
    workoutGate: WorkoutGateOutput | null
    turnaroundMeters?: number | null
  }): GateLayerStats {
    if (disposed) return lastStats

    const periodicSpan =
      !params.route.closedLoop && params.route.periodicLoop
        ? params.route.segmentEndMeters - params.route.segmentStartMeters
        : null
    visibleSegs.length = 0
    for (const g of params.segmentGates) {
      if (isSegmentGateVisible(g.sMeters, params.riderS, params.turnaroundMeters, g.kind, periodicSpan)) visibleSegs.push(g)
    }
    const wk = params.workoutGate && params.workoutGate.visible && params.workoutGate.visual && params.workoutGate.mode !== 'hidden'
      ? params.workoutGate
      : null

    // Zero draw calls when no gate is visible (§5)
    if (visibleSegs.length === 0 && !wk) {
      if (opaqueMesh.visible || structLitMesh?.visible || transparentMesh?.visible) {
        opaqueMesh.visible = false
        if (structLitMesh) structLitMesh.visible = false
        if (transparentMesh) transparentMesh.visible = false
        lastSignature = 'empty'
      }
      root.userData.visibleGates = emptyGates
      lastStats = emptyStats
      return lastStats
    }

    const activeSplit = visibleSegs.find(g => g.kind === 'split')
    if (activeSplit) atlas.setSplitLabel(activeSplit.label)
    if (wk?.visual) atlas.setWorkoutLabel(wk.visual)

    const segSig = visibleSegs.map(g => `${g.key}@${g.sMeters.toFixed(2)}`).join('|')
    const wkSig = wk
      ? `${wk.mode}:${wk.routeS.toFixed(2)}:${wk.visual!.zoneId}:${wk.visual!.phase}:${wk.visual!.endColor}:${wk.pulseGain.toFixed(2)}`
      : ''
    const sig = `${params.route.routeId}#${segSig}#${wkSig}`
    if (params.route === lastRoute && sig === lastSignature) return lastStats
    lastRoute = params.route
    lastSignature = sig

    const batchA = new IndexedMeshBuilder()
    const batchB = !low ? new IndexedMeshBuilder() : null
    const useWorkoutTransparentBatch = Boolean(wk && !low && transparentMesh)

    // Determine effective LOD tier if multiple gates appear simultaneously so total triangles stay <= maxTrisLayer
    const effectiveTier: GateQualityTier =
      visibleSegs.length + (wk ? 1 : 0) >= 2 && tier === 'high' ? 'standard' : tier

    // When workout gate is visible on high/standard: bake segment gates into shared opaque batchA,
    // reserving transparentMesh (2nd DC) exclusively for the transparent workout light curtain (§5)!
    // When only segment gates are visible on high/standard: structLitMesh = PBR structure, opaqueMesh = unlit graphics (2 DC)!
    const segStructTarget = useWorkoutTransparentBatch || low ? batchA : batchB!
    const segGfxTarget = batchA

    const visibleSummary: Array<{ kind: string; label: string; sMeters: number; worldMeters: number; position: readonly [number, number, number] }> = []

    for (const gate of visibleSegs) {
      const basis = computeGateBasis(params.route, gate.sMeters)
      visibleSummary.push({
        kind: gate.kind,
        label: gate.label,
        sMeters: gate.sMeters,
        worldMeters: gate.worldMeters,
        position: basis.position
      })
      if (gate.kind === 'start') {
        appendStartGateGeometry(segStructTarget, segGfxTarget, atlas.regions, effectiveTier, basis)
      } else if (gate.kind === 'split') {
        const sample = params.route.sample(gate.sMeters)
        appendSplitGateGeometry(segStructTarget, segGfxTarget, atlas.regions, effectiveTier, basis, sample.curvature < -0.004)
      } else {
        appendFinishGateGeometry(segStructTarget, segGfxTarget, atlas.regions, effectiveTier, basis)
      }
    }

    if (wk && wk.visual) {
      const wkBasis = computeGateBasis(params.route, wk.routeS)
      visibleSummary.push({
        kind: 'workout',
        label: wk.visual.label,
        sMeters: wk.routeS,
        worldMeters: !params.route.closedLoop && params.route.world ? params.route.world.toWorld(wk.routeS) : wk.routeS,
        position: wkBasis.position
      })
      appendWorkoutGateGeometry(
        batchA,
        useWorkoutTransparentBatch ? batchB : null,
        atlas.regions,
        effectiveTier,
        wk.visual,
        wk.mode === 'road' ? 'road' : 'full',
        wk.pulseGain,
        wkBasis
      )
    }

    root.userData.visibleGates = visibleSummary

    const nextGeoA = batchA.toBufferGeometry()
    opaqueMesh.geometry.dispose()
    opaqueMesh.geometry = nextGeoA
    opaqueMesh.visible = batchA.triangleCount > 0

    let dc = opaqueMesh.visible ? 1 : 0
    let trisB = 0
    if (useWorkoutTransparentBatch && transparentMesh && batchB) {
      if (structLitMesh) structLitMesh.visible = false
      const nextGeoB = batchB.toBufferGeometry()
      transparentMesh.geometry.dispose()
      transparentMesh.geometry = nextGeoB
      transparentMesh.visible = batchB.triangleCount > 0
      if (transparentMesh.visible) dc += 1
      trisB = batchB.triangleCount
    } else if (!low && structLitMesh && batchB) {
      if (transparentMesh) transparentMesh.visible = false
      const nextGeoB = batchB.toBufferGeometry()
      structLitMesh.geometry.dispose()
      structLitMesh.geometry = nextGeoB
      structLitMesh.visible = batchB.triangleCount > 0
      if (structLitMesh.visible) dc += 1
      trisB = batchB.triangleCount
    } else {
      if (structLitMesh) structLitMesh.visible = false
      if (transparentMesh) transparentMesh.visible = false
    }

    lastStats = {
      drawCalls: dc,
      triangles: batchA.triangleCount + trisB,
      opaqueTriangles: useWorkoutTransparentBatch ? batchA.triangleCount : batchA.triangleCount + trisB,
      transparentTriangles: useWorkoutTransparentBatch ? trisB : 0,
      visibleSegmentGates: visibleSegs.length,
      workoutVisible: Boolean(wk),
      textureBytes: estimateAtlasBytes(atlas.width, atlas.height, Boolean(fadeTex))
    }
    return lastStats
  }

  return {
    root,
    update,
    getStats: () => lastStats,
    dispose() {
      if (disposed) return
      disposed = true
      root.removeFromParent()
      opaqueMesh.geometry.dispose()
      opaqueMat.dispose()
      if (structLitMesh) {
        structLitMesh.geometry.dispose()
      }
      if (transparentMesh) {
        transparentMesh.geometry.dispose()
      }
      structLitMat?.dispose()
      transparentMat?.dispose()
      atlas.dispose()
      fadeTex?.dispose()
      root.clear()
    }
  }
}

export function estimateAtlasBytes(width: number, height: number, hasFadeTex: boolean): number {
  // RGBA8 with mip chain (~1.333x) + optional 64x256 RGBA8 (64 KiB, no mips)
  const atlasBytes = Math.ceil(width * height * 4 * 1.3334)
  const fadeBytes = hasFadeTex ? 64 * 256 * 4 : 0
  return atlasBytes + fadeBytes
}

/**
 * Maps a generic QualityPreset + WebGPU compatibility flag to the 4-tier Folded Peak budget.
 */
export function resolveGateQualityTier(
  quality: 'low' | 'standard' | 'high',
  isCompatibilityMode = false
): GateQualityTier {
  if (isCompatibilityMode) return 'webgpu_compat'
  return quality
}
