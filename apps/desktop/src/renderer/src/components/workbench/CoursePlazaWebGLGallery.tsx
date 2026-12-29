import { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react'
import {
  getLadderWorkouts,
  getWorkoutsForDeck,
  zoneColorForRatio,
  type PlazaThemeItem,
  type PlazaWorkout
} from './coursePlazaModel'
import { CoursePlazaProfileSvg } from './CoursePlazaProfileSvg'
import {
  extractDevicePixelBox,
  observeDevicePixelRatioChanges,
  observeElementWithDevicePixels,
  resolveCanvasBackingSize
} from '../../activity/displayScale'
import { isWindowsDesktopPlatform } from '../../styles/platform'

export type GalleryScreenRect = {
  left: number
  top: number
  width: number
  height: number
}

export type WebGLGalleryHandle = {
  snapToIndex(targetIdx: number): void
  getCenterCardRect(): GalleryScreenRect | null
  resize(): void
}

type Props = {
  items: readonly PlazaThemeItem[]
  workouts: readonly PlazaWorkout[]
  completedCounts: ReadonlyMap<string, number>
  paused: boolean
  activeIndex: number
  onActiveIndexChange(index: number): void
  onDialAngleChange?(deg: number): void
  onSelectTheme(item: PlazaThemeItem, rect: GalleryScreenRect): void
}

function hexAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '')
  const r = Number.parseInt(clean.slice(0, 2), 16) || 0
  const g = Number.parseInt(clean.slice(2, 4), 16) || 0
  const b = Number.parseInt(clean.slice(4, 6), 16) || 0
  return `rgba(${r},${g},${b},${alpha})`
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function createPosterCanvas(
  item: PlazaThemeItem,
  workouts: readonly PlazaWorkout[],
  completedCounts: ReadonlyMap<string, number>,
  isDarkTheme: boolean,
  isWindows = isWindowsDesktopPlatform()
): HTMLCanvasElement {
  const LOGICAL_W = 640
  const LOGICAL_H = 800
  const TEX_SIZE = 1024
  const cvs = document.createElement('canvas')
  cvs.width = TEX_SIZE
  cvs.height = TEX_SIZE
  const ctx = cvs.getContext('2d')
  if (!ctx) return cvs

  ctx.scale(TEX_SIZE / LOGICAL_W, TEX_SIZE / LOGICAL_H)
  const W = LOGICAL_W
  const H = LOGICAL_H
  const metricFont = isWindows
    ? '"CycleStop Shell Inter", "Segoe UI", system-ui, sans-serif'
    : '"CycleStop Shell Inter", "Inter", system-ui, sans-serif'
  const cjkFont = isWindows
    ? '"Microsoft YaHei UI", "Segoe UI", "Microsoft YaHei", sans-serif'
    : '"Noto Sans SC", "PingFang SC", sans-serif'
  const mixedFont = isWindows
    ? '"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "CycleStop Shell Inter", sans-serif'
    : '"CycleStop Shell Inter", "Noto Sans SC", "PingFang SC", sans-serif'

  const grad = ctx.createLinearGradient(0, 0, 0, H)
  grad.addColorStop(0, isDarkTheme ? '#1B2230' : '#151A23')
  grad.addColorStop(1, isDarkTheme ? '#10151E' : '#0D1117')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, W, H)

  const rad = ctx.createRadialGradient(W * 0.22, H * 0.16, 12, W * 0.28, H * 0.26, W * 0.88)
  rad.addColorStop(0, hexAlpha(item.accent, 0.38))
  rad.addColorStop(0.55, hexAlpha(item.accent, 0.09))
  rad.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = rad
  ctx.fillRect(0, 0, W, H)

  ctx.strokeStyle = 'rgba(255,255,255,0.036)'
  ctx.lineWidth = 1
  for (let gx = 48; gx < W; gx += 48) {
    ctx.beginPath()
    ctx.moveTo(gx, 0)
    ctx.lineTo(gx, H)
    ctx.stroke()
  }
  for (let gy = 48; gy < H; gy += 48) {
    ctx.beginPath()
    ctx.moveTo(0, gy)
    ctx.lineTo(W, gy)
    ctx.stroke()
  }

  ctx.fillStyle = item.accent
  ctx.fillRect(0, 0, W, 11)

  ctx.fillStyle = 'rgba(246,245,240,0.52)'
  ctx.font = `700 26px ${metricFont}`
  ctx.fillText(item.num, 48, 78)

  const cntText = `${item.count} 节`
  ctx.font = `700 24px ${mixedFont}`
  const tw = ctx.measureText(cntText).width
  const pillW = tw + 38
  const pillH = 44
  const pillX = W - 48 - pillW
  const pillY = 46
  drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 22)
  ctx.fillStyle = 'rgba(255,255,255,0.12)'
  ctx.fill()
  ctx.fillStyle = '#F6F5F0'
  ctx.fillText(cntText, pillX + 19, pillY + 30)

  ctx.fillStyle = '#F6F5F0'
  ctx.font = `700 72px ${cjkFont}`
  ctx.fillText(item.name, 46, 206)

  ctx.fillStyle = item.accent
  ctx.fillRect(48, 234, 66, 5)

  // Sculptural 7-Zone Power Terrain
  const steps = item.repSteps
  const total = steps.reduce((sum, s) => sum + s.durationSeconds, 0) || 1
  const plotL = 42
  const plotR = W - 42
  const plotW = plotR - plotL
  const plotTop = 306
  const plotBot = 656
  const yOf = (r: number) => plotBot - (Math.max(0.08, Math.min(r, 1.5)) / 1.5) * (plotBot - plotTop)

  ctx.save()
  ctx.setLineDash([8, 8])
  ctx.strokeStyle = 'rgba(255,255,255,0.22)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(plotL, yOf(1.0))
  ctx.lineTo(plotR, yOf(1.0))
  ctx.stroke()
  ctx.restore()

  let x = plotL
  for (const st of steps) {
    const w = (st.durationSeconds / total) * plotW
    const r1 = st.powerRatio ? st.powerRatio[0] : 0.48
    const r2 = st.powerRatio ? (st.powerRatio[1] ?? r1) : 0.48
    const col = st.powerRatio ? zoneColorForRatio((r1 + r2) / 2) : '#8C98A4'
    const y1 = yOf(r1)
    const y2 = yOf(r2)

    const sg = ctx.createLinearGradient(0, Math.min(y1, y2), 0, plotBot)
    sg.addColorStop(0, hexAlpha(col, 0.96))
    sg.addColorStop(0.7, hexAlpha(col, 0.42))
    sg.addColorStop(1, hexAlpha(col, 0.08))

    ctx.beginPath()
    ctx.moveTo(x, plotBot)
    ctx.lineTo(x, y1)
    ctx.lineTo(x + w, y2)
    ctx.lineTo(x + w, plotBot)
    ctx.closePath()
    ctx.fillStyle = sg
    ctx.fill()

    ctx.strokeStyle = col
    ctx.lineWidth = 3.5
    ctx.beginPath()
    ctx.moveTo(x, y1)
    ctx.lineTo(x + w, y2)
    ctx.stroke()
    x += w
  }

  ctx.strokeStyle = 'rgba(255,255,255,0.16)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(plotL, plotBot)
  ctx.lineTo(plotR, plotBot)
  ctx.stroke()

  const list = getWorkoutsForDeck(workouts, item.id, 'themes')
  const { ladder } = getLadderWorkouts(item, 'themes', list)
  const dotCount = Math.max(5, ladder.length)
  let nextMarked = false
  for (let idx = 0; idx < dotCount; idx++) {
    const w = ladder[idx]
    const cx = 62 + idx * 34
    const cy = 732
    const done = w ? (completedCounts.get(w.id) ?? 0) > 0 : false
    ctx.beginPath()
    ctx.arc(cx, cy, done ? 8.5 : !nextMarked && w ? 9.5 : 7, 0, Math.PI * 2)
    if (done) {
      ctx.fillStyle = '#4ADE80'
    } else if (!nextMarked && w) {
      nextMarked = true
      ctx.fillStyle = '#E84538'
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.20)'
    }
    ctx.fill()
  }

  const doneCount = ladder.filter(w => (completedCounts.get(w.id) ?? 0) > 0).length
  ctx.fillStyle = 'rgba(246,245,240,0.58)'
  ctx.font = `700 24px ${metricFont}`
  ctx.textAlign = 'right'
  ctx.fillText(`V1–V5 · ${doneCount}/${Math.max(ladder.length, 5)}`, W - 48, 740)
  ctx.textAlign = 'left'

  ctx.strokeStyle = 'rgba(255,255,255,0.14)'
  ctx.lineWidth = 4
  ctx.strokeRect(2, 2, W - 4, H - 4)
  return cvs
}

