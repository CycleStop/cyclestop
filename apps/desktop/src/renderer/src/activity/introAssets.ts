export function preferredIntroVideo(_videos: Record<string, string>, _mode: 'indoor' | 'outdoor'): string | null {
  return null
}

/** Demo mode omits curated intro images and videos completely. */
export const introAssets = {
  indoor: { frames: [] as readonly string[], videoUrl: null as string | null },
  outdoor: { frames: [] as readonly string[], videoUrl: null as string | null }
} as const

export async function predecodeIntroPosters(): Promise<void> {}
