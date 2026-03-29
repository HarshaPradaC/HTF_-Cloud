// DEMO: Node.js simulates Go controller behavior.
// Production: Go controller-runtime, real K8s APIs, trained Prophet+XGBoost models.

export const Status = { QUEUED:'QUEUED', RUNNING:'RUNNING', PAUSED:'PAUSED',
                        DONE:'DONE', SCHEDULED:'SCHEDULED' }
export const DecisionMode = { AUTONOMOUS:'AUTONOMOUS', NOTIFY_AND_ACT:'NOTIFY_AND_ACT',
                              ASK_PERMISSION:'ASK_PERMISSION' }

// ─── Templates ────────────────────────────────────────────────────────────────
const T = {
  start_autonomous: ({risk,job,spot_pct,cap,cores,ram}) =>
    `Risk ${risk}/100 — off-hours, resources available, blast radius ${spot_pct.toFixed(0)}% of ${cap}c cap. Starting ${job} autonomously (${cores}c/${ram}GB).`,
  start_notify: ({risk,job,cores,ram}) =>
    `Risk ${risk}/100 — business hours, utilization elevated. Starting ${job} (${cores}c/${ram}GB) and notifying #nova-ops.`,
  schedule_future: ({risk,util,job,slot}) =>
    `Risk ${risk}/100 — cluster full (${util.toFixed(0)}% util). Scheduling ${job} for ${slot} when Prophet forecasts a utilization drop.`,
  preempt_autonomous: ({risk,victim,pct,epoch,cost,job}) =>
    `Risk ${risk}/100 — '${victim}' paused at ${pct.toFixed(0)}% (checkpoint epoch ${epoch}), cost ${cost.toFixed(1)}. Starting higher-priority '${job}'.`,
  preempt_ask: ({risk,victim,pct}) =>
    `Risk ${risk}/100 — '${victim}' is non-resumable at ${pct.toFixed(0)}% progress. Pausing it would lose ${pct.toFixed(0)}% of work. Waiting for human approval.`,
  resume: ({job,epoch,pct}) =>
    `Resources freed — resuming '${job}' from checkpoint epoch ${epoch} (${pct.toFixed(0)}% saved).`,
  blast_radius_block: ({spot,cap,pct,job}) =>
    `Spot pool at ${spot}c / ${cap}c (${pct.toFixed(0)}% of cluster). Hard blast-radius cap reached — '${job}' queued until a spot slot opens.`,
  prometheus_failsafe: ({job}) =>
    `Prometheus unreachable — conservative mode active. No new preemptions until observability restored. '${job}' queued.`,
  done: ({job,hrs,cores,ram}) =>
    `'${job}' completed in ${hrs.toFixed(1)}h — releasing ${cores}c/${ram}GB back to pool.`,
}
function explain(key, p) { return (T[key] || (() => 'Action recorded.'))(p) }

// ─── ClusterState ─────────────────────────────────────────────────────────────
export class ClusterState {
  constructor() {
    this.totalCores    = 100
    this.totalRamGb    = 400
    this.usedCores     = 64
    this.usedRamGb     = 256
    this.prometheusHealthy = true
    this.SPOT_CAP_PCT  = 0.40
  }
  freeCores()     { return this.totalCores - this.usedCores }
  freeRamGb()     { return this.totalRamGb - this.usedRamGb }
  utilizationPct(){ return +((this.usedCores / this.totalCores) * 100).toFixed(1) }
  spotCapCores()  { return Math.floor(this.totalCores * this.SPOT_CAP_PCT) }
  canFit(job, spotUsed) {
    if (job.cores  > this.freeCores())   return false
    if (job.ramGb  > this.freeRamGb())   return false
    if (spotUsed + job.cores > this.spotCapCores()) return false
    return true
  }
  allocate(job)  { this.usedCores += job.cores; this.usedRamGb += job.ramGb }
  release(job)   {
    this.usedCores  = Math.max(64,  this.usedCores  - job.cores)
    this.usedRamGb  = Math.max(256, this.usedRamGb  - job.ramGb)
  }
}

