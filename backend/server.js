// DEMO: Node.js simulates Go controller behavior.
// Production: Go controller-runtime, real K8s APIs, trained Prophet+XGBoost models.

import express from 'express'
import cors    from 'cors'
import { WebSocketServer } from 'ws'
import { createServer } from 'http'
import { NOVAScheduler, Job, Status, DecisionMode } from './scheduler.js'

const app = express()
app.use(cors())
app.use(express.json())

const server = createServer(app)
const wss    = new WebSocketServer({ server, path: '/ws' })

const scheduler  = new NOVAScheduler()
const logBuffer  = []
const history    = []
const wsClients  = new Set()

// ─── Terminal colors (ANSI) ───────────────────────────────────────────────────
const C = {
  reset:   '\x1b[0m',
  k8s:     '\x1b[34m',
  ml:      '\x1b[35m',
  checkpoint:'\x1b[32m',
  nova:    '\x1b[36m',
  market:  '\x1b[33m',
  success: '\x1b[32m',
  warn:    '\x1b[33m',
  error:   '\x1b[31m',
  info:    '\x1b[36m',
  dim:     '\x1b[2m',
}
function termLog(entry) {
  const col = C[entry.level] || C.info
  console.log(
    `${C.dim}${entry.ts}${C.reset}  ${col}[${entry.component}]${C.reset}  ${entry.message}`
  )
}

// ─── Broadcast helpers ────────────────────────────────────────────────────────
function broadcast(payload) {
  const str = JSON.stringify(payload)
  for (const ws of wsClients) {
    if (ws.readyState === 1) ws.send(str)
  }
}
async function broadcastLog(entry) {
  logBuffer.push(entry)
  if (logBuffer.length > 400) logBuffer.shift()
  termLog(entry)
  broadcast({ type: 'log', entry })
}
function makeLog(level, component, message) {
  const now = new Date()
  return {
    ts: now.toTimeString().slice(0,8) + '.' + String(now.getMilliseconds()).padStart(3,'0'),
    level, component, message
  }
}

