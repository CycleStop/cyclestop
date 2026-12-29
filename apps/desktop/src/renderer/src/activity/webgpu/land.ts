import { MeshStandardMaterial, Texture, type Material, type Mesh } from 'three'
import { type Node, type NodeMaterial, type WebGPURenderer } from 'three/webgpu'
import {
  Fn, abs, attribute, cameraPosition, dot, exp, float, fwidth, length, materialColor, max, mix,
  normalWorldGeometry, normalize, positionWorld, pow, sin, smoothstep, texture, uv, vec2, vec3
} from 'three/tsl'
import { roadSurfaces, paintedSurfaces, terrainSurfaces, type RoadShade, type SurfaceMaps } from '../sceneSurfaces'
import type { WorldSceneProfile } from '../worldSceneRegistry'
import { fbm, tslNoise } from './noise'
import { shaders, type WeatherState } from './shaderProvider'
type Scenery = WorldSceneProfile['scenery']
type Float = Node<'float'>
type Vec3 = Node<'vec3'>

const projectedRock = (map: Texture, p: Vec3) => {
  const n = pow(max(abs(normalWorldGeometry), vec3(.0001)), vec3(4))
  const w = n.div(max(dot(n, vec3(1)), .0001))
  return texture(map, p.zy).rgb.mul(w.x).add(texture(map, p.xz).rgb.mul(w.y)).add(texture(map, p.xy).rgb.mul(w.z))
}

function terrain(maps: SurfaceMaps, region: Scenery, time: Float, low: boolean) {
  return Fn(() => {
    const p = positionWorld
    const st = p.xz.add(vec2(.29, .38).mul(p.y))
    const slope = abs(normalize(normalWorldGeometry).y)
    const patch = low ? tslNoise(st.mul(.035)) : fbm(p.xz.mul(.022).add(p.y.mul(.032)))
    const brush = low ? patch : tslNoise(p.xz.mul(.16).add(p.y.mul(.14)))
    const meadow = texture(maps.meadow.map, st.mul(.53)).rgb.mul(vec3(.64, .85, .45))
    const broad = texture(maps.aerial.map, st.mul(.065).add(vec2(.4, .3))).rgb
    const aerial = low ? broad : mix(broad, texture(maps.aerial.map, st.mul(.24).add(vec2(.8, .6))).rgb, .55)
    const grass = mix(meadow, aerial.mul(vec3(.49, .70, .36)), smoothstep(.27, .72, patch).mul(.66).add(.14))
    const coarse = texture(maps.rock.map, st.mul(.085).add(vec2(1.1, .5))).rgb
    const rock = low ? coarse : mix(coarse, texture(maps.rock.map, st.mul(.28).add(vec2(.2, 1.6))).rgb, .52)
    // 低档只取地表三张底色。桌面陡坡使用世界空间三平面映射，防止垂直岩壁拉丝。
    const stone = low ? rock : projectedRock(maps.rock.map, p.mul(.30))
    const bedding = low ? float(1) :
      tslNoise(vec2(p.x.add(p.z.mul(.45)), p.y.mul(2.6)).mul(.14)).mul(.90).add(.68)
    const cliff = stone.mul(bedding)
    const cloudAt = p.xz.mul(.00060).add(vec2(.0044, .0022).mul(time))
    const cloud = low ? float(1) : smoothstep(.34, .68, fbm(cloudAt)).mul(.28).add(.78)
    const exposure = aerial.mul(2.75).add(.54).mul(brush.mul(.52).add(.72))
    if (region === 'laoshan') {
      const turf = mix(vec3(.048, .118, .048), vec3(.112, .188, .068), patch).mul(exposure)
      const granite = mix(vec3(.48, .40, .32), vec3(.38, .32, .26), brush).mul(rock.mul(.38).add(.78))
      const coast = mix(mix(grass.mul(vec3(.48, .72, .40)), turf, .82), granite, smoothstep(2.8, 9.5, p.y).oneMinus().mul(.86))
      const base = mix(coast, cliff.mul(vec3(1.06, .88, .72)), smoothstep(.48, .90, slope).oneMinus().mul(.94))
      return max(base.mul(cloud), vec3(.045, .058, .042).mul(rock.mul(.50).add(.75)))
    }
    if (region === 'sayram-lake' || region === 'sayram-loop' || region === 'alpe-dhuez') {
      const plateau = region !== 'alpe-dhuez'
      const herbs = mix(vec3(.094, .152, .038), vec3(.245, .279, .073), patch)
      const pasture = mix(grass, herbs.mul(exposure), plateau ? .60 : .47)
      const bare = smoothstep(.56, .90, slope).oneMinus()
      const foothill = mix(pasture, cliff.mul(vec3(.89, .88, .83)), bare)
      const shore = plateau ? smoothstep(1.8, 9.5, p.y).oneMinus() : float(0)
      return mix(foothill, rock.mul(vec3(.94, .85, .64)), shore.mul(.72)).mul(cloud)
    }
    if (region === 'jietaisi') {
      if (!shaders) return rock.mul(cloud)
      const grain = low ? rock : mix(stone, projectedRock(maps.stone.map, p.mul(.2)), .44)
      return shaders.hills(aerial, grain, slope, cloud, low)
    }
    if (region === 'miaofengshan') {
      const dry = smoothstep(.43, .80, patch.mul(.63).add(brush.mul(.37)))
      const woods = mix(vec3(.055, .095, .035), vec3(.172, .109, .041), dry).mul(exposure)
      const soil = mix(woods, rock.mul(vec3(.62, .49, .31)), brush.mul(.26))
      const limestone = cliff.mul(vec3(.88, .83, .70)).mul(1.18)
      return max(mix(soil, limestone, smoothstep(.48, .85, slope).oneMinus().mul(.94)).mul(cloud), vec3(.035, .035, .025))
    }
    if (region === 'default') {
      const pebbles = smoothstep(.38, 2.2, abs(attribute('across', 'float'))).oneMinus()
      const stoneMask = max(max(smoothstep(.85, .92, slope).oneMinus(), pebbles.mul(.68)),
        smoothstep(.3, 2.4, abs(p.y.add(1.35))).oneMinus())
      return mix(grass, rock.mul(vec3(.72, .65, .55)), stoneMask)
    }
    const jungle = region === 'wuzhishan'
    const shade = jungle ? vec3(.026, .074, .028) : vec3(.064, .115, .041)
    const light = jungle ? vec3(.065, .139, .037) : vec3(.145, .192, .082)
    const base = mix(grass.mul(vec3(.62, .80, .46)), mix(shade, light, patch).mul(exposure), .75)
    const woods = mix(base, cliff.mul(vec3(.78, .74, .64)), smoothstep(.59, .945, slope).oneMinus().mul(.86))
    const jade = region === 'qiandaohu' ?
      mix(woods, rock.mul(vec3(.84, .76, .62)), smoothstep(14.8, 19, p.y).oneMinus().mul(.82)) : woods
    return max(jade.mul(cloud), vec3(.032, .048, .025))
  })()
}

