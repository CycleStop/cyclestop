import { useEffect, useRef, useState } from 'react'
import type { AgentView } from '../../main/desktopAgentService'
import type { IdentityState } from '../../shared/contracts'
import './AgentPanel.css'
import type { DesktopVoiceState } from '../../shared/desktopVoice'

export const agentLabel: Record<AgentView['state'], string> = {
  off: '未开启', starting: '正在开启', ready: '就绪', running: '回复中', disconnected: '连接中断',
  stopping: '正在停止', close_pending: '收尾待确认', error: '启动失败'
}
const off: AgentView = { state: 'off', sessionId: null, messages: [] }

/** Always mounted status owner for the view; closing the panel never invokes Agent stop. */
export function AgentDock({ identity, pttListening = false }: { identity: IdentityState; pttListening?: boolean }) {
  const [open, setOpen] = useState(false)
  const [agent, setAgent] = useState<AgentView>(off)
  const [voice, setVoice] = useState<DesktopVoiceState>({ enabled: false, outputEnabled: false, playback: 'idle', capture: null, queue: [] })
  const [now, setNow] = useState(Date.now())
  const [voiceEdits, setVoiceEdits] = useState<Record<string,string>>({})
  useEffect(() => { if (!voice.capture) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [voice.capture?.id])
  const [sending, setSending] = useState(false)
  const sendInFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sessions, setSessions] = useState<Array<{ sessionId: string; status: string; firstUserInputPreview: string | null; lastActiveAt: string }>>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [listing, setListing] = useState(false)
  const listEpoch = useRef(0)
  const entry = useRef<HTMLButtonElement>(null)
  const bridge = window.cycleStopDesktop
  useEffect(() => {
    let alive = true, agentEvent = false, voiceEvent = false
    const unsubscribeVoice = bridge.onAgentVoiceState(value => { voiceEvent = true; if (alive) setVoice(value) })
    void bridge.agentVoiceState().then(value => { if (alive && !voiceEvent) setVoice(value) }).catch(() => {})
    const unsubscribeAgent = bridge.onAgentState(value => { agentEvent = true; if (alive) setAgent(value) })
    void bridge.agentState().then(value => { if (alive && !agentEvent) setAgent(value) }).catch(() => { if (alive) setNotice('暂时无法读取助手状态') })
    return () => { alive = false; unsubscribeAgent(); unsubscribeVoice() }
  }, [bridge])
  useEffect(() => {
    const openPanel = () => setOpen(true)
    window.addEventListener('cyclekit:open-agent-panel', openPanel)
    return () => window.removeEventListener('cyclekit:open-agent-panel', openPanel)
  }, [])
  const action = async (operation: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true); setNotice(null)
    try { await operation() } catch { setNotice('操作未完成，请检查状态后重试。') } finally { setBusy(false) }
  }
  const interrupt = async (operation: () => Promise<unknown>) => {
    setNotice(null)
    try { await operation() } catch { setNotice('操作未完成，请检查状态后重试。') }
  }
  const loadSessions = async (more = false) => {
    if (listing || identity.status !== 'ready') return
    const epoch = listEpoch.current
    setListing(true)
    try {
      const result = await bridge.agentList(more ? nextCursor ?? undefined : undefined)
      if (epoch !== listEpoch.current) return
      setSessions(previous => more ? [...previous, ...result.items.filter(item => !previous.some(old => old.sessionId === item.sessionId))] : result.items)
      setNextCursor(result.hasMore ? result.nextCursor : null)
    } catch { if (epoch === listEpoch.current) setNotice('会话列表暂时无法读取') }
    finally { if (epoch === listEpoch.current) setListing(false) }
  }
  useEffect(() => {
    listEpoch.current++; setDraft(''); setVoiceEdits({}); setSessions([]); setNextCursor(null); setListing(false)
  }, [identity.user?.id, identity.status, identity.epoch])
  const close = () => { setOpen(false); entry.current?.focus() }
  // A turn may remain pending for a long time. Never hold the control-action lock:
  // stop/logout/voice-disable must stay reachable while this promise is pending.
  const send = async () => {
    const text = draft.trim()
    if (!text || sendInFlight.current || !['ready','running'].includes(agent.state)) return
    sendInFlight.current = true; setSending(true); setNotice(null)
    try { await bridge.agentSend(text); setDraft('') }
    catch { setNotice('消息入队未确认，草稿已保留，请检查待提交队列。') }
    finally { sendInFlight.current = false; setSending(false) }
  }
  const isListening = Boolean(
    pttListening ||
    (voice.capture?.state === 'recording' && agent.state === 'ready')
  )
  const statusLabel = isListening ? '聆听中' : agentLabel[agent.state]
  return <div className="agent-dock" data-ptt-listening={isListening ? 'true' : 'false'}>
    <div className="agent-dock-controls"><button ref={entry} className="agent-entry" type="button" aria-expanded={open} aria-controls="cyclekit-agent-panel" onClick={() => setOpen(!open)}>
      <span className={`agent-dot agent-dot--${agent.state}`} aria-hidden="true" />助手 <small>{statusLabel}</small>
    </button>
    {!open && !['off', 'error'].includes(agent.state) && <button type="button" disabled={agent.state === 'stopping'} onClick={() => void interrupt(() => bridge.agentStop())}>{agent.state === 'close_pending' ? '重试收尾' : '停止助手'}</button>}
    </div>
    {open && <aside id="cyclekit-agent-panel" className="agent-panel" aria-label="CycleStop 助手" onKeyDown={event => { if (event.key === 'Escape') close() }}>
      <header><div><strong>CycleStop 助手</strong><p role="status">{statusLabel}</p></div><button type="button" onClick={close} aria-label="收起助手面板">收起</button></header>
      {identity.status !== 'ready' && <p className="agent-account" role="status">{
        identity.status === 'checking' ? '正在恢复登录…' :
        identity.status === 'unavailable' ? '请在顶栏重试连接后使用助手。' : '请在顶栏登录 CycleStop 后使用助手。'
      }</p>}
      <div className="agent-actions">
        {['off', 'error'].includes(agent.state) ? <button className="agent-primary" disabled={busy || identity.status !== 'ready'} onClick={() => void action(() => bridge.agentStart())}>开启助手</button>
          : <button disabled={agent.state === 'stopping'} onClick={() => void interrupt(() => bridge.agentStop())}>{agent.state === 'close_pending' ? '重试收尾' : '停止助手'}</button>}
        <small>收起面板不会停止会话</small>
      </div>
      <div className="agent-actions">
        <button disabled={!voice.enabled && (busy || agent.state !== 'ready')} onClick={() => void (voice.enabled ? interrupt(() => bridge.agentVoiceDisable()) : action(() => bridge.agentVoiceEnable()))}>{voice.enabled ? '关闭语音输入' : '开启语音输入'}</button>
        <small>{voice.error ? `语音处理未完成（${voice.error}），仍可文字交流` : voice.enabled ? '语音已开启，按住空格键随时说话（收起后继续运行）' : '语音为可选功能'}</small>
      </div>
      <div className="agent-actions">
        <button disabled={!voice.outputEnabled && (busy || !['ready','running'].includes(agent.state))} onClick={() => void (voice.outputEnabled ? interrupt(() => bridge.agentVoiceOutputDisable()) : action(() => bridge.agentVoiceOutputEnable()))}>{voice.outputEnabled ? '关闭语音回复' : '开启语音回复'}</button>
        <button disabled={!['preparing','playing'].includes(voice.playback)} onClick={() => void interrupt(() => bridge.agentVoiceStopPlayback())}>停止播报</button>
        <small role="status">{voice.playbackError ? `播放异常（${voice.playbackError}）` : ({idle:'未播放',preparing:'准备播报',playing:'正在播放',completed:'播放完成',error:'播放异常'})[voice.playback]}</small>
      </div>
      {voice.capture
        ? <section aria-label="语音识别进度" role="status"><strong>{voice.capture.state === 'recording' ? `正在聆听 · ${Math.max(0, Math.floor((now - voice.capture.startedAt) / 1000))}秒` : '正在识别…'}</strong><p>{voice.capture.text || '等待识别文字…'}</p></section>
        : pttListening
          ? <section aria-label="语音识别进度" role="status"><strong>正在聆听…</strong><p>松开空格键发送语音</p></section>
          : null}
      {voice.queue.length > 0 && <section aria-label="消息待提交队列"><strong>消息待提交队列</strong><ol>{voice.queue.map(item => <li key={item.id}>
        <small>{({queued:'等待发送',editing:'编辑中',submitting:'正在发送',unconfirmed:'执行结果未知，不会自动重发',paused:'已暂停，不会自动发送'})[item.state]}</small>
        {item.state === 'editing' ? <><textarea aria-label="编辑消息草稿" value={voiceEdits[item.id] ?? item.text} onChange={event => setVoiceEdits(previous => ({...previous,[item.id]:event.target.value}))} /><button onClick={() => void interrupt(() => bridge.agentVoiceEdit(item.id, voiceEdits[item.id] ?? item.text))}>保存草稿</button></> : <p>{item.text}</p>}
        {['queued','editing','paused'].includes(item.state) && <>{item.state !== 'paused' && <button onClick={() => void interrupt(() => bridge.agentVoiceEdit(item.id))}>编辑</button>}<button onClick={() => void interrupt(() => bridge.agentVoiceDrop(item.id))}>删除</button></>}
      </li>)}</ol></section>}
      {notice && <p className="agent-notice" role="alert">{notice}</p>}
      {['disconnected', 'close_pending'].includes(agent.state) && <p className="agent-notice" role="status">当前连接或执行结果尚未确认，不会自动重复发送。</p>}
      {identity.status === 'ready' && <details className="agent-session-list" onToggle={event => { if (event.currentTarget.open && !sessions.length) void loadSessions() }}>
        <summary>桌面端会话记录（只读）</summary>
        <button disabled={listing} onClick={() => void loadSessions()}>刷新列表</button>
        <ul>{sessions.map(item => <li key={item.sessionId}><strong>{item.firstUserInputPreview || '新会话'}</strong><small>{({ active: '进行中', closed: '已关闭', expired: '已过期' } as Record<string,string>)[item.status] || item.status} · {new Date(item.lastActiveAt).toLocaleString('zh-CN')}</small></li>)}</ul>
        {!listing && !sessions.length && <small>暂无会话记录</small>}
        {nextCursor && <button disabled={listing} onClick={() => void loadSessions(true)}>加载更多</button>}
      </details>}
      <div className="agent-messages" role="log" aria-label="助手对话" aria-live="polite">
        {agent.messages.length === 0 && <p className="agent-empty">开启助手后，可以在训练前、中、后继续同一个会话。</p>}
        {agent.messages.map((message, index) => <article key={index} className={`agent-message agent-message--${message.role}`}><small>{message.role === 'user' ? '你' : '助手'}</small><p>{message.content}</p></article>)}
      </div>
      <form className="agent-compose" onSubmit={event => { event.preventDefault(); void send() }}>
        <label htmlFor="agent-message">消息</label>
        <textarea id="agent-message" rows={3} maxLength={2000} value={draft} onChange={event => setDraft(event.target.value)} placeholder="和助手聊聊…" disabled={sending || !['ready','running'].includes(agent.state)} />
        <button className="agent-primary" type="submit" disabled={busy || sending || !['ready','running'].includes(agent.state) || !draft.trim()}>发送</button>
      </form>
    </aside>}
  </div>
}