// ─── Ambient log templates ────────────────────────────────────────────────────
function ambientTemplates() {
  const st   = scheduler.getState()
  const cl   = st.cluster
  const util = cl.utilization_pct
  const spot = cl.spot_used_cores
  const cap  = cl.spot_cap_cores
  const runningCount = st.job_counts.RUNNING || 0
  const ckptCount    = st.jobs.reduce((s,j) => s + j.checkpoint_epoch, 0)
  const ckptMb       = Math.floor(128 + Math.random() * 3968)
  const cpuDelta     = +(Math.random() * 8 - 3.2).toFixed(2)
  const isoScore     = +(Math.random() * 0.17 + 0.01).toFixed(4)
  const nodeCpu      = +(util + (Math.random()*4 - 2)).toFixed(1)
  const used         = cl.used_cores, total = cl.total_cores, free = cl.free_cores
  const prom         = cl.prometheus_healthy ? 'healthy' : 'UNREACHABLE'
  const hr           = new Date().getHours(), wd = new Date().getDay()

  return [
    {level:'k8s', component:'k8s-controller',
     message:`Reconcile loop: ${runningCount} running pods, used=${used}c/${total}c, free=${free}c`},
    {level:'k8s', component:'cadvisor',
     message:`cAdvisor stats: cpu_usage=${nodeCpu}% mem_rss=17.3GB net_rx=142MB/s net_tx=38MB/s`},
    {level:'k8s', component:'cadvisor',
     message:`node/compute-04 cpu_throttle=0.0% memory_working_set=${util}%`},
    {level:'k8s', component:'kube-state',
     message:`kube-state-metrics scrape OK — pods=${total} nodes=12 pvcs=34`},
    {level:'k8s', component:'kueue-ctrl',
     message:`ClusterQueue nova-batch: admitted=${runningCount} pending=${st.job_counts.QUEUED||0} borrowing=false`},
    {level:'k8s', component:'volcano-gang',
     message:`Gang-schedule check: minMember satisfied for all active PodGroups`},
    {level:'k8s', component:'webhook',
     message:`MutatingWebhookConfiguration nova-sidecar: ready, latency=0.8ms`},
    {level:'k8s', component:'pdb-ctrl',
     message:`PodDisruptionBudget nova-batch: disruptions_allowed=${Math.max(0,runningCount-1)} current_healthy=${runningCount}`},
    {level:'ml', component:'prophet-svc',
     message:`Prophet 24h forecast updated: peak=${(util+12).toFixed(1)}% @14:30, trough=${Math.max(20,util-25).toFixed(1)}% @03:00 — confidence=0.91`},
    {level:'ml', component:'prophet-svc',
     message:`Seasonality decomposition: trend=${util}% weekly_effect=+3.2% daily_effect=${cpuDelta > 0 ? '+':''}${cpuDelta}%`},
    {level:'ml', component:'xgboost-rt',
     message:`Runtime estimate refresh: ${Math.floor(Math.random()*7)+2} active model fits, RMSE=0.${Math.floor(Math.random()*9)+11}h`},
    {level:'ml', component:'isolation-forest',
     message:`Anomaly check: cpu_delta=${cpuDelta > 0 ? '+':''}${cpuDelta}% score=${isoScore} threshold=0.15 → ${isoScore > 0.15 ? 'ANOMALY' : 'normal'}`},
    {level:'ml', component:'isolation-forest',
     message:`Feature vector: [hour=${hr}, weekday=${wd}, util=${util}, delta=${cpuDelta > 0 ? '+':''}${cpuDelta}] — seasonality-adjusted`},
    {level:'checkpoint', component:'minio-checkpoint',
     message:`MinIO heartbeat: s3://nova-checkpoints — ${ckptCount} objects, ${ckptMb}MB, latency=2ms`},
    {level:'checkpoint', component:'minio-checkpoint',
     message:`Checkpoint GC: retained last 3 epochs per job, freed ${Math.floor(Math.random()*250)+50}MB`},
    {level:'nova', component:'nova-agent',
     message:`Blast radius: spot=${spot}c / cap=${cap}c (${(spot/Math.max(1,total)*100).toFixed(1)}% of cluster) — within limit`},
    {level:'nova', component:'nova-agent',
     message:`Risk evaluator: conservative_mode=${scheduler.conservativeMode} pending_approvals=${scheduler.pendingDecision ? 1 : 0}`},
    {level:'info', component:'prometheus',
     message:`Prometheus scrape cycle complete — status=${prom} targets=47 duration=1.2s`},
    {level:'info', component:'thanos-query',
     message:`Thanos cross-cluster query OK: clusters=[dc-east, dc-west, dc-central] latency=48ms`},
    {level:'info', component:'grafana',
     message:`Grafana dashboard nova-overview: 4 panels refreshed, alerts=0 silences=0`},
    {level:'market', component:'spot-market',
     message:`Dynamic pricing update: base_rate=$0.15/core-hr spot_discount=${Math.floor(Math.random()*26)+30}% demand_factor=${(0.7+Math.random()*0.6).toFixed(2)}x`},
    {level:'market', component:'spot-market',
     message:`Team credits: analytics=847 ml-platform=612 data-eng=934 finance=1000`},
    {level:'k8s', component:'opa-policy',
     message:`OPA policy eval: nova.blast_radius PASS, nova.preemption_budget PASS, nova.namespace_isolation PASS`},
    {level:'info', component:'prometheus',
     message:`AlertManager: 0 firing alerts, inhibited=2 (maintenance window) silenced=0`},
    {level:'k8s', component:'k8s-controller',
     message:`Node pool autoscaler: scale_up=false scale_down=false utilization_threshold=80% current=${util}%`},
    {level:'ml', component:'xgboost-rt',
     message:`P95 runtime CI: [${Math.floor(Math.random()*4)+2}h, ${Math.floor(Math.random()*7)+6}h] — training_samples=${Math.floor(Math.random()*2200)+1200}`},
    {level:'checkpoint', component:'minio-checkpoint',
     message:`Presigned URL refresh: ${runningCount} active jobs, TTL=3600s, encryption=AES-256`},
    {level:'info', component:'prometheus',
     message:`NVIDIA DCGM exporter: gpu_util=${Math.floor(Math.random()*46)}% gpu_mem=${Math.floor(Math.random()*71)+10}% temp=${Math.floor(Math.random()*30)+42}C`},
    {level:'k8s', component:'kube-state',
     message:`PersistentVolumeClaim nova-scratch: capacity=500Gi used=${Math.floor(Math.random()*141)+80}Gi phase=Bound`},
    {level:'nova', component:'nova-agent',
     message:`Fairness check: teams_served_last_hour=${Math.floor(Math.random()*4)+2} max_queue_wait=${Math.floor(Math.random()*16)+3}min`},
  ]
}

