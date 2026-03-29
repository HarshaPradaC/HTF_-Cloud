import React, { useState, useEffect, useRef, useCallback } from 'react'
import {
  AreaChart, Area, XAxis, YAxis, Tooltip,
  ReferenceLine, ResponsiveContainer
} from 'recharts'

// ─── Color tokens ─────────────────────────────────────────────────────────────
const C = {
  bg:      '#04070f',
  surface: '#080d1a',
  card:    '#0c1220',
  border:  '#131d35',
  border2: '#1a2845',
  text:    '#dde3f0',
  muted:   '#556078',
  dim:     '#2a3a5c',
  green:   '#10b981',
  amber:   '#f59e0b',
  red:     '#ef4444',
  blue:    '#3b82f6',
  cyan:    '#06b6d4',
  purple:  '#8b5cf6',
  magenta: '#c084fc',
}

// ─── Log level → color ────────────────────────────────────────────────────────
const LOG_COLOR = {
  k8s:        C.blue,
  ml:         C.magenta,
  checkpoint: C.green,
  nova:       C.cyan,
  market:     C.amber,
  success:    C.green,
  warn:       C.amber,
  error:      C.red,
  info:       C.cyan,
}

// ─── Inline styles (no css files) ────────────────────────────────────────────
const mono = { fontFamily: "'JetBrains Mono', monospace" }
const sans = { fontFamily: "'IBM Plex Sans', sans-serif" }

function px(n) { return `${n}px` }

const base = {
  display: 'flex', flexDirection: 'column',
  background: C.bg, color: C.text, height: '100vh', overflow: 'hidden',
  ...sans,
}

// ─── Tiny reusable primitives ─────────────────────────────────────────────────
function Pill({ color, children, style }) {
  return (
    <span style={{
      display: 'inline-block',
      padding: '1px 6px',
      borderRadius: 3,
      fontSize: 10,
      fontWeight: 700,
      letterSpacing: '0.05em',
      background: color + '22',
      color,
      border: `1px solid ${color}44`,
      ...mono,
      ...style,
    }}>
      {children}
    </span>
  )
}

function StatusPill({ status }) {
  const map = {
    RUNNING:   C.green,
    QUEUED:    C.muted,
    PAUSED:    C.amber,
    DONE:      C.blue,
    SCHEDULED: C.purple,
  }
  return <Pill color={map[status] || C.muted}>{status}</Pill>
}

function ModePill({ mode }) {
  const map = {
    AUTONOMOUS:     { color: C.green,  label: '🟢 AUTO' },
    NOTIFY_AND_ACT: { color: C.amber,  label: '🟡 NOTIFY' },
    ASK_PERMISSION: { color: C.red,    label: '🔴 HUMAN' },
  }
  const { color, label } = map[mode] || { color: C.muted, label: mode }
  return <Pill color={color}>{label}</Pill>
}

function Btn({ children, color = C.cyan, onClick, small, style }) {
  const [hover, setHover] = useState(false)
  return (
    <button
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        background: hover ? color + '22' : 'transparent',
        border: `1px solid ${color}55`,
        color: hover ? color : color + 'cc',
        borderRadius: 4,
        padding: small ? '3px 10px' : '5px 14px',
        fontSize: small ? 11 : 12,
        cursor: 'pointer',
        fontFamily: "'IBM Plex Sans', sans-serif",
        fontWeight: 600,
        letterSpacing: '0.04em',
        transition: 'all 0.15s',
        whiteSpace: 'nowrap',
        ...style,
      }}
    >
      {children}
    </button>
  )
}

// ─── Custom tooltip for Recharts ──────────────────────────────────────────────
function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  return (
    <div style={{
      background: C.card,
      border: `1px solid ${C.border2}`,
      borderRadius: 4,
      padding: '6px 10px',
      fontSize: 11,
      ...mono,
    }}>
      <div style={{ color: C.muted, marginBottom: 3 }}>{label}</div>
      {payload.map((p, i) => (
        <div key={i} style={{ color: p.color }}>
          {p.name}: {p.value?.toFixed(1)}%
        </div>
      ))}
    </div>
  )
}

