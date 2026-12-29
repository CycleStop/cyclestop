import { join } from 'node:path'
import type { App } from 'electron'
import type { BuildIdentity } from '../shared/buildIdentity'

export function applyDesktopProfile(app: Pick<App, 'isPackaged' | 'getPath' | 'setPath' | 'setName' | 'setAppUserModelId'>,
  profile: BuildIdentity | null | undefined, storeBuild: boolean): void {
  if (!profile) return
  const name = !app.isPackaged ? profile.developmentName : storeBuild ? profile.msix.productName : profile.productName
  app.setName(name)
  const directory = join(app.getPath('appData'), name)
  app.setPath('userData', directory)
  app.setPath('sessionData', directory)
  if (process.platform === 'win32' && !storeBuild) app.setAppUserModelId(profile.appId)
}