// ─── Background tick (every 2s) ───────────────────────────────────────────────
function startTickLoop() {
  setInterval(async () => {
    const jitter = Math.floor(Math.random() * 7) - 3
    scheduler.cluster.usedCores = Math.max(60,
      Math.min(scheduler.cluster.totalCores - 5, scheduler.cluster.usedCores + jitter))

    const tickLogs = scheduler.tick()
    for (const e of tickLogs) await broadcastLog(e)

    const state = scheduler.getState()
    history.push({
      t:    new Date().toTimeString().slice(0,8),
      util: state.cluster.utilization_pct,
      spot: state.cluster.spot_pct,
    })
    if (history.length > 60) history.shift()

    broadcast({ type: 'state', state, history: history.slice(-30) })
  }, 2000)
}

// ─── Ambient log stream (1.6-4.2s) ───────────────────────────────────────────
function scheduleAmbient() {
  const delay = 1600 + Math.random() * 2600
  setTimeout(async () => {
    const templates = ambientTemplates()
    const pick = templates[Math.floor(Math.random() * templates.length)]
    await broadcastLog(makeLog(pick.level, pick.component, pick.message))
    scheduleAmbient()
  }, delay)
}

// ─── Demo jobs ────────────────────────────────────────────────────────────────
function makeDemoJobs() {
  const now = Date.now()
  return [
    new Job('j1','Tax Compliance Report',   'alice@corp','finance',    2, 8,  'low', 'today',  true,  1.2),
    new Job('j2','Monthly Sales Report',    'bob@corp',  'analytics',  4, 16, 'low', 'friday', true,  1.0),
    new Job('j3','Customer Churn Analysis', 'carol@corp','data-eng',   3, 12, 'low', null,     true,  0.8),
    new Job('j4','Fraud Model Retrain',     'dave@corp', 'ml-platform',32,96, 'low', null,     true,  1.0),
    new Job('j5','Recommendation Model',    'eve@corp',  'ml-platform',28,80, 'low', null,     true,  0.9),
  ]
}

// ─── Routes ───────────────────────────────────────────────────────────────────
app.get('/state', (req, res) => {
  res.json({ ...scheduler.getState(), history: history.slice(-30) })
})

app.get('/logs', (req, res) => {
  res.json(logBuffer.slice(-60))
})

app.post('/demo/load-jobs', async (req, res) => {
  for (const job of makeDemoJobs()) {
    const dec = scheduler.submitJob(job)
    await broadcastLog(makeLog('nova','nova-agent', `Submitted ${job.name} → ${dec.action}`))
  }
  for (const jname of ['Tax Compliance Report','Monthly Sales Report','Customer Churn Analysis']) {
    await broadcastLog(makeLog('k8s','webhook',
      `MutatingWebhook: injected nova-checkpoint-sidecar into ${jname}`))
    await new Promise(r => setTimeout(r, 150))
    await broadcastLog(makeLog('checkpoint','minio-checkpoint',
      `Sidecar ready: ${jname} — PyTorch hooks registered, MinIO bucket verified`))
    await new Promise(r => setTimeout(r, 100))
  }
  const state = scheduler.getState()
  broadcast({ type:'state', state, history: history.slice(-30) })
  res.json({ ok: true, decisions: scheduler.decisions.length })
})

