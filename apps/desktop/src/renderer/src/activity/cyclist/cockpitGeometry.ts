import * as T from 'three'

// Camera-local millimetres. +Z runs back towards the rider. Each section gives
// its centre, two radii, optional pigment change and baked contact darkening.
type Section = [x: number, y: number, z: number, a: number, b?: number, color?: number, ao?: number]
type Axis = 'x' | 'y' | 'z'
const axes = { x: new T.Vector3(1, 0, 0), y: new T.Vector3(0, 1, 0), z: new T.Vector3(0, 0, 1) }

/** Collect disconnected sweeps by finish. One indexed mesh per finish, including both hands. */
class CockpitSurface {
  private positions: number[] = []
  private indices: number[] = []
  private colors: number[] = []
  private uv: number[] = []
  private seams: number[] = []

  sweep(paint: number, sections: Section[], axis: Axis = 'x', sides = 20, exponent = 1) {
    const points = sections.map(([x, y, z]) => new T.Vector3(x, y, z))
    const color = new T.Color(paint)
    const tangent = new T.Vector3(), u = new T.Vector3(), v = new T.Vector3(), point = new T.Vector3()
    const signedPow = (n: number) => Math.sign(n) * Math.pow(Math.abs(n), exponent)
    let distance = 0
    for (let i = 0; i < sections.length; ++i) {
      const [, , , a, b = a, tint, ao = 1] = sections[i]
      if (tint !== undefined) color.setHex(tint)
      const center = points[i]
      const last = i === points.length - 1
      tangent.subVectors(last ? center : points[i + 1], i ? points[i - 1] : center).normalize()
      v.crossVectors(tangent, i ? u : axes[axis]).normalize()
      u.crossVectors(v, tangent)
      if (i) distance += center.distanceTo(points[i - 1])
      const start = this.positions.length / 3
      this.seams.push(start, start + sides)
      for (let j = 0; j <= sides; ++j) {
        const theta = j * Math.PI * 2 / sides
        point.copy(center).addScaledVector(u, a * signedPow(Math.cos(theta))).addScaledVector(v, b * signedPow(Math.sin(theta)))
        this.positions.push(point.x, point.y, point.z)
        this.colors.push(color.r * ao, color.g * ao, color.b * ao)
        this.uv.push(j / sides, distance / 100)
        if (j === sides) break
        const k = start + j, next = k + 1
        if (i) this.indices.push(k - sides - 1, k - sides, k, k, k - sides, next)
        if ((!i || last) && j > 0 && j < sides - 1) {
          if (last) this.indices.push(start, k, next)
          else this.indices.push(start, next, k)
        }
      }
    }
  }

  mesh(name: string, roughness: number, metalness = 0, map: T.Texture | null = null) {
    const geo = new T.BufferGeometry()
    geo.setIndex(this.indices)
    geo.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    geo.setAttribute('color', new T.Float32BufferAttribute(this.colors, 3))
    geo.setAttribute('uv', new T.Float32BufferAttribute(this.uv, 2))
    geo.computeVertexNormals()
    // Keep the seam smooth while letting the tape and jersey wrap from U=1 to U=0.
    const normals = geo.getAttribute('normal')
    const n = new T.Vector3(), m = new T.Vector3()
    for (let i = 0; i < this.seams.length; i += 2) {
      const a = this.seams[i], b = this.seams[i + 1]
      n.fromBufferAttribute(normals, a).add(m.fromBufferAttribute(normals, b)).normalize()
      normals.setXYZ(a, n.x, n.y, n.z)
      normals.setXYZ(b, n.x, n.y, n.z)
    }
    const mesh = new T.Mesh(geo, new T.MeshStandardMaterial({ vertexColors: true, roughness, metalness, map }))
    mesh.name = name
    return mesh
  }
}

