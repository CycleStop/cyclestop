import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Writable } from 'node:stream'

type Playback = { id: string; process: ChildProcessByStdio<Writable, null, null> }

export class SiteSpeech {
  private playback: Playback | null = null

  play(id: string, text: string): Promise<boolean> {
    this.stop()
    const child = spawn('/usr/bin/say', ['-f', '-'], { stdio: ['pipe', 'ignore', 'ignore'] })
    const playback = { id, process: child }
    this.playback = playback
    return new Promise((resolve) => {
      child.once('error', () => {
        if (this.playback === playback) this.playback = null
        resolve(false)
      })
      child.once('close', (code) => {
        const completed = this.playback === playback && code === 0
        if (this.playback === playback) this.playback = null
        resolve(completed)
      })
      child.stdin.on('error', () => {
        if (this.playback === playback) this.stop(id)
        resolve(false)
      })
      // Speech Synthesis Manager recognizes embedded commands delimited by double brackets.
      child.stdin.end(text.replace(/\[\[|\]\]/g, ' '))
    })
  }

  stop(id?: string): void {
    const playback = this.playback
    if (!playback || (id !== undefined && playback.id !== id)) return
    this.playback = null
    playback.process.kill()
  }
}