app.post('/demo/lunch-dip', async (req, res) => {
  const steps = [12, 10, 8, 6]
  res.json({ ok: true })
  for (let i = 0; i < steps.length; i++) {
    scheduler.simulateUtilizationDrop(steps[i])
    const util = scheduler.cluster.utilizationPct()
    const entries = [
      makeLog('ml','prophet-svc',
        `Lunch-window forecast: utilization dropping to ${util.toFixed(1)}% (step ${i+1}/4) — pattern matches historical 12:00-14:00 trough`),
      makeLog('k8s','kueue-ctrl',
        `ClusterQueue nova-batch: ${steps[i]}c freed by production ramp-down, re-evaluating pending queue`),
      makeLog('nova','nova-agent',
        `Utilization at ${util.toFixed(1)}% — checking scheduled jobs for opportunistic start`),
    ]
    for (const e of entries) { await broadcastLog(e); await new Promise(r => setTimeout(r,300)) }
    const logs = []
    scheduler._tryStartScheduled(logs); scheduler._tryResumePaused(logs)
    for (const e of logs) await broadcastLog(e)
    broadcast({ type:'state', state: scheduler.getState(), history: history.slice(-30) })
    await new Promise(r => setTimeout(r, 900))
  }
})

app.post('/demo/production-spike', async (req, res) => {
  const steps = [8, 7, 6, 5]
  res.json({ ok: true })
  for (let i = 0; i < steps.length; i++) {
    scheduler.simulateProductionSpike(steps[i])
    const util = scheduler.cluster.utilizationPct()
    const cpuDelta = (3.5 + Math.random() * 4.7).toFixed(2)
    const isoScore = (0.17 + Math.random() * 0.14).toFixed(4)
    const entries = [
      makeLog('ml','isolation-forest',
        `ANOMALY DETECTED: cpu_delta=+${cpuDelta}% score=${isoScore} > threshold=0.15 — NOT Monday-morning seasonality`),
      makeLog('warn','prometheus',
        `AlertManager: nova_production_spike FIRING — utilization=${util.toFixed(1)}% step=${i+1}/4`),
      makeLog('k8s','k8s-controller',
        `Production namespace pressure: ${steps[i]}c reclaimed, spot pool contracting to maintain SLA`),
    ]
    for (const e of entries) { await broadcastLog(e); await new Promise(r => setTimeout(r,250)) }
    broadcast({ type:'state', state: scheduler.getState(), history: history.slice(-30) })
    await new Promise(r => setTimeout(r, 800))
  }
})

app.post('/demo/add-high-priority', async (req, res) => {
  const job = new Job('j6','Board Presentation Export','cfo@corp','finance',
                      6,20,'high','today',false,2.0)
  const dec = scheduler.submitJob(job)
  const entries = [
    makeLog('nova','nova-agent', `HIGH PRIORITY job received: ${job.name} (bid=2.0x, deadline=today)`),
    makeLog('nova','nova-agent', `Risk eval: ${dec.risk_score}/100 → mode=${dec.mode}`),
    makeLog('nova','nova-agent', dec.reason),
  ]
  for (const e of entries) { await broadcastLog(e); await new Promise(r => setTimeout(r,200)) }
  broadcast({ type:'state', state: scheduler.getState(), history: history.slice(-30) })
  res.json({ ok:true, decision: dec.toJSON() })
})

app.post('/demo/trigger-critical', async (req, res) => {
  const job = new Job('j7','Emergency Trading Report','cto@corp','finance',
                      40,160,'high','today',false,2.0)
  job.affectsProduction = true
  const dec = scheduler.submitJob(job)
  const entries = [
    makeLog('error','nova-agent',
      `CRITICAL job: ${job.name} — affects_production=true, non-resumable, 40 cores`),
    makeLog('error','nova-agent',
      `Risk score: ${dec.risk_score}/100 → ASK_PERMISSION`),
    makeLog('warn','nova-agent',
      'Halting scheduler — waiting for human approval before any preemption'),
  ]
  for (const e of entries) { await broadcastLog(e); await new Promise(r => setTimeout(r,200)) }
  broadcast({ type:'state', state: scheduler.getState(), history: history.slice(-30) })
  res.json({ ok:true, decision: dec.toJSON() })
})