/** Small, repeating swatches. The diagonal overlap follows each turn of tape. */
function surfacePattern(finish: 'tape' | 'knit' | 'skin') {
  const size = 128, data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; ++y) {
    for (let x = 0; x < size; ++x) {
      const seam = (y * 8 + x) % size
      const dot = Math.hypot((x + (y & 4)) % 8 - 4, y % 4 - 2)
      const weave = ((x + (y & 1)) % 4) < 2
      const grain = (x * 113 + y * 97 + x * y * 31) % 23
      const value = finish === 'tape' ? (seam < 8 ? 94 : seam < 16 ? 255 : dot < 1.35 ? 135 : 224)
        : finish === 'knit' ? (weave ? 198 : 232) + grain
        : 232 + grain
      const i = (y * size + x) * 4
      data[i] = data[i + 1] = data[i + 2] = value
      data[i + 3] = 255
    }
  }
  const tex = new T.DataTexture(data, size, size)
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.magFilter = T.LinearFilter
  tex.minFilter = T.LinearMipmapLinearFilter
  if (finish !== 'tape') tex.repeat.set(3, 1.5)
  tex.generateMipmaps = true
  tex.needsUpdate = true
  return tex
}

const carbon = 0x282e36, inset = 0x11161b, hardware = 0x78838c

function buildHeadset(shell: CockpitSurface, frame: number, accent: number, aero: boolean) {
  if (aero) {
    // The external steering blade sits ahead of the head box, joined across
    // the top under the stem. The thin top tube flows out of the trailing edge.
    shell.sweep(carbon, [[0,-168,28,22,19],[0,-125,42,20,15],[0,-46,68,18,14],
      [0,-33,72,19,15],[0,-30,75,19,18]], 'x', 24, .61)
    shell.sweep(frame, [[0,-174,87,24,49],[0,-144,95,23,51],[0,-82,113,21,49],
      [0,-47,125,21,47],[0,-36,127,20,44],[0,-34,127,19,42]], 'x', 32, .71)
    shell.sweep(frame, [[0,-56,124,19,19],[0,-51,156,19,14],[0,-47,182,17,11],
      [0,-48,211,17,10],[0,-49,212,17,10,accent],[0,-49,215,17,10],
      [0,-49,216,17,10,frame],[0,-58,346,15,9]], 'x', 28, .66)
    shell.sweep(inset, [[0,-34,94,19,33],[0,-31,94,20,34],[0,-28,95,21,34,0x454d58],
      [0,-25,95,21,34,carbon],[0,-13,95,21,33],[0,-7,96,19,31]], 'x', 28, .65)
    return
  }
  shell.sweep(inset, [[0,-75,104,26],[0,-62,104,27],[0,-59,104,26,26,hardware],
    [0,-57,104,26,26,inset],[0,-44,104,24],[0,-42,104,23,23,0x414953],[0,-40,104,24,24,inset],
    [0,-29,104,23],[0,-27,104,23,23,0x50565e],[0,-26,104,23,23,inset],[0,3,104,21]])
  shell.sweep(frame, [[0,-180,76,32,37],[0,-110,95,31,34],[0,-83,101,31,36],[0,-71,103,29,31],[0,-68,103,27,28]])
  shell.sweep(frame, [[0,-105,104,31,33],[0,-98,137,27,25],[0,-95,171,23,19],
    [0,-96,210,21,17],[0,-96,214,21,17,accent],[0,-96,218,21,17],[0,-96,219,21,17,frame],[0,-110,346,20,15]], 'x', 28, .8)
}

