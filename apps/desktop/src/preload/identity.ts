import { contextBridge, ipcRenderer } from 'electron'
import type { IdentityRequest } from '../main/identityBrowserHost'

// Only attached to the fixed auth-only WebContents, never the ordinary UI.
contextBridge.exposeInMainWorld('cycleStopIdentity', {
  handle(handler: (request: IdentityRequest) => Promise<unknown>) {
    const receive = (_event: Electron.IpcRendererEvent, request: IdentityRequest) => {
      if (!request || typeof request.id !== 'string' || !['restore', 'bootstrap', 'authorization', 'logout'].includes(request.method)) return
      void Promise.resolve().then(() => handler(request)).then(
        value => ipcRenderer.send('identity:response', { id: request.id, ok: true, value }),
        () => ipcRenderer.send('identity:response', { id: request.id, ok: false })
      )
    }
    ipcRenderer.on('identity:request', receive)
    ipcRenderer.send('identity:ready')
    return () => ipcRenderer.removeListener('identity:request', receive)
  }
})