function makePerspective(fov: number, aspect: number, near: number, far: number): Float32Array<ArrayBuffer> {
  const f = 1.0 / Math.tan(fov / 2)
  const nf = 1 / (near - far)
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0
  ])
}

type CardState = {
  itemIdx: number
  item: PlazaThemeItem
  slot: number
  hoverVal: number
  wx: number
  wy: number
  wz: number
  rotZ: number
  rotY: number
  sc: number
  focus: number
  screenRect: GalleryScreenRect | null
}

const VERTEX_SHADER = `
  attribute vec3 aPos;
  attribute vec2 aUv;
  uniform mat4 uProj;
  uniform vec3 uTranslate;
  uniform vec2 uScale;
  uniform float uRotZ;
  uniform float uRotY;
  uniform float uTime;
  uniform float uSpeed;
  varying vec2 vUv;

  void main() {
    vUv = aUv;
    vec3 p = vec3(aPos.x * uScale.x, aPos.y * uScale.y, aPos.z);
    float wave = (sin(aPos.x * 4.2 + uTime) * 0.045 + cos(aPos.y * 2.4 + uTime) * 0.032)
               * (0.28 + min(abs(uSpeed), 2.4) * 1.15);
    p.z += wave - (aPos.x * aPos.x) * 0.16;

    float cy = cos(uRotY), sy = sin(uRotY);
    vec3 py = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);

    float cz = cos(uRotZ), sz = sin(uRotZ);
    vec3 pz = vec3(py.x * cz - py.y * sz, py.x * sz + py.y * cz, py.z);

    gl_Position = uProj * vec4(pz + uTranslate, 1.0);
  }
`