export function buildHandlebars(frame: number, accent: number, aero: boolean) {
  const shell = new CockpitSurface(), tape = new CockpitSurface(), rubber = new CockpitSurface()
  buildHeadset(shell, frame, accent, aero)
  // Tapered stem, integrated steerer and headset spacers.
  shell.sweep(carbon, [[0,0,-17,21,9],[0,0,-6,38,12],[0,-1,15,32,14],[0,-2,29,23,14],
    [0,-4,78,19,16],[0,-4,102,22,18],[0,-4,113,20,16],[0,-5,123,14,13],[0,-5,127,6,8]], 'x', 28, .68)
  shell.sweep(inset, [[0,10,104,17],[0,14,104,17],[0,15,104,16,16,0x555d68],[0,15.4,104,14,14,inset]], 'x', 32)
  shell.sweep(hardware, [[0,15,104,6],[0,16,104,6],[0,16.4,104,5,5,0xb2bec1]])
  shell.sweep(inset, [[0,16.3,104,3.3],[0,16.6,104,3]], 'x', 6)
  // Out-front computer bracket. The unit is pitched back towards the eyes.
  shell.sweep(inset, [[0,0,2,13,8],[0,1,-42,9,5],[0,4,-81,15,5],[0,4,-97,11,4]])
  const caseRings: Section[] = [[0,6,-90,27,41],[0,12,-89,32,48],[0,15,-88,32,48,hardware],
    [0,16,-88,32,48,inset],[0,25,-86,32,48],[0,27,-85.5,30,46,carbon],[0,27.6,-85.35,29,45,inset]]
  shell.sweep(inset, caseRings, 'x', 48, .28)

  for (const side of [-1, 1]) {
    const x = (n: number) => side * n
    shell.sweep(carbon, [[0,0,0,12,22],[x(37),0,0,11,22],[x(83),0,0,9,20],[x(101),0,0,10,18],
      [x(110),0,0,11,17],[x(111),0,0,11,17,accent],[x(114),0,0,11,17],[x(115),0,0,11,17,inset],[x(136),0,-1,12,16]], 'y', 24,.78)
    tape.sweep(0x414652, [[x(123),0,0,13,17],[x(126),0,0,14,18],[x(156),0,-1,14,17],
      [x(173),0,-4,14,16],[x(186),0,-12,14,16],[x(194),0,-24,14,16],[x(197),0,-42,15,15],
      [x(199),-3,-70,15],[x(201),-12,-93,15],[x(203),-27,-108,15],[x(205),-46,-114,15],
      [x(207),-65,-113,15],[x(209),-84,-105,15],[x(211),-102,-91,15],[x(213),-114,-72,15],
      [x(215),-120,-51,15],[x(218),-124,-25,15],[x(222),-128,14,15],[x(224),-130,35,15]], 'y', 24)
    shell.sweep(inset, [[x(224),-130,33,15.4],[x(224),-130,37,15.4],[x(224),-130,38,14,14,accent],
      [x(224),-130,39,13,13,inset],[x(224),-130,40,11]])
    // Raised rubber hood, shifter paddle and curved alloy blade.
    rubber.sweep(0x222830, [[x(196),2,-25,14,13],[x(196),6,-43,18,18],[x(196),7,-75,19,20],
      [x(195),10,-96,20,23],[x(194),16,-111,19,23],[x(193),23,-124,17,21],
      [x(192),28,-134,15,18],[x(192),30,-140,11,14],[x(192),32,-142,7,9]], 'x', 24,.8)
    shell.sweep(0x414854, [[x(194),18,-129,13,9],[x(194),5,-141,11,8],[x(196),-16,-148,9,6],
      [x(199),-49,-147,8,5],[x(203),-74,-139,8,5],[x(206),-96,-127,9,5],[x(206),-99,-125,7,4]], 'x', 16,.65)
    rubber.sweep(inset, [[x(192),0,-120,9,5],[x(188),-36,-132,10,5],[x(187),-62,-125,10,4]])
  }
  return [shell.mesh('Integrated bar and frame', .32, .32), rubber.mesh('Shifter hoods', .73), tape.mesh('Wrapped drops', .83, 0, surfacePattern('tape'))]
}

/** Hands are built around the hood contact rather than scaling the whole grip
 * with the rider. Only the wrist, forearm and jersey change circumference. */