// 与 distantMassifMaterial 共用世界坐标标尺。江南山林不设雪线，
// 合成山地和阿尔卑斯分别以本地海拔分层。轻量档每层仅取一次噪声。
function distantHills(key: string, low: boolean) {
  const alpe = key === 'alpe-dhuez-ecrins-v1'
  return Fn(() => {
    const p = positionWorld
    const noise = low ? tslNoise : fbm
    const patch = noise(p.xz.mul(.012))
    const layers = tslNoise(vec2(p.x.mul(.18).add(p.z.mul(.14)), p.y.mul(1.66).add(p.x.mul(.46))).mul(.12))
    const grain = low ? patch : tslNoise(p.xz.mul(18).add(p.y.mul(12)))
    if (key === 'jiangnan-misty-hills-v2') {
      return mix(vec3(.053, .094, .073), vec3(.117, .176, .139), patch.mul(.85).add(layers.mul(.25)).clamp())
        .mul(grain.mul(.25).add(.84))
    }
    const stone = noise(vec2(p.x.mul(.72).add(p.z.mul(.32)), p.y.mul(1.8).add(p.z.mul(.11))).mul(.09))
    const rock = mix(vec3(.095, .096, .083), vec3(.34, .31, .259), stone.mul(.70).add(layers.mul(.32)).clamp())
    const snow = smoothstep(alpe ? 840 : 375, alpe ? 1260 : 520, p.y.add(patch.mul(alpe ? 240 : 95)).sub(layers.mul(alpe ? 130 : 72)))
    const foot = mix(vec3(.038, .066, .021), rock, smoothstep(alpe ? 220 : 55, alpe ? 680 : 220, p.y.add(patch.mul(alpe ? 140 : 48))))
    const ridge = mix(foot, alpe ? vec3(.82, .87, .92) : vec3(.73, .77, .76), snow).mul(grain.mul(.23).add(.83))
    return mix(ridge, rock, smoothstep(.20, .50, abs(normalWorldGeometry.y).oneMinus()).mul(alpe ? .78 : .64))
  })()
}