const FRAGMENT_SHADER = `
  precision highp float;
  uniform sampler2D uTex;
  uniform float uRadius;
  uniform float uHover;
  uniform float uFocus;
  varying vec2 vUv;

  float roundedBoxSDF(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  void main() {
    vec2 centered = vUv - 0.5;
    float d = roundedBoxSDF(centered, vec2(0.5), uRadius);
    float alpha = 1.0 - smoothstep(-0.004, 0.005, d);
    if (alpha < 0.01) discard;

    vec4 tex = texture2D(uTex, vec2(vUv.x, 1.0 - vUv.y));
    float shade = mix(0.84, 1.0, clamp(uFocus + uHover * 0.6, 0.0, 1.0));
    vec3 col = tex.rgb * shade;
    float edge = smoothstep(-0.024, -0.003, d) * uHover;
    col += vec3(0.24) * edge;
    gl_FragColor = vec4(col, alpha);
  }
`

export const CoursePlazaWebGLGallery = forwardRef<WebGLGalleryHandle, Props>(function CoursePlazaWebGLGallery(
  {
    items,
    workouts,
    completedCounts,
    paused,
    activeIndex,
    onActiveIndexChange,
    onDialAngleChange,
    onSelectTheme
  },
  ref
) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const fallbackCenterRef = useRef<HTMLButtonElement | null>(null)
  const [webglUnavailable, setWebglUnavailable] = useState(false)

  const latestRef = useRef({
    items,
    workouts,
    completedCounts,
    paused,
    onActiveIndexChange,
    onDialAngleChange,
    onSelectTheme
  })
  latestRef.current = {
    items,
    workouts,
    completedCounts,
    paused,
    onActiveIndexChange,
    onDialAngleChange,
    onSelectTheme
  }

  const controllerRef = useRef<{
    snapToIndex(idx: number): void
    getCenterCardRect(): GalleryScreenRect | null
    resize(): void
    uploadTextures(): void
    setPaused(nextPaused: boolean): void
  } | null>(null)

  useImperativeHandle(
    ref,
    () => ({
      snapToIndex(idx: number) {
        if (controllerRef.current) {
          controllerRef.current.snapToIndex(idx)
        } else {
          onActiveIndexChange(((idx % items.length) + items.length) % items.length)
        }
      },
      getCenterCardRect() {
        if (controllerRef.current) return controllerRef.current.getCenterCardRect()
        const el = fallbackCenterRef.current ?? wrapRef.current
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, width: r.width, height: r.height }
      },
      resize() {
        controllerRef.current?.resize()
      }
    }),
    [items.length, onActiveIndexChange]
  )

  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas || items.length === 0) return

    let gl: WebGLRenderingContext | null = null
    try {
      gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false })
    } catch {
      gl = null
    }
    if (!gl) {
      setWebglUnavailable(true)
      return
    }
    setWebglUnavailable(false)

    const compile = (type: number, src: string) => {
      const sh = gl!.createShader(type)
      if (!sh) return null
      gl!.shaderSource(sh, src)
      gl!.compileShader(sh)
      if (!gl!.getShaderParameter(sh, gl!.COMPILE_STATUS)) {
        gl!.deleteShader(sh)
        return null
      }
      return sh
    }

    const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER)
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER)
    const prog = gl.createProgram()
    if (!vs || !fs || !prog) {
      setWebglUnavailable(true)
      return
    }
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog)
      setWebglUnavailable(true)
      return
    }
    gl.useProgram(prog)

    const segX = 28
    const segY = 22
    const verts: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    for (let iy = 0; iy <= segY; iy++) {
      for (let ix = 0; ix <= segX; ix++) {
        verts.push(ix / segX - 0.5, iy / segY - 0.5, 0)
        uvs.push(ix / segX, iy / segY)
      }
    }
    for (let iy = 0; iy < segY; iy++) {
      for (let ix = 0; ix < segX; ix++) {
        const a = iy * (segX + 1) + ix
        const b = a + 1
        const c = a + (segX + 1)
        const d = c + 1
        indices.push(a, b, c, b, d, c)
      }
    }

    const posBuf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW)
    const aPos = gl.getAttribLocation(prog, 'aPos')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0)

    const uvBuf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uvs), gl.STATIC_DRAW)
    const aUv = gl.getAttribLocation(prog, 'aUv')
    gl.enableVertexAttribArray(aUv)
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0)

    const idxBuf = gl.createBuffer()
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW)

    const loc = {
      uProj: gl.getUniformLocation(prog, 'uProj'),
      uTranslate: gl.getUniformLocation(prog, 'uTranslate'),
      uScale: gl.getUniformLocation(prog, 'uScale'),
      uRotZ: gl.getUniformLocation(prog, 'uRotZ'),
      uRotY: gl.getUniformLocation(prog, 'uRotY'),
      uTime: gl.getUniformLocation(prog, 'uTime'),
      uSpeed: gl.getUniformLocation(prog, 'uSpeed'),
      uRadius: gl.getUniformLocation(prog, 'uRadius'),
      uHover: gl.getUniformLocation(prog, 'uHover'),
      uFocus: gl.getUniformLocation(prog, 'uFocus')
    }

    const anisoExt =
      gl.getExtension('EXT_texture_filter_anisotropic') ||
      gl.getExtension('MOZ_EXT_texture_filter_anisotropic') ||
      gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic')
    const maxPosterAniso = anisoExt
      ? Math.min(8, Number(gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || 1)
      : 1

    let textures: WebGLTexture[] = []
    const uploadTextures = () => {
      if (!gl) return
      const isDark =
        typeof document !== 'undefined' &&
        document.documentElement.getAttribute('data-cs-theme') === 'dark'
      for (const tex of textures) gl.deleteTexture(tex)
      const { items: curItems, workouts: curWorkouts, completedCounts: curDone } = latestRef.current
      textures = curItems.map(item => {
        const poster = createPosterCanvas(item, curWorkouts, curDone, isDark)
        const tex = gl!.createTexture()!
        gl!.bindTexture(gl!.TEXTURE_2D, tex)
        gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE)
        gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE)
        gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, poster)
        gl!.generateMipmap(gl!.TEXTURE_2D)
        gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR_MIPMAP_LINEAR)
        gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR)
        if (anisoExt && maxPosterAniso > 1) {
          gl!.texParameterf(gl!.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxPosterAniso)
        }
        return tex
      })
    }
    uploadTextures()

    const N = items.length
    const cards: CardState[] = []
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < N; i++) {
        cards.push({
          itemIdx: i,
          item: items[i],
          slot: c * N + i,
          hoverVal: 0,
          wx: 0,
          wy: 0,
          wz: 0,
          rotZ: 0,
          rotY: 0,
          sc: 1,
          focus: 0,
          screenRect: null
        })
      }
    }

    let camZ = 5.95
    const fov = (42 * Math.PI) / 180
    const cardW = 2.02
    const cardH = 2.52
    const gap = 0.44
    const step = cardW + gap
    const totalW = cards.length * step

    let scrollTarget = activeIndex * step
    let scrollCurrent = scrollTarget
    let scrollLast = scrollCurrent
    let snapTimer: ReturnType<typeof setTimeout> | null = null
    let isDown = false
    let dragStartX = 0
    let dragStartScroll = 0
    let dragMoved = 0
    let hoverCard: CardState | null = null
    let centerCardRef: CardState | null = null
    const pointerClient = { x: -9999, y: -9999, inside: false }
    let projMat = new Float32Array(16)
    let viewW = 1
    let viewH = 1
    let worldViewW = 8
    let lastActiveIdx = -1
    let rafId = 0

    const projectPoint = (wx: number, wy: number, wz: number, rect: DOMRect) => {
      const cz = wz - camZ
      if (-cz <= 0.01) return null
      return {
        x: rect.left + (((projMat[0] * wx) / -cz) * 0.5 + 0.5) * rect.width,
        y: rect.top + ((-(projMat[5] * wy) / -cz) * 0.5 + 0.5) * rect.height
      }
    }

    const resize = (entries?: ResizeObserverEntry[]) => {
      const r = wrap.getBoundingClientRect()
      const cssW = Math.max(1, r.width)
      const cssH = Math.max(1, r.height)
      const backing = resolveCanvasBackingSize({
        cssWidth: cssW,
        cssHeight: cssH,
        devicePixelRatio: window.devicePixelRatio || 1,
        dprCap: 2,
        devicePixelBox: extractDevicePixelBox(entries?.[0])
      })
      viewW = Math.max(1, Math.round(cssW))
      viewH = Math.max(1, Math.round(cssH))
      canvas.width = backing ? backing.pixelWidth : Math.max(1, Math.round(viewW * Math.min(window.devicePixelRatio || 1, 2)))
      canvas.height = backing ? backing.pixelHeight : Math.max(1, Math.round(viewH * Math.min(window.devicePixelRatio || 1, 2)))
      gl!.viewport(0, 0, canvas.width, canvas.height)
      const aspect = canvas.width / canvas.height
      camZ = Math.max(5.55, Math.min(9.6, 8.6 / Math.max(0.9, Math.min(aspect * 0.82, 1.55))))
      projMat = makePerspective(fov, aspect, 0.1, 100)
      worldViewW = 2 * Math.tan(fov / 2) * camZ * aspect
    }

    const scheduleSnap = () => {
      if (snapTimer) clearTimeout(snapTimer)
      snapTimer = setTimeout(() => {
        scrollTarget = Math.round(scrollTarget / step) * step
      }, 140)
    }

    const snapToIndex = (targetIdx: number) => {
      const curSlot = Math.round(scrollTarget / step)
      const curMod = ((curSlot % N) + N) % N
      let diff = targetIdx - curMod
      if (diff > N / 2) diff -= N
      if (diff < -N / 2) diff += N
      scrollTarget = (curSlot + diff) * step
    }

    const onPointerDown = (e: PointerEvent) => {
      isDown = true
      dragStartX = e.clientX
      dragStartScroll = scrollTarget
      dragMoved = 0
      wrap.classList.add('is-dragging')
      try {
        wrap.setPointerCapture(e.pointerId)
      } catch {
        // Ignore synthetic events
      }
    }
    const onPointerMove = (e: PointerEvent) => {
      pointerClient.x = e.clientX
      pointerClient.y = e.clientY
      pointerClient.inside = true
      if (!isDown) return
      const dx = e.clientX - dragStartX
      dragMoved = Math.max(dragMoved, Math.abs(dx))
      scrollTarget = dragStartScroll - dx * (worldViewW / Math.max(1, viewW)) * 1.45
    }
    const onPointerUp = () => {
      if (!isDown) return
      isDown = false
      wrap.classList.remove('is-dragging')
      if (dragMoved < 7 && hoverCard) {
        const curItem = latestRef.current.items[hoverCard.itemIdx] ?? hoverCard.item
        const r = hoverCard.screenRect ?? wrap.getBoundingClientRect()
        latestRef.current.onSelectTheme(curItem, {
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height
        })
      } else {
        scheduleSnap()
      }
    }
    const onPointerLeave = () => {
      pointerClient.inside = false
      wrap.classList.remove('is-hovering')
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      scrollTarget += delta * 0.0052
      scheduleSnap()
    }

    wrap.addEventListener('pointerdown', onPointerDown)
    wrap.addEventListener('pointermove', onPointerMove)
    wrap.addEventListener('pointerup', onPointerUp)
    wrap.addEventListener('pointercancel', onPointerUp)
    wrap.addEventListener('pointerleave', onPointerLeave)
    wrap.addEventListener('wheel', onWheel, { passive: false })

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(entries => resize(entries))
      observeElementWithDevicePixels(ro, wrap)
    }
    const stopDprObserver = observeDevicePixelRatioChanges(() => resize())
    const onWindowResize = () => resize()
    window.addEventListener('resize', onWindowResize)

    // Watch theme attribute changes to re-render poster canvas textures
    let mo: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      mo = new MutationObserver(() => uploadTextures())
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-cs-theme'] })
    }

    const startTime = performance.now()
    let loopRunning = false
    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      loopRunning = false
    }
    const startLoop = () => {
      if (loopRunning || latestRef.current.paused) return
      loopRunning = true
      rafId = requestAnimationFrame(tick)
    }
    const tick = (now: number) => {
      rafId = 0
      if (latestRef.current.paused) {
        loopRunning = false
        return
      }
      rafId = requestAnimationFrame(tick)

      const t = (now - startTime) * 0.001
      scrollCurrent += (scrollTarget - scrollCurrent) * 0.085
      const speed = (scrollCurrent - scrollLast) * 4.5
      scrollLast = scrollCurrent

      latestRef.current.onDialAngleChange?.(-(scrollCurrent * 2.2) % 360)

      const centerSlot = Math.round(scrollCurrent / step)
      const activeIdx = ((centerSlot % N) + N) % N
      if (activeIdx !== lastActiveIdx) {
        lastActiveIdx = activeIdx
        latestRef.current.onActiveIndexChange(activeIdx)
      }

      gl!.clearColor(0, 0, 0, 0)
      gl!.clear(gl!.COLOR_BUFFER_BIT | gl!.DEPTH_BUFFER_BIT)
      gl!.enable(gl!.BLEND)
      gl!.blendFunc(gl!.SRC_ALPHA, gl!.ONE_MINUS_SRC_ALPHA)

      const rect = wrap.getBoundingClientRect()
      const bend = 2.45
      const arcH = Math.max(4.6, worldViewW * 0.56)
      const R = (arcH * arcH + bend * bend) / (2 * bend)

      let candidateHover: CardState | null = null
      let bestZ = -999
      let closestDist = Infinity

      for (const c of cards) {
        let x = c.slot * step - scrollCurrent
        x = ((((x + totalW / 2) % totalW) + totalW) % totalW) - totalW / 2

        const absX = Math.abs(x)
        const effX = Math.min(absX, arcH * 0.96)
        const arc = R - Math.sqrt(Math.max(0.0001, R * R - effX * effX))
        const focus = Math.max(0, 1 - absX / (step * 1.45))

        const targetHover = hoverCard === c && pointerClient.inside && !isDown ? 1 : 0
        c.hoverVal += (targetHover - c.hoverVal) * 0.14

        const y = -arc * 0.84 + 0.16 + c.hoverVal * 0.15
        const z = -arc * 0.58 + focus * 0.34 + c.hoverVal * 0.36
        const rotZ = -Math.sign(x) * Math.asin(Math.min(0.95, effX / R)) * 0.72
        const rotY = -x * 0.085
        const sc = 1 + focus * 0.075 + c.hoverVal * 0.045

        c.wx = x
        c.wy = y
        c.wz = z
        c.rotZ = rotZ
        c.rotY = rotY
        c.sc = sc
        c.focus = focus

        const hw = (cardW * sc) / 2
        const hh = (cardH * sc) / 2
        const tl = projectPoint(x - hw, y + hh, z, rect)
        const br = projectPoint(x + hw, y - hh, z, rect)
        if (tl && br) {
          c.screenRect = {
            left: Math.min(tl.x, br.x),
            top: Math.min(tl.y, br.y),
            width: Math.abs(br.x - tl.x),
            height: Math.abs(br.y - tl.y)
          }
          if (absX < closestDist) {
            closestDist = absX
            centerCardRef = c
          }
          if (
            pointerClient.inside &&
            pointerClient.x >= c.screenRect.left &&
            pointerClient.x <= c.screenRect.left + c.screenRect.width &&
            pointerClient.y >= c.screenRect.top &&
            pointerClient.y <= c.screenRect.top + c.screenRect.height &&
            z > bestZ
          ) {
            bestZ = z
            candidateHover = c
          }
        }
      }

      hoverCard = candidateHover
      wrap.classList.toggle('is-hovering', Boolean(hoverCard) && !isDown)

      const drawOrder = [...cards].sort((a, b) => a.wz - b.wz)
      gl!.uniformMatrix4fv(loc.uProj, false, projMat)
      gl!.uniform1f(loc.uTime, t)
      gl!.uniform1f(loc.uSpeed, speed)
      gl!.uniform1f(loc.uRadius, 0.055)

      for (const c of drawOrder) {
        if (Math.abs(c.wx) > worldViewW * 0.85) continue
        gl!.bindTexture(gl!.TEXTURE_2D, textures[c.itemIdx])
        gl!.uniform3f(loc.uTranslate, c.wx, c.wy, c.wz - camZ)
        gl!.uniform2f(loc.uScale, cardW * c.sc, cardH * c.sc)
        gl!.uniform1f(loc.uRotZ, c.rotZ)
        gl!.uniform1f(loc.uRotY, c.rotY)
        gl!.uniform1f(loc.uHover, c.hoverVal)
        gl!.uniform1f(loc.uFocus, c.focus)
        gl!.drawElements(gl!.TRIANGLES, indices.length, gl!.UNSIGNED_SHORT, 0)
      }
    }

    resize()
    startLoop()

    controllerRef.current = {
      snapToIndex,
      getCenterCardRect: () => {
        if (centerCardRef?.screenRect) return centerCardRef.screenRect
        const r = wrap.getBoundingClientRect()
        return { left: r.left, top: r.top, width: r.width, height: r.height }
      },
      resize,
      uploadTextures,
      setPaused(nextPaused: boolean) {
        if (nextPaused) {
          stopLoop()
        } else {
          resize()
          startLoop()
        }
      }
    }

    return () => {
      stopLoop()
      if (snapTimer) clearTimeout(snapTimer)
      controllerRef.current = null
      wrap.removeEventListener('pointerdown', onPointerDown)
      wrap.removeEventListener('pointermove', onPointerMove)
      wrap.removeEventListener('pointerup', onPointerUp)
      wrap.removeEventListener('pointercancel', onPointerUp)
      wrap.removeEventListener('pointerleave', onPointerLeave)
      wrap.removeEventListener('wheel', onWheel)
      window.removeEventListener('resize', onWindowResize)
      stopDprObserver()
      ro?.disconnect()
      mo?.disconnect()
      for (const tex of textures) gl?.deleteTexture(tex)
      gl?.deleteBuffer(posBuf)
      gl?.deleteBuffer(uvBuf)
      gl?.deleteBuffer(idxBuf)
      gl?.deleteShader(vs)
      gl?.deleteShader(fs)
      gl?.deleteProgram(prog)
    }
  }, [items.length])

  // Re-upload textures when catalog counts or completion progress changes
  useEffect(() => {
    controllerRef.current?.uploadTextures()
  }, [items, workouts, completedCounts])

  // Hard-stop requestAnimationFrame loop while paused (0 CPU & 0 WebGL draw behind modals/walkthrough/rides)
  useEffect(() => {
    controllerRef.current?.setPaused(paused)
  }, [paused])

  // Graceful Canvas/CSS Fallback when WebGL is unavailable (e.g. headless tests / software GPU)
  if (webglUnavailable) {
    const n = items.length
    const visibleOffsets = [-2, -1, 0, 1, 2]
    return (
      <div
        className="cp-gl-wrap cp-gl-fallback"
        ref={wrapRef}
        data-testid="plaza-webgl-fallback"
        onWheel={e => {
          const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
          if (Math.abs(delta) > 10) {
            const next = ((activeIndex + (delta > 0 ? 1 : -1)) % n + n) % n
            onActiveIndexChange(next)
          }
        }}
      >
        <div className="cp-gl-fallback__arc">
          {visibleOffsets.map(off => {
            const idx = ((activeIndex + off) % n + n) % n
            const item = items[idx]
            const isCenter = off === 0
            return (
              <button
                key={`${item.id}-${off}`}
                ref={isCenter ? fallbackCenterRef : undefined}
                type="button"
                className={isCenter ? 'cp-poster-card cp-poster-card--center' : 'cp-poster-card'}
                style={{
                  '--card-accent': item.accent,
                  transform: `translateY(${Math.abs(off) * Math.abs(off) * 14}px) rotate(${off * 5.2}deg) scale(${isCenter ? 1.04 : Math.max(0.84, 1 - Math.abs(off) * 0.08)})`
                } as React.CSSProperties}
                onClick={e => {
                  if (!isCenter) {
                    onActiveIndexChange(idx)
                    return
                  }
                  const r = e.currentTarget.getBoundingClientRect()
                  onSelectTheme(item, { left: r.left, top: r.top, width: r.width, height: r.height })
                }}
                data-testid={`plaza-core-card-${item.id}`}
              >
                <div className="cp-poster-card__bar" />
                <div className="cp-poster-card__top">
                  <span>{item.num}</span>
                  <span className="cp-poster-card__cnt">{item.count} 节</span>
                </div>
                <div className="cp-poster-card__name">{item.name}</div>
                <div className="cp-poster-card__wave">
                  <CoursePlazaProfileSvg steps={item.repSteps} width={220} height={92} showFtpLine />
                </div>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <div className="cp-gl-wrap" ref={wrapRef} data-testid="plaza-webgl-stage">
      <canvas className="cp-gl-canvas" ref={canvasRef} aria-label="核心能量系统课程画廊" />
    </div>
  )
})