app.post('/demo/prometheus-down', async (req, res) => {
  scheduler.simulatePrometheusDown()
  const entries = [
    makeLog('error','prometheus', 'Prometheus scrape target unreachable — retrying (1/3)...'),
    makeLog('error','prometheus', 'Prometheus scrape target unreachable — retrying (2/3)...'),
    makeLog('error','prometheus', 'Prometheus scrape FAILED — falling back to K8s Metrics API'),
    makeLog('warn', 'nova-agent',  'Conservative mode ACTIVATED — no new preemptions until observability restored'),
  ]
  for (const e of entries) { await broadcastLog(e); await new Promise(r => setTimeout(r,300)) }
  broadcast({ type:'state', state: scheduler.getState(), history: history.slice(-30) })
  res.json({ ok: true })
})

app.post('/demo/prometheus-recovered', async (req, res) => {
  scheduler.simulatePrometheusRecovered()
  const entries = [
    makeLog('success','prometheus', 'Prometheus scrape recovered — all 47 targets healthy'),
    makeLog('success','nova-agent',  'Conservative mode DEACTIVATED — full scheduling resumed'),
  ]
  for (const e of entries) { await broadcastLog(e); await new Promise(r => setTimeout(r,200)) }
  broadcast({ type:'state', state: scheduler.getState(), history: history.slice(-30) })
  res.json({ ok: true })
})

// ─── Approval routes ──────────────────────────────────────────────────────────
app.post('/approval/approve', async (req, res) => {
  const logs = scheduler.approveAction()
  for (const e of logs) await broadcastLog(e)
  broadcast({ type:'state', state: scheduler.getState(), history: history.slice(-30) })
  res.json({ ok: true })
})
app.post('/approval/nova-suggestion', async (req, res) => {
  const logs = scheduler.useNovaSuggestion()
  for (const e of logs) await broadcastLog(e)
  broadcast({ type:'state', state: scheduler.getState(), history: history.slice(-30) })
  res.json({ ok: true })
})
app.post('/approval/reject', async (req, res) => {
  const logs = scheduler.rejectAction()
  for (const e of logs) await broadcastLog(e)
  broadcast({ type:'state', state: scheduler.getState(), history: history.slice(-30) })
  res.json({ ok: true })
})