function road(dapple?: Texture, shade?: RoadShade) {
  return Fn(() => {
    const across = attribute('across', 'float')
    const wheel = (line: number, width: number) => {
      const t = abs(across).sub(line).mul(width)
      return exp(t.mul(t).negate())
    }
    const wear = max(wheel(.92, 4.2), wheel(2.48, 4))
    const oil = tslNoise(vec2(across.mul(1.8), uv().y.mul(.38)))
    const stain = oil.mul(.22).add(.91).sub(wear.mul(oil.mul(.11).add(.085))).add(smoothstep(2.8, 3.7, abs(across)).mul(.14))
    const gray = materialColor.rgb.mul(stain)
    if (!dapple || !shade) return gray
    const station = uv().y.div(.54)
    const canopy = shade.zones.map(([a, b, c, d]) =>
      smoothstep(a, b, station).mul(smoothstep(c, d, station).oneMinus())
    ).reduce((left, right) => max(left, right))
    const st = positionWorld.xz.mul(shade.scale).add(vec2(.21, .37))
    const rotated = vec2(st.x.mul(.819).sub(st.y.mul(.574)), st.x.mul(.574).add(st.y.mul(.819)))
    const light = smoothstep(.36, .64, mix(texture(dapple, st).r, texture(dapple, rotated.mul(2.13).add(vec2(.43, .67))).r, .37))
    const filtered = mix(vec3(.76, .84, .96).mul(1 - shade.depth), vec3(1.10, 1.07, .98), light)
    return gray.mul(mix(vec3(1), filtered, canopy.mul(shade.weight ?? 1)))
  })()
}

