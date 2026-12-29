import type { DataTexture, Material, Mesh, MeshStandardMaterial, Texture } from 'three'
import type { Node, NodeMaterial, WebGPURenderer } from 'three/webgpu'
import type { SurfaceMaps } from '../sceneSurfaces'

type Color = Node<'vec3'>
type Float = Node<'float'>

export interface ShaderHooks<Weather, Breeze> {
  hills(aerial: Color, stone: Color, slope: Float, cloud: Float, low: boolean): Color
  surface(mesh: Mesh, original: MeshStandardMaterial, key: string, maps: SurfaceMaps, low: boolean,
    renderer: WebGPURenderer, project: (texture: Texture, point: Color) => Color): { node: Color } | { material: Material } | undefined
  road(mesh: Mesh, dry: Color, weather: Weather, walk: boolean, reflections: boolean):
    { color: Color; roughness: Float; reflected: Color | undefined }
  mountain(weather: Weather, shadow: Float, eye: Color, lit: Color, air: Color, fog: Float): Color
  foliage(breeze: Breeze, mesh: Mesh, material: NodeMaterial, clock: Float, windEnabled: boolean): NodeMaterial
  clouds(low: boolean): DataTexture
  sky(dir: Color, weather: Weather, band: DataTexture): Color
  sea(weather: Weather, map: Texture, depth: Float, low: boolean, active: Float, reflection?: Texture): Color
}
