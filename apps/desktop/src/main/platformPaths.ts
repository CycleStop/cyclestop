import { renameSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

type RenameOptions = { platform?: NodeJS.Platform }

function isRetryableRenameError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

export async function atomicRenameWithRetry(source: string, target: string, { platform = process.platform }: RenameOptions = {}): Promise<void> {
  const backoff = [15, 30, 60, 100, 150]
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(source, target)
      return
    } catch (error) {
      if (platform !== 'win32' || !isRetryableRenameError(error) || attempt >= backoff.length) throw error
      await delay(backoff[attempt])
    }
  }
}

export function atomicRenameSyncWithRetry(source: string, target: string, { platform = process.platform }: RenameOptions = {}): void {
  const backoff = [5, 10, 15, 20]
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(source, target)
      return
    } catch (error) {
      if (platform !== 'win32' || !isRetryableRenameError(error) || attempt >= backoff.length) throw error
      // Account identity transitions are synchronous. Bound the total wait to 50 ms.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, backoff[attempt])
    }
  }
}