export function landMaterial(renderer: WebGPURenderer, mesh: Mesh, original: Material, region: Scenery,
  maps: SurfaceMaps, time: Float, low: boolean, summer?: WeatherState, reflections = true): Material {
  if (!(original instanceof MeshStandardMaterial)) return original
  const key = original.customProgramCacheKey()
  const asphalt = roadSurfaces.get(original)
  let node: Node<'vec3'> | undefined
  let roughness: Float | undefined
  let reflection: Vec3 | undefined
  if(original.userData.passRock) {
    const p=positionWorld.mul(.26)
    const grain=low ? texture(maps.rock.map,p.xz.add(p.y.mul(.42))).rgb : projectedRock(maps.rock.map,p)
    const seam=tslNoise(vec2(p.x.add(p.z.mul(.36)),p.y.mul(2.6).add(p.z.mul(.63))))
    const detail=tslNoise(vec2(p.x.mul(6).add(p.z.mul(6.3)),p.y.add(p.z.mul(1.34))))
    node=grain.mul(1.72).add(.41).mul(seam.mul(.5).add(.71)).mul(detail.mul(.48).add(.70))
  } else if(original.userData.coastRidge) {
    const p=positionWorld, n=abs(normalize(normalWorldGeometry))
    const st=p.xz.add(vec2(.42,-.27).mul(p.y))
    const cut=mesh.name.startsWith('East approach') ? smoothstep(.07,.46,n.y.oneMinus()) : smoothstep(.18,.65,n.y.oneMinus())
    const scrub=texture(maps.aerial.map,st.mul(.085)).rgb
    const grain=low ? texture(maps.rock.map,st.mul(.32)).rgb : projectedRock(maps.rock.map,p.mul(.24))
    const blade=texture(maps.meadow.map,st.mul(.57)).g
    const patches=low ? tslNoise(st.mul(.033)) : fbm(st.mul(.049))
    const rockLight=smoothstep(.009,.36,grain.g.mul(.77).add(grain.r.mul(.29)))
    const bed=tslNoise(vec2(p.x.sub(p.z.mul(.21)),p.y.mul(2.5)).mul(.35))
    const rock=mix(vec3(.107,.109,.104),vec3(.65,.506,.375),rockLight)
      .mul(patches.mul(.39).add(.74)).mul(bed.mul(.31).add(.83))
    const tree=mix(vec3(.029,.074,.036),vec3(.26,.326,.116),patches)
      .mul(scrub.g.mul(2.9).add(.58)).mul(blade.mul(.86).add(.84))
    const mask=smoothstep(.45,.88,cut.mul(.86).add(bed.mul(.15)).add(patches.mul(.39)))
    node=mix(tree,rock,mask)
    if(mesh.name==='East approach verge -1'){
      const strata=tslNoise(vec2(p.x.add(p.z.mul(.38)).mul(.29),p.y.add(p.z.mul(.51)).mul(.86)))
      const seams=smoothstep(.025,.135,abs(strata.sub(.46))).mul(.32).add(.68)
      const cliff=rock.mul(vec3(1.13,1.04,.92)).mul(seams).mul(rockLight.mul(.72).add(.6))
      const exposed=smoothstep(.08,.27,n.y.oneMinus().add(bed.mul(.12))).mul(smoothstep(4200,5600,p.z.negate()))
      node=mix(node,cliff,exposed.mul(smoothstep(12500,13500,p.z.negate()).oneMinus()))
    }
    if(mesh.name==='Open climb heightfield'){
      const front=terrain(maps,region,time,low)
      node=mix(front,node,smoothstep(4200,5100,p.z.negate()))
    }
  } else if(original.userData.coastWalk){
    const p=positionWorld
    const grain=texture(maps.stone.map,uv()).rgb
    const chips=tslNoise(p.xz.mul(2.1))
    const flat=mix(vec3(.13,.143,.149),vec3(.44,.43,.403),smoothstep(.025,.46,grain.g))
    const ao=smoothstep(.05,.6,uv().x).mul(smoothstep(1.,2.9,uv().x).mul(.25).oneMinus())
    node=flat.mul(chips.mul(.12).add(.85)).mul(ao.mul(.48).add(.52))
  } else if (terrainSurfaces.has(original) || mesh.name === 'Open climb heightfield') {
    node = terrain(maps, region, time, low)
  } else if (key === 'alpe-dhuez-ecrins-v1' || key === 'alpine-peak-v3' || key === 'jiangnan-misty-hills-v2') {
    node = distantHills(key, low)
  } else if (mesh.name === 'Laoshan entrance cut slope') {
    const soil = texture(maps.meadow.map, uv()).g
    const detail = texture(maps.meadow.map, uv().mul(3.62)).r
    const curb = smoothstep(.74, .80, uv().y).oneMinus()
    node = vec3(mix(soil.mul(2.95).add(detail.mul(1.2)).add(.44), detail.mul(.82).add(.84), curb))
  } else if (mesh.name === 'Qingshan hero village glass') {
    const distance = smoothstep(70, 320, length(cameraPosition.sub(positionWorld)))
    node = mix(materialColor.rgb, vec3(.14, .17, .19), distance.mul(.74))
    roughness = mix(float(original.roughness), float(.64), distance)
  } else if (summer && original.userData.coastLanes) {
    node=road()
  } else if (asphalt) {
    node = road(asphalt.dappled, asphalt.shade)
  } else if (paintedSurfaces.has(original)) {
    node = materialColor.rgb.mul(tslNoise(positionWorld.xz.mul(26)).mul(.22).add(tslNoise(positionWorld.xz.mul(8)).mul(.09)).add(.70))
  } else {
    const custom = shaders?.surface(mesh, original, key, maps, low, renderer, projectedRock)
    if (custom && 'material' in custom) return custom.material
    node = custom?.node
  }
  if (!node && /^(court|soil|plant|stone-yakou|ground-yakou)/.test(key)) {
    const p = positionWorld.xz.add(vec2(.44, .13).mul(positionWorld.y))
    const shade = tslNoise(p.mul(key.startsWith('plant') ? 7 : 2)).mul(.32).add(.77)
    node = materialColor.rgb.mul(shade)
  }
  if (!node) return original
  if (summer && shaders && (asphalt || original.userData.coastLanes || original.userData.coastWalk)
      && (mesh.geometry.hasAttribute('bayFrame') || mesh.geometry.hasAttribute('across'))) {
    const finish = shaders.road(mesh, node, summer, !!original.userData.coastWalk, reflections)
    node = finish.color
    roughness = finish.roughness
    reflection = finish.reflected
  }
  const material: NodeMaterial = renderer.library.fromMaterial(original)
  material.colorNode = node
  if (roughness && 'roughnessNode' in material) material.roughnessNode = roughness
  if(reflection && 'emissiveNode' in material) material.emissiveNode=reflection
  return material
}