// ─── Utilization arc gauge ────────────────────────────────────────────────────
function UtilGauge({ pct }) {
  const radius = 54
  const cx = 70, cy = 70
  const startAngle = 225
  const endAngle   = -45
  const totalArc   = 270
  const toRad = (d) => (d * Math.PI) / 180
  const arc   = (angle, r) => ({
    x: cx + r * Math.cos(toRad(angle)),
    y: cy - r * Math.sin(toRad(angle)),
  })
  const clampPct = Math.min(100, Math.max(0, pct))
  const fillArc  = (clampPct / 100) * totalArc
  const start    = arc(startAngle, radius)
  const endBg    = arc(endAngle,   radius)
  const endFill  = arc(startAngle - fillArc, radius)
  const large    = fillArc > 180 ? 1 : 0
  const largeBg  = totalArc > 180 ? 1 : 0

  const color =
    clampPct >= 80 ? C.red :
    clampPct >= 60 ? C.amber :
    C.green

  const trackPath =
    `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeBg} 0 ${endBg.x} ${endBg.y}`
  const fillPath = fillArc > 0
    ? `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${large} 0 ${endFill.x} ${endFill.y}`
    : ''

  return (
    <svg width={140} height={100} style={{ display: 'block', margin: '0 auto' }}>
      <path d={trackPath} fill="none" stroke={C.border2} strokeWidth={8} strokeLinecap="round" />
      {fillPath && (
        <path
          d={fillPath}
          fill="none"
          stroke={color}
          strokeWidth={8}
          strokeLinecap="round"
          style={{ filter: `drop-shadow(0 0 6px ${color}88)` }}
        />
      )}
      <text x={cx} y={cy + 6} textAnchor="middle"
        style={{ ...mono, fontSize: 22, fontWeight: 700, fill: color }}>
        {clampPct.toFixed(0)}%
      </text>
      <text x={cx} y={cy + 20} textAnchor="middle"
        style={{ ...sans, fontSize: 9, fill: C.muted, letterSpacing: '0.08em' }}>
        CLUSTER UTIL
      </text>
    </svg>
  )
}