// ─── Job ─────────────────────────────────────────────────────────────────────
export class Job {
  constructor(id, name, submitter, team, cores, ramGb, priority, deadline,
              resumable, bidMultiplier) {
    this.id             = id
    this.name           = name
    this.submitter      = submitter
    this.team           = team
    this.cores          = cores
    this.ramGb          = ramGb
    this.priority       = priority   // 'low' | 'high'
    this.deadline       = deadline   // 'today' | 'friday' | null
    this.resumable      = resumable
    this.bidMultiplier  = bidMultiplier
    this.submittedAt    = Date.now()
    this.startedAt      = null
    this.status         = Status.QUEUED
    this.progress       = 0
    this.pausedProgress = 0
    this.checkpointEpoch= 0
    this.scheduledFor   = null
    this.riskScore      = 0
    this.decisionMode   = DecisionMode.AUTONOMOUS
    this.stalledUntil   = 0
    this.affectsProduction = false
  }
  preemptionCost() {
    return this.resumable ? this.progress * 0.5 : this.progress * 2.0
  }
  hoursRunning() {
    if (!this.startedAt) return 0
    return (Date.now() - this.startedAt) / 3_600_000
  }
  toJSON() {
    return {
      id: this.id, name: this.name, submitter: this.submitter, team: this.team,
      cores: this.cores, ram_gb: this.ramGb, priority: this.priority,
      deadline: this.deadline, resumable: this.resumable,
      bid_multiplier: this.bidMultiplier, submitted_at: this.submittedAt,
      started_at: this.startedAt, status: this.status,
      progress: +this.progress.toFixed(1),
      paused_progress: +this.pausedProgress.toFixed(1),
      checkpoint_epoch: this.checkpointEpoch,
      scheduled_for: this.scheduledFor, risk_score: this.riskScore,
      decision_mode: this.decisionMode, affects_production: this.affectsProduction,
      preemption_cost: +this.preemptionCost().toFixed(2),
    }
  }
}

// ─── Decision ─────────────────────────────────────────────────────────────────
export class Decision {
  constructor(id, action, jobName, mode, reason, riskScore, opts = {}) {
    this.id                 = id
    this.action             = action
    this.job_name           = jobName
    this.mode               = mode
    this.reason             = reason
    this.risk_score         = riskScore
    this.timestamp          = Date.now()
    this.pending_approval   = opts.pendingApproval || false
    this.pending_job_id     = opts.pendingJobId    || null
    this.suggestion         = opts.suggestion      || null
    this.consequence_approve= opts.consequenceApprove || null
    this.consequence_reject = opts.consequenceReject  || null
  }
  toJSON() { return { ...this } }
}

// ─── NOVAScheduler ────────────────────────────────────────────────────────────
export class NOVAScheduler {
  constructor() {
    this.cluster         = new ClusterState()
    this.jobs            = {}           // id → Job
    this.decisions       = []
    this.conservativeMode= false
    this.pendingDecision = null
    this._decCounter     = 0
    this._savingsDollars = 0
    this.teamLastRan     = {}
    this.logs            = []
  }

  // ── Risk ──────────────────────────────────────────────────────────────────
  _riskScore(job) {
    let score = 0
    const now = new Date()
    const h = now.getHours(), wd = now.getDay()
    if (wd >= 1 && wd <= 5 && h >= 9 && h < 18) score += 30
    if (wd === 1 && h >= 8 && h < 10)            score += 15
    if (job.hoursRunning() > 4)                   score += 25
    if (!job.resumable)                           score += 20
    if (job.affectsProduction)                    score += 40
    if (this.cluster.utilizationPct() > 70)       score += 20
    if (this.conservativeMode)                    score += 25
    if (job.checkpointEpoch > 0)                  score -= 10
    if (job.bidMultiplier < 0.9)                  score -= 15
    return Math.max(0, score)
  }
  _decisionMode(risk) {
    if (risk <= 30) return DecisionMode.AUTONOMOUS
    if (risk <= 60) return DecisionMode.NOTIFY_AND_ACT
    return DecisionMode.ASK_PERMISSION
  }