// ─── NOVA Chat ────────────────────────────────────────────────────────────────
const CHAT_FALLBACKS = {
  tax:        s => `Tax Compliance Report runs first because it has a TODAY deadline (priority weight=3). NOVA ordering: deadline=today > friday > high_bid > fairness. Current util: ${s.cluster.utilization_pct}%.`,
  first:      s => `Tax Compliance Report runs first — TODAY deadline is highest priority weight. Queue order: deadline=today(3pts) > friday(1pt) > high priority > bid > fairness > FIFO.`,
  order:      s => `Job ordering: deadline=today(3pts) > deadline=friday(1pt) > high priority > bid_multiplier > team_fairness > FIFO. Currently ${s.job_counts.RUNNING||0} running, ${s.job_counts.QUEUED||0} queued.`,
  waiting:    s => `Fraud Model (32c) and Recommendation Model (28c) are SCHEDULED — cluster at ${s.cluster.utilization_pct}% util, spot pool ${s.cluster.spot_used_cores}c/${s.cluster.spot_cap_cores}c used. They start during the lunch dip.`,
  scheduled:  s => `Large jobs wait for Prophet to forecast a utilization drop. Current spot: ${s.cluster.spot_used_cores}c / ${s.cluster.spot_cap_cores}c cap (${s.cluster.spot_pct}%).`,
  blast:      s => `Blast radius is hard-capped at 40% of cluster (${s.cluster.spot_cap_cores} cores). Currently using ${s.cluster.spot_used_cores}c (${s.cluster.spot_pct}%). This prevents spot jobs from starving production.`,
  cap:        s => `The 40% spot cap ensures production always has 60 cores available. Spot used: ${s.cluster.spot_used_cores}c / ${s.cluster.spot_cap_cores}c.`,
  spot:       s => `Spot pool: ${s.cluster.spot_used_cores}c used / ${s.cluster.spot_cap_cores}c cap (${s.cluster.spot_pct}%). Hard limit at 40% of ${s.cluster.total_cores} total cores.`,
  prometheus: s => `If Prometheus goes down, NOVA enters conservative mode — no new preemptions. Currently: ${s.cluster.prometheus_healthy ? 'HEALTHY' : 'DOWN — conservative mode ACTIVE'}.`,
  down:       s => `When Prometheus is unreachable, NOVA falls back to K8s Metrics API and activates conservative mode. No scheduling changes until observability recovers.`,
  failsafe:   s => `Conservative mode = no preemptions, queue frozen. Status: ${s.cluster.conservative_mode ? 'ACTIVE' : 'inactive'}. Prometheus: ${s.cluster.prometheus_healthy ? 'healthy' : 'DOWN'}.`,
  stop:       s => `ASK_PERMISSION fires when risk ≥ 61/100. Triggers: affects_production(+40), business hours(+30), not resumable(+20), utilization>70%(+20). Human sees consequences + NOVA's safer suggestion.`,
  human:      s => `NOVA only asks humans when risk ≥ 61/100. Routine decisions (risk 0-30) run autonomously. Pending approval: ${s.pending_decision ? 'YES' : 'none'}.`,
  red:        s => `🔴 ASK_PERMISSION = risk ≥ 61. Shows human: proposed action, consequences (approve vs reject), NOVA's safer suggestion, 5-minute countdown. ${s.pending_decision ? 'Currently pending!' : 'No pending approvals.'}`,
  utilization:s => `Cluster utilization: ${s.cluster.utilization_pct}% (${s.cluster.used_cores}c/${s.cluster.total_cores}c). Spot: ${s.cluster.spot_used_cores}c/${s.cluster.spot_cap_cores}c. Free: ${s.cluster.free_cores}c/${s.cluster.free_ram_gb}GB.`,
  cores:      s => `Total: ${s.cluster.total_cores}c. Used: ${s.cluster.used_cores}c (base prod=64c + spot). Free: ${s.cluster.free_cores}c. Spot cap: ${s.cluster.spot_cap_cores}c (40%).`,
  pause:      () => `NOVA pauses the cheapest victim first (sorted by preemption_cost). Resumable job: cost=progress×0.5. Non-resumable: cost=progress×2.0. Checkpoint saved to MinIO before pause.`,
  preempt:    () => `Preemption: cheapest victim first. preemption_cost = progress×0.5 if resumable, progress×2.0 if not. Non-resumable jobs are much more expensive to preempt.`,
  checkpoint: () => `Checkpoints saved to s3://nova-checkpoints/ via MutatingWebhook sidecar. PyTorch hooks flush every 5 epochs. Resumable jobs restart from last epoch.`,
  go:         () => `Production uses Go controller-runtime for <30s SLA. Python handles AI prediction (Prophet, XGBoost, Isolation Forest) off the critical path, cached in Redis. This demo simulates Go controller in Node.js.`,
  python:     () => `Python runs the AI prediction layer only (off critical path, cached). The Go controller handles hot-path scheduling. Template engine generates explanations — no LLM per decision.`,
  architecture:()=> `10-layer architecture: Workload Sources → Checkpoint Sidecar → Observability → AI Prediction (Python) → Go Controller → Agentic Decision Layer → Spot Market → K8s Executor → Multi-Cloud Burst → Command Center.`,
  ml:         () => `ML stack: Prophet (24h forecast, handles seasonality), XGBoost (runtime estimate, P95 CI), Isolation Forest+seasonality (anomaly detection — Monday 9am is NOT anomalous).`,
  savings:    s => `Recovered this session: $${s.savings_dollars.toFixed(2)}. Formula: completed_cores × hours_running × $0.15/core-hour. Demo target: $12,840 overnight.`,
}