// ─── SpotBar ──────────────────────────────────────────────────────────────────
function SpotBar({ usedCores, capCores, spotPct, totalCores }) {
  const barPct = Math.min(100, (usedCores / capCores) * 100)
  const barColor = barPct >= 90 ? C.red : barPct >= 70 ? C.amber : C.cyan

  return (
    <div style={{ padding: '8px 12px', borderTop: `1px solid ${C.border}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
        <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em',
                       color: C.cyan, ...mono }}>SPOT POOL</span>
        <span style={{ fontSize: 10, color: barColor, ...mono }}>
          {usedCores}c / {capCores}c · {spotPct.toFixed(1)}%
        </span>
      </div>
      <div style={{
        height: 4, background: C.border2, borderRadius: 2, overflow: 'hidden'
      }}>
        <div style={{
          height: '100%',
          width: `${barPct}%`,
          background: barColor,
          borderRadius: 2,
          transition: 'width 0.6s ease, background 0.3s',
          boxShadow: `0 0 8px ${barColor}88`,
        }} />
      </div>
      <div style={{ fontSize: 9, color: C.dim, marginTop: 3, ...mono }}>
        blast radius cap: spot ≤ 40% of cluster
      </div>
    </div>
  )
}

// ─── Progress bar ─────────────────────────────────────────────────────────────
function ProgressBar({ pct, color = C.green }) {
  return (
    <div style={{ height: 3, background: C.border2, borderRadius: 2,
                  overflow: 'hidden', marginTop: 4 }}>
      <div style={{
        height: '100%',
        width: `${pct}%`,
        background: color,
        borderRadius: 2,
        transition: 'width 0.8s ease',
        boxShadow: `0 0 6px ${color}66`,
      }} />
    </div>
  )
}

// ─── Job card ─────────────────────────────────────────────────────────────────
function JobCard({ job }) {
  const isRunning   = job.status === 'RUNNING'
  const isPaused    = job.status === 'PAUSED'
  const isScheduled = job.status === 'SCHEDULED'
  const isDone      = job.status === 'DONE'

  const borderColor =
    isPaused    ? C.amber + '88' :
    isRunning   ? C.green + '44' :
    isScheduled ? C.purple + '44' :
    C.border

  return (
    <div style={{
      background: C.card,
      border: `1px solid ${borderColor}`,
      borderRadius: 5,
      padding: '9px 11px',
      marginBottom: 6,
      transition: 'border-color 0.3s',
    }}>
      {/* Row 1: name + badges + status */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 5,
                    flexWrap: 'wrap', marginBottom: 3 }}>
        <span style={{ fontWeight: 600, fontSize: 12, color: C.text, flex: 1,
                       minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
                       whiteSpace: 'nowrap' }}>
          {job.name}
        </span>
        {job.priority === 'high' && <Pill color={C.red}>HIGH</Pill>}
        {job.deadline === 'today' && <Pill color={C.amber}>TODAY</Pill>}
        {job.deadline === 'friday' && <Pill color={C.amber}>FRI</Pill>}
        <Pill color={C.blue} style={{ ...mono }}>
          {job.bid_multiplier.toFixed(1)}x
        </Pill>
        <StatusPill status={job.status} />
      </div>

      {/* Row 2: metadata */}
      <div style={{ fontSize: 10, color: C.muted, marginBottom: isRunning || isPaused ? 4 : 0 }}>
        {job.submitter} · {job.cores}c/{job.ram_gb}GB · {job.team}
      </div>

      {/* Running: progress */}
      {isRunning && (
        <div>
          <ProgressBar pct={job.progress} color={C.green} />
          <div style={{ display: 'flex', justifyContent: 'space-between',
                        marginTop: 3, fontSize: 10, color: C.muted, ...mono }}>
            <span>{job.progress.toFixed(1)}% complete</span>
            {job.checkpoint_epoch > 0 &&
              <span style={{ color: C.green }}>💾 epoch {job.checkpoint_epoch}</span>}
          </div>
        </div>
      )}

      {/* Paused: saved progress */}
      {isPaused && (
        <div>
          <ProgressBar pct={job.paused_progress} color={C.amber} />
          <div style={{ fontSize: 10, color: C.amber, marginTop: 3, ...mono }}>
            ⏸ saved {job.paused_progress.toFixed(1)}%
            {job.checkpoint_epoch > 0 && ` · epoch ${job.checkpoint_epoch}`}
          </div>
        </div>
      )}

      {/* Scheduled */}
      {isScheduled && job.scheduled_for && (
        <div style={{ fontSize: 10, color: C.purple, marginTop: 3, ...mono }}>
          ⏰ {job.scheduled_for}
        </div>
      )}
    </div>
  )
}

// ─── Decision row ─────────────────────────────────────────────────────────────
function DecisionRow({ dec }) {
  const actionColor =
    dec.action.includes('PREEMPT')      ? C.amber :
    dec.action.includes('ASK')          ? C.red :
    dec.action.includes('STARTED')      ? C.green :
    dec.action.includes('COMPLETED')    ? C.blue :
    dec.action.includes('RESUMED')      ? C.cyan :
    dec.action.includes('SCHEDULED')    ? C.purple :
    dec.action.includes('BLAST')        ? C.red :
    C.muted

  return (
    <div style={{
      borderBottom: `1px solid ${C.border}`,
      padding: '7px 10px',
      display: 'flex',
      flexDirection: 'column',
      gap: 3,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ color: actionColor, fontWeight: 700, fontSize: 11,
                       ...mono, minWidth: 140 }}>
          {dec.action}
        </span>
        <span style={{ flex: 1, fontSize: 11, color: C.text, overflow: 'hidden',
                       textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {dec.job_name}
        </span>
        <ModePill mode={dec.mode} />
        <span style={{ fontSize: 10, color: dec.risk_score > 60 ? C.red :
                       dec.risk_score > 30 ? C.amber : C.green, ...mono, minWidth: 40 }}>
          {dec.risk_score}/100
        </span>
      </div>
      <div style={{ fontSize: 10, color: C.muted, paddingLeft: 2, lineHeight: 1.4 }}>
        {dec.reason}
      </div>
    </div>
  )
}

// ─── Terminal log line ────────────────────────────────────────────────────────
function LogLine({ entry }) {
  const color = LOG_COLOR[entry.level] || C.muted
  return (
    <div style={{ display: 'flex', gap: 8, fontSize: 11, lineHeight: '18px', ...mono }}>
      <span style={{ color: C.dim, minWidth: 80 }}>{entry.ts}</span>
      <span style={{
        color,
        minWidth: 110,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}>
        [{entry.component}]
      </span>
      <span style={{ color: C.text + 'cc', flex: 1, wordBreak: 'break-word' }}>
        {entry.message}
      </span>
    </div>
  )
}

// ─── Chat bubble ──────────────────────────────────────────────────────────────
function ChatBubble({ msg }) {
  const isUser = msg.role === 'user'
  return (
    <div style={{
      display: 'flex',
      justifyContent: isUser ? 'flex-end' : 'flex-start',
      marginBottom: 8,
    }}>
      {!isUser && (
        <span style={{ marginRight: 6, fontSize: 14, alignSelf: 'flex-start',
                       marginTop: 2 }}>⚡</span>
      )}
      <div style={{
        maxWidth: '78%',
        background: isUser ? C.border2 : C.card,
        border: `1px solid ${isUser ? C.border2 : C.border}`,
        borderRadius: isUser ? '10px 10px 2px 10px' : '10px 10px 10px 2px',
        padding: '7px 11px',
        fontSize: 12,
        color: C.text,
        lineHeight: 1.5,
      }}>
        {msg.text}
      </div>
    </div>
  )
}

// ─── Approval Modal ───────────────────────────────────────────────────────────
function ApprovalModal({ pending, onApprove, onNova, onReject }) {
  const [seconds, setSeconds] = useState(300)
  const [pulse, setPulse]     = useState(false)

  useEffect(() => {
    if (!pending) return
    setSeconds(300)
    const id = setInterval(() => setSeconds(s => {
      if (s <= 1) { clearInterval(id); return 0 }
      return s - 1
    }), 1000)
    return () => clearInterval(id)
  }, [pending])

  useEffect(() => {
    if (seconds === 0) setPulse(true)
  }, [seconds])

  if (!pending) return null

  const mm = String(Math.floor(seconds / 60)).padStart(2, '0')
  const ss = String(seconds % 60).padStart(2, '0')
  const timerColor = seconds < 60 ? C.red : seconds < 120 ? C.amber : C.muted
  const urgent = seconds < 30

  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: 'rgba(4,7,15,0.88)',
      backdropFilter: 'blur(4px)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 1000,
    }}>
      <div style={{
        background: C.card,
        border: `2px solid ${C.red}`,
        borderRadius: 8,
        boxShadow: `0 0 40px ${C.red}44, 0 0 80px ${C.red}22`,
        width: 560,
        maxWidth: '95vw',
        padding: '22px 24px',
        animation: urgent ? 'urgentPulse 0.6s ease-in-out infinite' : 'none',
      }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center',
                      justifyContent: 'space-between', marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{
              fontSize: 18,
              animation: 'blink 1s step-end infinite',
            }}>🔴</span>
            <span style={{
              color: C.red, fontWeight: 700, fontSize: 14,
              letterSpacing: '0.1em', ...sans,
            }}>
              HUMAN APPROVAL REQUIRED
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 11, color: C.muted, ...mono }}>
              risk {pending.risk_score}/100
            </span>
            <span style={{ ...mono, fontSize: 14, fontWeight: 700, color: timerColor }}>
              {mm}:{ss}
            </span>
          </div>
        </div>

        {/* Proposed action */}
        <div style={{
          background: C.surface,
          border: `1px solid ${C.border2}`,
          borderRadius: 5,
          padding: '10px 14px',
          marginBottom: 12,
          fontSize: 12,
          color: C.text,
          ...mono,
        }}>
          <span style={{ color: C.muted, marginRight: 8 }}>PROPOSED ACTION</span>
          {pending.reason}
        </div>

        {/* Consequences */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr',
                      gap: 10, marginBottom: 12 }}>
          <div style={{
            background: C.green + '0f',
            border: `1px solid ${C.green}44`,
            borderRadius: 5, padding: '9px 12px',
          }}>
            <div style={{ color: C.green, fontWeight: 700, fontSize: 10,
                          letterSpacing: '0.08em', marginBottom: 4 }}>
              ✓ IF APPROVED
            </div>
            <div style={{ fontSize: 11, color: C.text + 'cc', lineHeight: 1.4 }}>
              {pending.consequence_approve || 'Job will start immediately.'}
            </div>
          </div>
          <div style={{
            background: C.red + '0f',
            border: `1px solid ${C.red}44`,
            borderRadius: 5, padding: '9px 12px',
          }}>
            <div style={{ color: C.red, fontWeight: 700, fontSize: 10,
                          letterSpacing: '0.08em', marginBottom: 4 }}>
              ✗ IF REJECTED
            </div>
            <div style={{ fontSize: 11, color: C.text + 'cc', lineHeight: 1.4 }}>
              {pending.consequence_reject || 'Job stays queued.'}
            </div>
          </div>
        </div>

        {/* NOVA suggestion */}
        {pending.suggestion && (
          <div style={{
            background: C.cyan + '0f',
            border: `1px solid ${C.cyan}44`,
            borderRadius: 5, padding: '9px 12px',
            marginBottom: 16,
          }}>
            <div style={{ color: C.cyan, fontWeight: 700, fontSize: 10,
                          letterSpacing: '0.08em', marginBottom: 4 }}>
              💡 NOVA'S SAFER SUGGESTION
            </div>
            <div style={{ fontSize: 11, color: C.text + 'cc', lineHeight: 1.4 }}>
              {pending.suggestion}
            </div>
          </div>
        )}

        {/* Buttons */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
          <button onClick={onApprove} style={modalBtnStyle(C.green, urgent)}>
            ✓ APPROVE
          </button>
          <button onClick={onNova} style={modalBtnStyle(C.cyan, urgent)}>
            USE NOVA'S SUGGESTION
          </button>
          <button onClick={onReject} style={modalBtnStyle(C.red, urgent)}>
            ✗ REJECT
          </button>
        </div>
      </div>

      <style>{`
        @keyframes blink { 0%,100%{opacity:1} 50%{opacity:0.2} }
        @keyframes urgentPulse {
          0%,100% { box-shadow: 0 0 40px ${C.red}44, 0 0 80px ${C.red}22; }
          50%      { box-shadow: 0 0 60px ${C.red}88, 0 0 120px ${C.red}44; }
        }
        @keyframes dotBlink { 0%,100%{opacity:1} 50%{opacity:0.2} }
        @keyframes liveBlink { 0%,100%{opacity:1} 50%{opacity:0.3} }
      `}</style>
    </div>
  )
}

function modalBtnStyle(color, urgent) {
  return {
    background: 'transparent',
    border: `1px solid ${color}66`,
    color,
    borderRadius: 5,
    padding: '10px',
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
    fontFamily: "'IBM Plex Sans', sans-serif",
    letterSpacing: '0.06em',
    transition: 'all 0.15s',
    animation: urgent ? `urgentBtnPulse_${color.replace('#','')} 0.6s ease-in-out infinite` : 'none',
  }
}

// ─── Mode cards ───────────────────────────────────────────────────────────────
function ModeCard({ icon, label, range, desc, color, active }) {
  return (
    <div style={{
      background: C.card,
      border: `1px solid ${active ? color + '88' : C.border}`,
      borderRadius: 5,
      padding: '10px 12px',
      marginBottom: 6,
      boxShadow: active ? `0 0 12px ${color}22` : 'none',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <span>{icon}</span>
        <span style={{ fontWeight: 700, fontSize: 12, color }}>{label}</span>
        <span style={{ fontSize: 10, color: C.muted, ...mono, marginLeft: 'auto' }}>
          risk {range}
        </span>
      </div>
      <div style={{ fontSize: 11, color: C.muted, lineHeight: 1.4 }}>{desc}</div>
    </div>
  )
}

// ─── Savings counter ──────────────────────────────────────────────────────────
function SavingsCounter({ dollars }) {
  const fmt = dollars.toLocaleString('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 0
  })
  return (
    <span style={{
      fontSize: 11, color: C.green, ...mono, fontWeight: 700,
    }}>
      ↑ {fmt} recovered this session
    </span>
  )
}

// ─── Main App ─────────────────────────────────────────────────────────────────
export default function App() {
  const [state, setState]           = useState(null)
  const [history, setHistory]       = useState([])
  const [logs, setLogs]             = useState([])
  const [centerTab, setCenterTab]   = useState('jobs')
  const [rightTab, setRightTab]     = useState('logs')
  const [chatMsgs, setChatMsgs]     = useState([])
  const [chatInput, setChatInput]   = useState('')
  const [chatLoading, setChatLoading] = useState(false)
  const logsEndRef = useRef(null)
  const wsRef      = useRef(null)
  const reconnectTimer = useRef(null)

  // ── WebSocket ──────────────────────────────────────────────────────────────
  const connect = useCallback(() => {
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${window.location.host}/ws`)
    wsRef.current = ws

    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.type === 'init') {
        setState(msg.state)
        setHistory(msg.history || [])
        setLogs(msg.logs || [])
      } else if (msg.type === 'state') {
        setState(msg.state)
        setHistory(msg.history || [])
      } else if (msg.type === 'log') {
        setLogs(prev => {
          const next = [...prev, msg.entry]
          return next.slice(-200)
        })
      }
    }

    ws.onclose = () => {
      reconnectTimer.current = setTimeout(connect, 2000)
    }
    ws.onerror = () => ws.close()
  }, [])

  useEffect(() => {
    connect()
    return () => {
      wsRef.current?.close()
      clearTimeout(reconnectTimer.current)
    }
  }, [connect])

  // Auto-scroll logs
  useEffect(() => {
    if (rightTab === 'logs') {
      logsEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [logs, rightTab])

  // ── API helpers ────────────────────────────────────────────────────────────
  const post = (path) => fetch(`/api${path}`, { method: 'POST' })

  const sendChat = async (text) => {
    if (!text.trim() || chatLoading) return
    setChatMsgs(m => [...m, { role: 'user', text }])
    setChatInput('')
    setChatLoading(true)
    try {
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: text }),
      })
      const d = await r.json()
      setChatMsgs(m => [...m, { role: 'nova', text: d.response }])
    } catch {
      setChatMsgs(m => [...m, {
        role: 'nova',
        text: 'Connection error — backend may be starting up.'
      }])
    }
    setChatLoading(false)
  }

  if (!state) {
    return (
      <div style={{
        ...base, alignItems: 'center', justifyContent: 'center',
        gap: 12,
      }}>
        <div style={{ color: C.cyan, fontSize: 24, ...mono, fontWeight: 700,
                      letterSpacing: '0.1em' }}>NOVA</div>
        <div style={{ color: C.muted, fontSize: 12 }}>
          Connecting to backend...
        </div>
      </div>
    )
  }

  const cl    = state.cluster
  const jobs  = state.jobs || []
  const decs  = state.decisions || []
  const pending = state.pending_decision

  const counts = state.job_counts || {}

  const QUICK = [
    'Why did tax report run first?',
    'Why are Fraud + Rec Model waiting?',
    'Explain blast radius cap',
    'What triggers the red modal?',
    'How does preemption work?',
  ]

  return (
    <div style={base}>
      {/* ── HEADER ─────────────────────────────────────────────────────────── */}
      <div style={{
        height: 44,
        background: C.surface,
        borderBottom: `1px solid ${C.border}`,
        display: 'flex',
        alignItems: 'center',
        padding: '0 14px',
        gap: 16,
        flexShrink: 0,
      }}>
        {/* Wordmark */}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span style={{
            ...mono, fontSize: 18, fontWeight: 700,
            background: `linear-gradient(90deg, ${C.cyan}, ${C.purple})`,
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            letterSpacing: '0.15em',
          }}>NOVA</span>
          <span style={{ fontSize: 10, color: C.muted, letterSpacing: '0.06em' }}>
            Agentic Internal Spot Market Scheduler
          </span>
        </div>

        <div style={{ flex: 1 }} />

        {/* Savings */}
        <SavingsCounter dollars={state.savings_dollars || 0} />

        {/* Conservative mode */}
        {cl.conservative_mode && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 5,
            padding: '2px 8px',
            background: C.red + '22',
            border: `1px solid ${C.red}66`,
            borderRadius: 3,
            animation: 'urgentPulse 1s ease-in-out infinite',
          }}>
            <span style={{ color: C.red, fontSize: 10, fontWeight: 700,
                           letterSpacing: '0.08em' }}>
              ⚠ CONSERVATIVE MODE
            </span>
          </div>
        )}

        {/* Prometheus status */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span style={{
            width: 7, height: 7, borderRadius: '50%',
            background: cl.prometheus_healthy ? C.green : C.red,
            display: 'inline-block',
            boxShadow: `0 0 6px ${cl.prometheus_healthy ? C.green : C.red}`,
            animation: 'dotBlink 2s ease-in-out infinite',
          }} />
          <span style={{ fontSize: 10, color: C.muted, ...mono }}>
            {cl.prometheus_healthy ? 'prometheus · healthy' : 'prometheus · DOWN'}
          </span>
        </div>

        {/* LIVE */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span style={{
            width: 6, height: 6, borderRadius: '50%',
            background: C.green, display: 'inline-block',
            animation: 'liveBlink 1.2s ease-in-out infinite',
            boxShadow: `0 0 5px ${C.green}`,
          }} />
          <span style={{ fontSize: 10, color: C.green, fontWeight: 700, ...mono }}>
            LIVE
          </span>
        </div>
      </div>

      {/* ── DEMO CONTROLS ──────────────────────────────────────────────────── */}
      <div style={{
        background: C.surface,
        borderBottom: `1px solid ${C.border}`,
        padding: '5px 14px',
        display: 'flex',
        gap: 6,
        flexShrink: 0,
        flexWrap: 'wrap',
        alignItems: 'center',
      }}>
        <span style={{ fontSize: 10, color: C.muted, marginRight: 4,
                       letterSpacing: '0.08em' }}>DEMO</span>
        <Btn small color={C.green} onClick={() => post('/demo/load-jobs')}>
          ▶ Load 5 Jobs
        </Btn>
        <Btn small color={C.blue} onClick={() => post('/demo/lunch-dip')}>
          ↓ Lunch Dip
        </Btn>
        <Btn small color={C.red} onClick={() => post('/demo/production-spike')}>
          ↑ Prod Spike
        </Btn>
        <Btn small color={C.amber} onClick={() => post('/demo/add-high-priority')}>
          ★ Add HIGH Priority
        </Btn>
        <Btn small color={C.red} style={{ fontWeight: 800 }}
          onClick={() => post('/demo/trigger-critical')}>
          🔴 Trigger Critical
        </Btn>
        <Btn small color={C.red} onClick={() => post('/demo/prometheus-down')}>
          ⚠ Prometheus Down
        </Btn>
        <Btn small color={C.green} onClick={() => post('/demo/prometheus-recovered')}>
          ✓ Prometheus Back
        </Btn>
      </div>

      {/* ── THREE-COLUMN BODY ───────────────────────────────────────────────── */}
      <div style={{
        flex: 1,
        display: 'grid',
        gridTemplateColumns: '220px 1fr 340px',
        gap: 0,
        overflow: 'hidden',
        minHeight: 0,
      }}>

        {/* ─── LEFT COLUMN ─────────────────────────────────────────────────── */}
        <div style={{
          borderRight: `1px solid ${C.border}`,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}>
          {/* Gauge */}
          <div style={{ padding: '12px 0 4px', flexShrink: 0 }}>
            <UtilGauge pct={cl.utilization_pct} />
          </div>

          {/* Job counts */}
          <div style={{
            display: 'grid', gridTemplateColumns: '1fr 1fr',
            gap: 0, borderTop: `1px solid ${C.border}`,
            borderBottom: `1px solid ${C.border}`,
            flexShrink: 0,
          }}>
            {[
              ['RUNNING',   counts.RUNNING   || 0, C.green],
              ['QUEUED',    counts.QUEUED    || 0, C.muted],
              ['PAUSED',    counts.PAUSED    || 0, C.amber],
              ['DONE',      counts.DONE      || 0, C.blue],
            ].map(([label, n, color], i) => (
              <div key={label} style={{
                padding: '8px 0',
                textAlign: 'center',
                borderRight: i % 2 === 0 ? `1px solid ${C.border}` : 'none',
                borderBottom: i < 2 ? `1px solid ${C.border}` : 'none',
              }}>
                <div style={{ fontSize: 20, fontWeight: 700, color, ...mono }}>
                  {n}
                </div>
                <div style={{ fontSize: 9, color: C.muted, letterSpacing: '0.08em' }}>
                  {label}
                </div>
              </div>
            ))}
          </div>

          {/* Spot bar */}
          <SpotBar
            usedCores={cl.spot_used_cores}
            capCores={cl.spot_cap_cores}
            spotPct={cl.spot_pct}
            totalCores={cl.total_cores}
          />

          {/* Free capacity */}
          <div style={{
            padding: '5px 12px',
            fontSize: 10,
            color: C.muted,
            ...mono,
            borderBottom: `1px solid ${C.border}`,
            flexShrink: 0,
          }}>
            <span style={{ color: C.text }}>
              {cl.free_cores}c
            </span>
            {' · '}
            <span style={{ color: C.text }}>
              {cl.free_ram_gb}GB
            </span>
            {' free'}
          </div>

          {/* Dual chart */}
          <div style={{ flex: 1, minHeight: 0, padding: '8px 4px 4px' }}>
            <div style={{
              fontSize: 9, color: C.muted, letterSpacing: '0.08em',
              paddingLeft: 8, marginBottom: 4,
            }}>
              UTILIZATION HISTORY
            </div>
            <ResponsiveContainer width="100%" height="90%">
              <AreaChart data={history}
                margin={{ top: 4, right: 6, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="gUtil" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%"  stopColor={C.purple} stopOpacity={0.4} />
                    <stop offset="95%" stopColor={C.purple} stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="gSpot" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%"  stopColor={C.cyan} stopOpacity={0.3} />
                    <stop offset="95%" stopColor={C.cyan} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="t" hide />
                <YAxis domain={[0, 100]} tick={{ fontSize: 8, fill: C.muted }}
                       tickLine={false} axisLine={false} />
                <Tooltip content={<ChartTooltip />} />
                <ReferenceLine y={40} stroke={C.amber} strokeDasharray="3 3"
                               strokeOpacity={0.5} />
                <ReferenceLine y={80} stroke={C.red} strokeDasharray="3 3"
                               strokeOpacity={0.5} />
                <Area type="monotoneX" dataKey="util" name="util %"
                      stroke={C.purple} strokeWidth={1.5}
                      fill="url(#gUtil)"
                      isAnimationActive animationDuration={600} dot={false} />
                <Area type="monotoneX" dataKey="spot" name="spot %"
                      stroke={C.cyan} strokeWidth={1.5} strokeDasharray="4 2"
                      fill="url(#gSpot)"
                      isAnimationActive animationDuration={600} dot={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* ─── CENTER COLUMN ────────────────────────────────────────────────── */}
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRight: `1px solid ${C.border}`,
        }}>
          {/* Tabs */}
          <div style={{
            display: 'flex',
            borderBottom: `1px solid ${C.border}`,
            flexShrink: 0,
            background: C.surface,
          }}>
            {[
              ['jobs',      `JOBS (${jobs.length})`],
              ['decisions', `DECISIONS (${decs.length})`],
              ['chat',      'NOVA CHAT'],
            ].map(([key, label]) => (
              <button key={key} onClick={() => setCenterTab(key)} style={{
                background: 'none',
                border: 'none',
                borderBottom: centerTab === key
                  ? `2px solid ${C.cyan}` : '2px solid transparent',
                color: centerTab === key ? C.cyan : C.muted,
                padding: '8px 16px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                letterSpacing: '0.06em',
                fontFamily: "'IBM Plex Sans', sans-serif",
                transition: 'color 0.15s',
              }}>
                {label}
              </button>
            ))}
          </div>

          {/* Tab content */}
          <div style={{ flex: 1, overflow: 'auto', padding: 10 }}>

            {centerTab === 'jobs' && (
              <div>
                {jobs.length === 0 && (
                  <div style={{
                    textAlign: 'center', color: C.muted,
                    padding: '40px 20px', fontSize: 12,
                  }}>
                    No jobs yet. Click <strong style={{ color: C.green }}>▶ Load 5 Jobs</strong> to begin.
                  </div>
                )}
                {jobs.map(j => <JobCard key={j.id} job={j} />)}
              </div>
            )}

            {centerTab === 'decisions' && (
              <div>
                {decs.length === 0 && (
                  <div style={{
                    textAlign: 'center', color: C.muted,
                    padding: '40px 20px', fontSize: 12,
                  }}>
                    No decisions yet.
                  </div>
                )}
                {decs.map(d => <DecisionRow key={d.id} dec={d} />)}
              </div>
            )}

            {centerTab === 'chat' && (
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                {/* Quick pills */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5,
                              marginBottom: 12 }}>
                  {QUICK.map(q => (
                    <button key={q} onClick={() => sendChat(q)} style={{
                      background: C.border2,
                      border: `1px solid ${C.border2}`,
                      borderRadius: 12,
                      color: C.muted,
                      fontSize: 10,
                      padding: '3px 9px',
                      cursor: 'pointer',
                      fontFamily: "'IBM Plex Sans', sans-serif",
                      transition: 'all 0.15s',
                    }}>
                      {q}
                    </button>
                  ))}
                </div>

                {/* Messages */}
                <div style={{ flex: 1, overflow: 'auto', marginBottom: 10 }}>
                  {chatMsgs.length === 0 && (
                    <div style={{ color: C.muted, fontSize: 11, textAlign: 'center',
                                  padding: '20px 0' }}>
                      ⚡ Ask NOVA anything about the cluster
                    </div>
                  )}
                  {chatMsgs.map((m, i) => <ChatBubble key={i} msg={m} />)}
                  {chatLoading && (
                    <div style={{ color: C.cyan, fontSize: 11, padding: '4px 0' }}>
                      ⚡ NOVA is thinking...
                    </div>
                  )}
                </div>

                {/* Input */}
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    value={chatInput}
                    onChange={e => setChatInput(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && sendChat(chatInput)}
                    placeholder="Ask NOVA about the cluster..."
                    style={{
                      flex: 1,
                      background: C.surface,
                      border: `1px solid ${C.border2}`,
                      borderRadius: 4,
                      color: C.text,
                      padding: '6px 10px',
                      fontSize: 12,
                      fontFamily: "'IBM Plex Sans', sans-serif",
                      outline: 'none',
                    }}
                  />
                  <Btn small color={C.cyan} onClick={() => sendChat(chatInput)}>
                    Send
                  </Btn>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ─── RIGHT COLUMN ─────────────────────────────────────────────────── */}
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}>
          {/* Tabs */}
          <div style={{
            display: 'flex',
            borderBottom: `1px solid ${C.border}`,
            flexShrink: 0,
            background: C.surface,
          }}>
            {[
              ['modes', 'DECISION MODES'],
              ['logs',  'SYSTEM LOGS'],
            ].map(([key, label]) => (
              <button key={key} onClick={() => setRightTab(key)} style={{
                background: 'none',
                border: 'none',
                borderBottom: rightTab === key
                  ? `2px solid ${C.cyan}` : '2px solid transparent',
                color: rightTab === key ? C.cyan : C.muted,
                padding: '8px 14px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                letterSpacing: '0.06em',
                fontFamily: "'IBM Plex Sans', sans-serif",
                transition: 'color 0.15s',
              }}>
                {label}
              </button>
            ))}
          </div>

          <div style={{ flex: 1, overflow: 'auto', minHeight: 0 }}>

            {rightTab === 'modes' && (
              <div style={{ padding: 10 }}>
                <ModeCard
                  icon="🟢" label="AUTONOMOUS" range="0–30"
                  color={C.green}
                  active={decs.some(d => d.mode === 'AUTONOMOUS')}
                  desc="Act immediately. Template explanation. No human contact. Routine off-hours scheduling, resumable jobs with valid checkpoints."
                />
                <ModeCard
                  icon="🟡" label="NOTIFY & ACT" range="31–60"
                  color={C.amber}
                  active={decs.some(d => d.mode === 'NOTIFY_AND_ACT')}
                  desc="Act + send Slack notification to #nova-ops. Business hours, elevated utilization, or mid-sized preemption costs."
                />
                <ModeCard
                  icon="🔴" label="ASK PERMISSION" range="61+"
                  color={C.red}
                  active={!!pending}
                  desc="STOP. Show human approval UI. Wait up to 5 min. Non-resumable jobs, production namespace, extreme utilization."
                />
                <div style={{
                  background: C.cyan + '0f',
                  border: `1px solid ${C.cyan}33`,
                  borderRadius: 5,
                  padding: '10px 12px',
                  marginBottom: 6,
                }}>
                  <div style={{ color: C.cyan, fontWeight: 700, fontSize: 11,
                                marginBottom: 4 }}>
                    ⚡ PROMETHEUS FAILSAFE
                  </div>
                  <div style={{ fontSize: 11, color: C.muted, lineHeight: 1.4 }}>
                    If Prometheus unreachable → conservative mode → queue frozen →
                    no preemptions. Resumes when observability restores.
                  </div>
                </div>

                {/* Live decision feed */}
                <div style={{
                  borderTop: `1px solid ${C.border}`,
                  paddingTop: 8,
                  marginTop: 4,
                }}>
                  <div style={{ fontSize: 9, color: C.muted, marginBottom: 6,
                                letterSpacing: '0.08em' }}>
                    RECENT DECISIONS
                  </div>
                  {decs.slice(0, 10).map(d => (
                    <div key={d.id} style={{
                      display: 'flex', alignItems: 'center', gap: 6,
                      padding: '3px 0',
                      borderBottom: `1px solid ${C.border}`,
                      fontSize: 10,
                    }}>
                      <span style={{
                        width: 7, height: 7, borderRadius: '50%',
                        background:
                          d.mode === 'AUTONOMOUS'     ? C.green :
                          d.mode === 'NOTIFY_AND_ACT' ? C.amber : C.red,
                        flexShrink: 0,
                      }} />
                      <span style={{ color: C.muted, ...mono, minWidth: 50 }}>
                        {d.risk_score}/100
                      </span>
                      <span style={{ color: C.text, flex: 1, overflow: 'hidden',
                                     textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {d.action} — {d.job_name}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {rightTab === 'logs' && (
              <div style={{
                padding: '8px 10px',
                background: C.bg,
                minHeight: '100%',
              }}>
                {logs.map((entry, i) => (
                  <LogLine key={i} entry={entry} />
                ))}
                <div ref={logsEndRef} />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── APPROVAL MODAL ─────────────────────────────────────────────────── */}
      <ApprovalModal
        pending={pending}
        onApprove={() => post('/approval/approve')}
        onNova={()    => post('/approval/nova-suggestion')}
        onReject={() => post('/approval/reject')}
      />

      <style>{`
        @keyframes blink { 0%,100%{opacity:1} 50%{opacity:0.2} }
        @keyframes dotBlink { 0%,100%{opacity:1} 50%{opacity:0.3} }
        @keyframes liveBlink { 0%,100%{opacity:1} 50%{opacity:0.2} }
        @keyframes urgentPulse {
          0%,100% { box-shadow: 0 0 40px ${C.red}44, 0 0 80px ${C.red}22; }
          50%      { box-shadow: 0 0 60px ${C.red}88, 0 0 120px ${C.red}44; }
        }
        button:hover { opacity: 0.9; }
      `}</style>
    </div>
  )
}