  // ── Queue sort ────────────────────────────────────────────────────────────
  _deadlineWeight(j) {
    if (j.deadline === 'today')  return 3
    if (j.deadline === 'friday') return 1
    return 0
  }
  _fairnessScore(j) { return Date.now() - (this.teamLastRan[j.team] || 0) }
  _sortedQueue() {
    return Object.values(this.jobs)
      .filter(j => j.status === Status.QUEUED)
      .sort((a, b) => {
        const dw = this._deadlineWeight(b) - this._deadlineWeight(a); if (dw) return dw
        const pw = (a.priority==='high'?0:1) - (b.priority==='high'?0:1); if (pw) return pw
        const bw = b.bidMultiplier - a.bidMultiplier; if (bw) return bw
        const fw = this._fairnessScore(b) - this._fairnessScore(a); if (fw) return fw
        return a.submittedAt - b.submittedAt
      })
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  _spotUsedCores() {
    return Object.values(this.jobs)
      .filter(j => j.status === Status.RUNNING || j.status === Status.PAUSED)
      .reduce((s, j) => s + j.cores, 0)
  }
  _nextDecId() { return `dec-${String(++this._decCounter).padStart(4,'0')}` }
  _record(dec) {
    this.decisions.unshift(dec)
    if (this.decisions.length > 100) this.decisions.length = 100
  }
  _log(level, component, message) {
    const entry = {
      ts: new Date().toTimeString().slice(0,8) + '.' +
          String(new Date().getMilliseconds()).padStart(3,'0'),
      level, component, message
    }
    this.logs.push(entry)
    if (this.logs.length > 200) this.logs.shift()
    return entry
  }

  // ── Submit ────────────────────────────────────────────────────────────────
  submitJob(job) {
    this.jobs[job.id] = job
    const spotUsed = this._spotUsedCores()

    if (this.conservativeMode) {
      job.status = Status.QUEUED
      job.riskScore = this._riskScore(job)
      job.decisionMode = DecisionMode.NOTIFY_AND_ACT
      const reason = explain('prometheus_failsafe', { job: job.name })
      const dec = new Decision(this._nextDecId(), 'QUEUED (failsafe)', job.name,
                               DecisionMode.NOTIFY_AND_ACT, reason, job.riskScore)
      this._record(dec); return dec
    }

    const risk = this._riskScore(job)
    job.riskScore = risk
    const mode = this._decisionMode(risk)
    job.decisionMode = mode

    if (!this.cluster.canFit(job, spotUsed)) {
      const slot = new Date().getHours() < 13 ? '14:00' : 'next window'
      job.status = Status.SCHEDULED
      job.scheduledFor = slot
      let reason, action
      if (spotUsed >= this.cluster.spotCapCores()) {
        reason = explain('blast_radius_block', {
          spot: spotUsed, cap: this.cluster.spotCapCores(),
          pct: spotUsed/this.cluster.totalCores*100, job: job.name })
        action = 'BLAST_RADIUS_BLOCK'
      } else {
        reason = explain('schedule_future', {
          risk, util: this.cluster.utilizationPct(), job: job.name, slot })
        action = 'SCHEDULED'
      }
      const dec = new Decision(this._nextDecId(), action, job.name, mode, reason, risk)
      this._record(dec)
      this._log('nova','nova-agent',
        `Scheduled ${job.name} → slot ${slot} (util ${this.cluster.utilizationPct()}%)`)
      return dec
    }

    if (mode === DecisionMode.ASK_PERMISSION) {
      const victim = this._cheapestVictim(job)
      if (victim) {
        const reason = explain('preempt_ask', { risk, victim: victim.name, pct: victim.progress })
        const dec = new Decision(this._nextDecId(), 'ASK_PERMISSION', job.name, mode, reason, risk, {
          pendingApproval: true, pendingJobId: job.id,
          suggestion: `Schedule ${job.name} for next free window instead of preempting ${victim.name}`,
          consequenceApprove:
            `Pauses ${victim.name} at ${victim.progress.toFixed(0)}% ` +
            `(${victim.resumable ? 'checkpoint saved' : 'WORK LOST'}). ` +
            `Starts ${job.name} immediately (${job.cores}c/${job.ramGb}GB).`,
          consequenceReject:
            `${job.name} stays queued. ${victim.name} continues running. Job may miss deadline.`,
        })
        this.pendingDecision = dec
        this._record(dec)
        this._log('nova','nova-agent',
          `ASK_PERMISSION risk=${risk}/100 — ${job.name} needs human approval`)
        return dec
      }
      this._startJob(job)
      const reason = explain('start_notify', { risk, job: job.name, cores: job.cores, ram: job.ramGb })
      const dec = new Decision(this._nextDecId(), 'STARTED (human review)', job.name, mode, reason, risk)
      this._record(dec); return dec
    }

    // AUTONOMOUS / NOTIFY_AND_ACT
    if (this.cluster.freeCores() < job.cores) {
      const victim = this._cheapestVictim(job)
      if (victim) {
        this._pauseJob(victim)
        this._startJob(job)
        const reason = explain('preempt_autonomous', {
          risk, victim: victim.name, pct: victim.pausedProgress,
          epoch: victim.checkpointEpoch, cost: victim.preemptionCost(), job: job.name })
        const dec = new Decision(this._nextDecId(), 'PREEMPT+START', job.name, mode, reason, risk)
        this._record(dec)
        this._log('nova','nova-agent',
          `Preempted ${victim.name}@${victim.pausedProgress.toFixed(0)}% → started ${job.name}`)
        return dec
      }
      job.status = Status.QUEUED
      const dec = new Decision(this._nextDecId(), 'QUEUED', job.name, mode,
        `No preemption candidate — ${job.name} queued.`, risk)
      this._record(dec); return dec
    }

    this._startJob(job)
    const reason = mode === DecisionMode.AUTONOMOUS
      ? explain('start_autonomous', {
          risk, job: job.name,
          spot_pct: this._spotUsedCores() / this.cluster.totalCores * 100,
          cap: this.cluster.spotCapCores(), cores: job.cores, ram: job.ramGb })
      : explain('start_notify', { risk, job: job.name, cores: job.cores, ram: job.ramGb })
    const dec = new Decision(this._nextDecId(), 'STARTED', job.name, mode, reason, risk)
    this._record(dec)
    this._log('nova','nova-agent',
      `Started ${job.name} (${job.cores}c/${job.ramGb}GB) risk=${risk}/100 mode=${mode}`)
    return dec
  }

  _cheapestVictim(incoming) {
    const candidates = Object.values(this.jobs).filter(j =>
      j.status === Status.RUNNING && j.priority === 'low' && incoming.priority === 'high')
    if (!candidates.length) return null
    return candidates.reduce((a,b) => a.preemptionCost() < b.preemptionCost() ? a : b)
  }
  _startJob(job) {
    job.status = Status.RUNNING; job.startedAt = Date.now()
    this.cluster.allocate(job); this.teamLastRan[job.team] = Date.now()
  }
  _pauseJob(job) {
    job.pausedProgress = job.progress; job.status = Status.PAUSED
    this.cluster.release(job)
    this._log('checkpoint','minio-checkpoint',
      `Checkpoint flush: ${job.name} epoch=${job.checkpointEpoch} progress=${job.progress.toFixed(1)}%`)
  }

  // ── Approval ──────────────────────────────────────────────────────────────
  approveAction() {
    const logs = []
    if (!this.pendingDecision) return logs
    const dec = this.pendingDecision
    const job = this.jobs[dec.pending_job_id]
    if (job) {
      const victim = this._cheapestVictim(job)
      if (victim) { this._pauseJob(victim); logs.push(this._log('nova','nova-agent',
        `Human APPROVED — pausing ${victim.name} → starting ${job.name}`)) }
      this._startJob(job)
      dec.pending_approval = false
      logs.push(this._log('nova','nova-agent',
        `APPROVED: ${job.name} now RUNNING (${job.cores}c/${job.ramGb}GB)`))
    }
    this.pendingDecision = null; return logs
  }
  useNovaSuggestion() {
    const logs = []
    if (!this.pendingDecision) return logs
    const dec = this.pendingDecision
    const job = this.jobs[dec.pending_job_id]
    if (job) {
      job.status = Status.SCHEDULED; job.scheduledFor = 'next available window'
      dec.pending_approval = false
      logs.push(this._log('nova','nova-agent',
        `Using NOVA suggestion — ${job.name} scheduled for next available window`))
    }
    this.pendingDecision = null; return logs
  }
  rejectAction() {
    const logs = []
    if (!this.pendingDecision) return logs
    const dec = this.pendingDecision
    const job = this.jobs[dec.pending_job_id]
    if (job) { job.status = Status.QUEUED; dec.pending_approval = false
      logs.push(this._log('nova','nova-agent', `Human REJECTED — ${job.name} returned to queue`)) }
    this.pendingDecision = null; return logs
  }

  // ── Tick ──────────────────────────────────────────────────────────────────
  tick() {
    const newLogs = []
    const now = Date.now()

    for (const job of Object.values(this.jobs)) {
      if (job.status !== Status.RUNNING) continue
      if (job.stalledUntil > now) continue

      if (Math.random() < 0.12) {
        const types = ['disk I/O wait','network fetch','checkpoint flush','GPU sync barrier']
        const stallMs = (2 + Math.random() * 3) * 1000
        job.stalledUntil = now + stallMs
        newLogs.push(this._log('warn','k8s-controller',
          `${job.name}: ${types[Math.floor(Math.random()*types.length)]} — stall ${(stallMs/1000).toFixed(1)}s`))
        continue
      }

      const step = 0.6 + Math.random() * 2.2
      job.progress = Math.min(100, job.progress + step)

      const oldEpoch = job.checkpointEpoch
      job.checkpointEpoch = Math.floor(job.progress / 5)
      if (job.checkpointEpoch > oldEpoch) {
        const mb = Math.floor(128 + Math.random() * 1920)
        newLogs.push(this._log('checkpoint','minio-checkpoint',
          `${job.name}: checkpoint epoch=${job.checkpointEpoch} saved ${mb}MB → s3://nova-checkpoints/${job.id}/ep${job.checkpointEpoch}.pt`))
      }

      if (job.progress >= 100) {
        job.status = Status.DONE
        const hrs = job.hoursRunning()
        const savings = job.cores * hrs * 0.15
        this._savingsDollars += savings
        this.cluster.release(job)
        const reason = explain('done', { job: job.name, hrs, cores: job.cores, ram: job.ramGb })
        newLogs.push(this._log('success','nova-agent', reason))
        this._record(new Decision(this._nextDecId(), 'COMPLETED', job.name,
                     DecisionMode.AUTONOMOUS, reason, 0))
        this._tryResumePaused(newLogs)
        this._tryStartScheduled(newLogs)
      }
    }
    return newLogs
  }

  _tryResumePaused(logs) {
    const paused = Object.values(this.jobs)
      .filter(j => j.status === Status.PAUSED)
      .sort((a,b) => b.pausedProgress - a.pausedProgress)
    for (const job of paused) {
      if (this.cluster.canFit(job, this._spotUsedCores())) {
        job.status = Status.RUNNING; job.progress = job.pausedProgress
        this.cluster.allocate(job)
        const reason = explain('resume', {job:job.name,epoch:job.checkpointEpoch,pct:job.pausedProgress})
        this._record(new Decision(this._nextDecId(),'RESUMED',job.name,
                     DecisionMode.AUTONOMOUS,reason,0))
        logs.push(this._log('nova','nova-agent',
          `Resumed ${job.name} from epoch ${job.checkpointEpoch} (${job.pausedProgress.toFixed(0)}% saved)`))
        break
      }
    }
  }
  _tryStartScheduled(logs) {
    for (const job of Object.values(this.jobs).filter(j => j.status === Status.SCHEDULED)) {
      if (this.cluster.canFit(job, this._spotUsedCores())) {
        this._startJob(job)
        job.status = Status.RUNNING
        logs.push(this._log('nova','nova-agent',
          `Slot opened — starting scheduled job ${job.name} (${job.cores}c/${job.ramGb}GB)`))
        break
      }
    }
  }

  // ── Demo scenarios ────────────────────────────────────────────────────────
  simulateUtilizationDrop(dropCores) {
    this.cluster.usedCores  = Math.max(20, this.cluster.usedCores  - dropCores)
    this.cluster.usedRamGb  = Math.max(80, this.cluster.usedRamGb  - dropCores * 4)
    this._tryStartScheduled([])
  }
  simulateProductionSpike(spikeCores) {
    this.cluster.usedCores  = Math.min(this.cluster.totalCores - 5, this.cluster.usedCores  + spikeCores)
    this.cluster.usedRamGb  = Math.min(this.cluster.totalRamGb - 20, this.cluster.usedRamGb + spikeCores * 4)
  }
  simulatePrometheusDown() {
    this.cluster.prometheusHealthy = false; this.conservativeMode = true
    this._log('error','prometheus','Prometheus scrape FAILED — entering conservative mode')
  }
  simulatePrometheusRecovered() {
    this.cluster.prometheusHealthy = true; this.conservativeMode = false
    this._log('success','prometheus','Prometheus healthy — conservative mode DEACTIVATED')
  }

  // ── State snapshot ────────────────────────────────────────────────────────
  getState() {
    const spotUsed = this._spotUsedCores()
    const counts = { RUNNING:0, QUEUED:0, PAUSED:0, DONE:0, SCHEDULED:0 }
    for (const j of Object.values(this.jobs)) counts[j.status] = (counts[j.status]||0) + 1
    return {
      cluster: {
        total_cores:        this.cluster.totalCores,
        total_ram_gb:       this.cluster.totalRamGb,
        used_cores:         this.cluster.usedCores,
        used_ram_gb:        this.cluster.usedRamGb,
        free_cores:         this.cluster.freeCores(),
        free_ram_gb:        this.cluster.freeRamGb(),
        utilization_pct:    this.cluster.utilizationPct(),
        spot_used_cores:    spotUsed,
        spot_cap_cores:     this.cluster.spotCapCores(),
        spot_pct:           +((spotUsed / this.cluster.totalCores) * 100).toFixed(1),
        prometheus_healthy: this.cluster.prometheusHealthy,
        conservative_mode:  this.conservativeMode,
      },
      jobs:             Object.values(this.jobs).map(j => j.toJSON()),
      decisions:        this.decisions.slice(0, 20).map(d => d.toJSON()),
      pending_decision: this.pendingDecision ? this.pendingDecision.toJSON() : null,
      savings_dollars:  +this._savingsDollars.toFixed(2),
      job_counts:       counts,
    }
  }
}