app.post('/chat', async (req, res) => {
  const message = (req.body.message || '').toLowerCase()
  const state = scheduler.getState()

  for (const [kw, fn] of Object.entries(CHAT_FALLBACKS)) {
    if (message.includes(kw)) {
      return res.json({ response: fn(state), source: 'template' })
    }
  }

  const apiKey = process.env.ANTHROPIC_API_KEY || ''
  if (!apiKey) {
    return res.json({
      response: `Cluster: ${state.cluster.utilization_pct}% util, ${state.job_counts.RUNNING||0} running, spot ${state.cluster.spot_used_cores}c/${state.cluster.spot_cap_cores}c. Set ANTHROPIC_API_KEY for full NOVA Chat. Template answers: utilization, blast radius, preemption, scheduling, Prometheus failsafe, architecture.`,
      source: 'template'
    })
  }

  try {
    const clusterCtx = `Live cluster: util=${state.cluster.utilization_pct}%, used=${state.cluster.used_cores}c/${state.cluster.total_cores}c, spot=${state.cluster.spot_used_cores}c/${state.cluster.spot_cap_cores}c, running=${state.job_counts.RUNNING||0}, queued=${state.job_counts.QUEUED||0}, savings=$${state.savings_dollars.toFixed(2)}, conservative_mode=${state.cluster.conservative_mode}, prometheus=${state.cluster.prometheus_healthy ? 'healthy' : 'DOWN'}`
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 300,
        system: `You are NOVA, an agentic spot market scheduler for private data centers. Answer concisely as an SRE-focused AI. Use technical language. Keep responses under 150 words.\n\n${clusterCtx}`,
        messages: [{ role: 'user', content: req.body.message }],
      }),
    })
    const data = await resp.json()
    res.json({ response: data.content[0].text, source: 'claude' })
  } catch (err) {
    res.json({ response: `API error (${err.message}). Cluster: ${state.cluster.utilization_pct}% util.`, source: 'template' })
  }
})

// ─── WebSocket ────────────────────────────────────────────────────────────────
wss.on('connection', (ws) => {
  wsClients.add(ws)
  ws.send(JSON.stringify({
    type:    'init',
    state:   scheduler.getState(),
    history: history.slice(-30),
    logs:    logBuffer.slice(-40),
  }))
  ws.on('close', () => wsClients.delete(ws))
  ws.on('error', () => wsClients.delete(ws))
})

// ─── Boot ─────────────────────────────────────────────────────────────────────
const PORT = 8000
server.listen(PORT, () => {
  console.log(`\x1b[36m╔══════════════════════════════════════════╗\x1b[0m`)
  console.log(`\x1b[36m║  NOVA v2 — Agentic Spot Market Scheduler  ║\x1b[0m`)
  console.log(`\x1b[36m╚══════════════════════════════════════════╝\x1b[0m`)
  console.log(`\x1b[32m✓ Backend listening on http://localhost:${PORT}\x1b[0m`)
  console.log(`\x1b[2m  Open http://localhost:3000 after starting the frontend\x1b[0m\n`)

  // Boot logs
  const bootLogs = [
    makeLog('k8s','k8s-controller','Controller-manager started — leader election won, watching nova-batch namespace'),
    makeLog('k8s','webhook','MutatingWebhookConfiguration nova-sidecar registered — cert valid, caBundle injected'),
    makeLog('k8s','kueue-ctrl','Kueue ClusterQueue nova-batch: capacity=100c/400GB, borrowing disabled, preemption=LowerPriority'),
    makeLog('k8s','volcano-gang','Volcano scheduler plugin loaded — gang-scheduling minMember enforcement active'),
    makeLog('ml','prophet-svc','Prophet service warm — 24h forecast loaded, seasonality decomposition ready'),
    makeLog('ml','isolation-forest','Isolation Forest model loaded — contamination=0.05, seasonality features: [hour, weekday, week_of_month]'),
    makeLog('checkpoint','minio-checkpoint','MinIO connection established — s3://nova-checkpoints, bucket policy=nova-lifecycle-7d'),
    makeLog('info','prometheus','Prometheus scrape config loaded — 47 targets, cAdvisor+DCGM+kube-state-metrics active'),
    makeLog('nova','nova-agent','NOVA v2 online — risk evaluator ready, blast_radius_cap=40%, conservative_mode=false'),
    makeLog('market','spot-market','Spot market initialized — base_rate=$0.15/core-hr, team_credits loaded, OPA policies active'),
  ]
  for (const e of bootLogs) {
    logBuffer.push(e)
    termLog(e)
  }

  history.push({
    t: new Date().toTimeString().slice(0,8),
    util: scheduler.cluster.utilizationPct(),
    spot: 0,
  })

  startTickLoop()
  setTimeout(scheduleAmbient, 3000)
})