export function buildArms(girth: number, jersey: number, trim: number, whiteKit: boolean) {
  const skin = new CockpitSurface(), fabric = new CockpitSurface()
  const tan = 0xdca27b, glove = 0x242934, palm = 0x171c25, piping = 0x515866
  for (const side of [-1, 1]) {
    const x = (n: number) => side * n
    const g = (r: number) => r * girth
    // Ulnar ridge, tapered wrist, brachioradialis and the inside of the elbow.
    skin.sweep(tan, [[x(215),31,-23,28,22,tan,.45],[x(220),39,-6,27,21,tan,.6],
      [x(222),46,5,26,21,tan,.77],[x(224),55,17,25,21],[x(227),71,37,26,22],
      [x(231),99,68,g(31),g(26)],[x(235),131,101,g(36),g(31)],
      [x(239),162,131,g(40),g(35)],[x(241),185,155,g(41),g(37)],
      [x(243),205,175,g(40),g(36)],[x(243),217,185,g(39),g(35),tan,.85],
      [x(243),228,194,g(39),g(34),tan,.52],[x(243),248,210,g(40),g(36)]], 'x', 32)
    // Shade the inner sleeve under the torso so even a white kit doesn't wash
    // out the pale gauge numerals in the upper corners.
    const panel = whiteKit ? 0x37424e : jersey
    fabric.sweep(trim, [[x(243),220,187,g(39),g(35)],[x(243),222,188.6,g(41),g(37)],
      [x(243),233,197.4,g(42),g(38)],[x(243),234,198.2,g(42),g(38),jersey],
      [x(243),237,200.6,g(42),g(38)],[x(243),238,201.4,g(42),g(38),whiteKit ? 0xf4c254 : trim],
      [x(243),241,203.8,g(42),g(38)],[x(243),242,204.6,g(42),g(38),whiteKit ? 0xc54728 : jersey],
      [x(243),245,207,g(42),g(38)],[x(243),246,207.8,g(42),g(38),jersey],
      [x(243),254,214,g(43),g(39)],[x(243),256,215.3,g(44),g(40),jersey,.8],
      [x(243),262,218.8,g(44),g(40),jersey,.85],
      [x(243),277,228.8,g(46),g(42),panel,.72],
      [x(240),320,254,g(50),g(46),panel,.62],[x(226),408,267,g(54),g(48),panel,.4]], 'x', 32)

    // Fingerless glove, reinforced knuckles, stitched cuff and reflective twin chevrons.
    fabric.sweep(glove, [[x(221),39,-1,27,23],[x(218),36,-14,30,25],[x(212),34,-32,34,27],
      [x(207),33,-50,37,27],[x(205),32,-65,37,26],[x(205),29,-82,35,23],
      [x(206),25,-94,31,18],[x(205),22,-99,25,13]], 'x', 24,.86)
    fabric.sweep(palm, [[x(216),34,-20,31,26],[x(217),35,-18,32,27,piping],
      [x(218),36,-16,32,27,palm],[x(222),41,2,30,25],[x(222),42,4,30,25,glove],
      [x(222),42.4,5,29,24]], 'x', 24,.88)
    for (const offset of [0, 8]) {
      fabric.sweep(0xb3bfc7, [[x(195),57,-42-offset,1.3],[x(207),60.5,-47-offset,2],
        [x(216),60,-42-offset,1.4]], 'y', 8)
    }
    fabric.sweep(palm, [[x(199),35,-29,15,20],[x(187),28,-38,16,18],
      [x(176),16,-48,13,16],[x(172),6,-57,12,13]], 'z')
    skin.sweep(tan, [[x(173),10,-55,11],[x(172),0,-61,11],[x(175),-7,-68,10],
      [x(181),-11,-74,8],[x(185),-13,-76,4]], 'z', 14)
    for (let i = 0; i < 4; i++) {
      const z = -105 + i * 18, r = 9.6 - i * .56
      fabric.sweep(glove, [[x(213),36,z + 11,r+2],[x(224),28,z+5,r+2],[x(230),16,z,r+1],
        [x(231),8,z,r+1,r+1,piping],[x(231),6,z,r+1,r+1,palm]], 'z', 14)
      skin.sweep(tan, [[x(230),12,z,r],[x(231),4,z,r],[x(228),-5,z-1,r-.4],
        [x(223),-10,z-1,r-.5],[x(214),-14,z-2,r-1],[x(208),-15,z-2,r-3],
        [x(205),-15,z-2,r-5]], 'z', 14)
    }
  }
  return [skin.mesh('Forearms and fingers', .68, 0, surfacePattern('skin')),
    fabric.mesh('Jersey and gloves', .84, 0, surfacePattern('knit'))]
}
