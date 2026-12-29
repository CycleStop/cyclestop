import * as T from 'three'
import { loadNaturePropAssets } from './sceneNaturePropAssets'

function decodeInlineGlb(asset: string): ArrayBuffer {
  const comma = asset.indexOf(',')
  if (!asset.startsWith('data:') || !asset.slice(0, comma).endsWith(';base64')) {
    throw new Error('Expected bundled inline GLB')
  }
  return Uint8Array.from(atob(asset.slice(comma + 1)), c => c.charCodeAt(0)).buffer
}

export async function parseBundledGlb(asset: string) {
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
  const manager = new T.LoadingManager().setURLModifier(url => {
    // Embedded glTF resources are data URLs or object URLs created by GLTFLoader.
    if (url.startsWith('data:') || url.startsWith('blob:')) return url
    throw new Error('External GLB resources are not allowed')
  })
  return new GLTFLoader(manager).parseAsync(decodeInlineGlb(asset), '')
}

function isAllowedBundledGlbUrl(url: string): boolean {
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('/') || url.startsWith('./') || url.startsWith('../')) {
    return true
  }
  try {
    const parsed = new URL(url, typeof window !== 'undefined' ? window.location.href : 'http://localhost/')
    if (parsed.protocol === 'file:') return true
    if (typeof window !== 'undefined' && parsed.origin === window.location.origin) return true
  } catch {
    return false
  }
  return false
}

/** Load a locally bundled `?url&no-inline` GLB (or inline base64 data URL) while blocking external origins. */
export async function loadBundledGlb(assetUrl: string) {
  if (assetUrl.startsWith('data:')) return parseBundledGlb(assetUrl)
  if (!isAllowedBundledGlbUrl(assetUrl)) {
    throw new Error('External GLB resources are not allowed')
  }
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
  const manager = new T.LoadingManager().setURLModifier(url => {
    if (isAllowedBundledGlbUrl(url)) return url
    throw new Error('External GLB resources are not allowed')
  })
  return new GLTFLoader(manager).loadAsync(assetUrl)
}

export type Prop = { geometry: T.BufferGeometry }

export async function loadNatureProps(): Promise<Prop[]> {
  return loadNaturePropAssets()
}

export function disposeProps(props: Prop[]) {
  props.forEach(({ geometry }) => geometry.dispose())
}
