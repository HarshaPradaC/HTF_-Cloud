"""
NOVA v2 — Agentic Internal Spot Market Scheduler
DEMO: Python simulates Go controller behavior.
Production: Go controller-runtime, real K8s APIs, trained Prophet+XGBoost models.
"""

from dataclasses import dataclass, field
from typing import Optional, List, Dict, Any
from datetime import datetime, date
import time
import random

# ─── Status / Mode enums ─────────────────────────────────────────────────────

class Status:
    QUEUED    = "QUEUED"
    RUNNING   = "RUNNING"
    PAUSED    = "PAUSED"
    DONE      = "DONE"
    SCHEDULED = "SCHEDULED"

class DecisionMode:
    AUTONOMOUS      = "AUTONOMOUS"
    NOTIFY_AND_ACT  = "NOTIFY_AND_ACT"
    ASK_PERMISSION  = "ASK_PERMISSION"

# ─── Job ─────────────────────────────────────────────────────────────────────

@dataclass
class Job:
    id: str
    name: str
    submitter: str
    team: str
    cores: int
    ram_gb: int
    priority: str              # "low" | "high"
    deadline: Optional[str]    # "today" | "friday" | None
    resumable: bool
    bid_multiplier: float
    submitted_at: float = field(default_factory=time.time)
    started_at: Optional[float] = None
    status: str = Status.QUEUED
    progress: float = 0.0
    paused_progress: float = 0.0
    checkpoint_epoch: int = 0
    scheduled_for: Optional[str] = None
    risk_score: int = 0
    decision_mode: str = DecisionMode.AUTONOMOUS
    stalled_until: float = 0.0
    affects_production: bool = False

    def preemption_cost(self) -> float:
        if not self.resumable:
            return self.progress * 2.0
        return self.progress * 0.5

    def hours_running(self) -> float:
        if self.started_at is None:
            return 0.0
        return (time.time() - self.started_at) / 3600.0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "submitter": self.submitter,
            "team": self.team,
            "cores": self.cores,
            "ram_gb": self.ram_gb,
            "priority": self.priority,
            "deadline": self.deadline,
            "resumable": self.resumable,
            "bid_multiplier": self.bid_multiplier,
            "submitted_at": self.submitted_at,
            "started_at": self.started_at,
            "status": self.status,
            "progress": round(self.progress, 1),
            "paused_progress": round(self.paused_progress, 1),
            "checkpoint_epoch": self.checkpoint_epoch,
            "scheduled_for": self.scheduled_for,
            "risk_score": self.risk_score,
            "decision_mode": self.decision_mode,
            "affects_production": self.affects_production,
            "preemption_cost": round(self.preemption_cost(), 2),
        }

# ─── ClusterState ─────────────────────────────────────────────────────────────

@dataclass
class ClusterState:
    total_cores: int   = 100
    total_ram_gb: int  = 400
    used_cores: int    = 64    # base production load
    used_ram_gb: int   = 256
    prometheus_healthy: bool = True
    SPOT_CAP_PCT: float = 0.40

    def free_cores(self, spot_used: int = 0) -> int:
        return self.total_cores - self.used_cores

    def free_ram_gb(self) -> int:
        return self.total_ram_gb - self.used_ram_gb

    def utilization_pct(self) -> float:
        return round((self.used_cores / self.total_cores) * 100, 1)

    def spot_cap_cores(self) -> int:
        return int(self.total_cores * self.SPOT_CAP_PCT)

    def can_fit(self, job: Job, spot_used: int) -> bool:
        if job.cores > self.free_cores():
            return False
        if job.ram_gb > self.free_ram_gb():
            return False
        if spot_used + job.cores > self.spot_cap_cores():
            return False
        return True

    def allocate(self, job: Job):
        self.used_cores  += job.cores
        self.used_ram_gb += job.ram_gb

    def release(self, job: Job):
        self.used_cores  = max(64, self.used_cores  - job.cores)
        self.used_ram_gb = max(256, self.used_ram_gb - job.ram_gb)

# ─── Decision record ─────────────────────────────────────────────────────────

@dataclass
class Decision:
    id: str
    action: str
    job_name: str
    mode: str
    reason: str
    risk_score: int
    timestamp: float = field(default_factory=time.time)
    pending_approval: bool = False
    pending_job_id: Optional[str] = None
    suggestion: Optional[str] = None
    consequence_approve: Optional[str] = None
    consequence_reject: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "action": self.action,
            "job_name": self.job_name,
            "mode": self.mode,
            "reason": self.reason,
            "risk_score": self.risk_score,
            "timestamp": self.timestamp,
            "pending_approval": self.pending_approval,
            "pending_job_id": self.pending_job_id,
            "suggestion": self.suggestion,
            "consequence_approve": self.consequence_approve,
            "consequence_reject": self.consequence_reject,
        }

# ─── Template explainer ───────────────────────────────────────────────────────

TEMPLATES: Dict[str, str] = {
    "start_autonomous":
        "Risk {risk}/100 — off-hours, resources available, blast radius {spot_pct:.0f}% of {cap}c cap. "
        "Starting {job} autonomously ({cores}c/{ram}GB).",

    "start_notify":
        "Risk {risk}/100 — business hours, utilization elevated. "
        "Starting {job} ({cores}c/{ram}GB) and notifying #nova-ops.",

    "schedule_future":
        "Risk {risk}/100 — cluster full ({util:.0f}% util). "
        "Scheduling {job} for {slot} when Prophet forecasts a {drop:.0f}% utilization drop.",

    "preempt_autonomous":
        "Risk {risk}/100 — '{victim}' paused at {pct:.0f}% (checkpoint epoch {epoch}), "
        "cost {cost:.1f}. Starting higher-priority '{job}'.",

    "preempt_ask":
        "Risk {risk}/100 — '{victim}' is non-resumable at {pct:.0f}% progress. "
        "Pausing it would lose {lost:.0f}% of work. Waiting for human approval.",

    "resume":
        "Resources freed — resuming '{job}' from checkpoint epoch {epoch} ({pct:.0f}% saved).",

    "blast_radius_block":
        "Spot pool at {spot}c / {cap}c ({pct:.0f}% of cluster). "
        "Hard blast-radius cap reached — '{job}' queued until a spot slot opens.",

    "prometheus_failsafe":
        "Prometheus unreachable — conservative mode active. "
        "No new preemptions until observability restored. '{job}' queued.",

    "done":
        "'{job}' completed in {hrs:.1f}h — releasing {cores}c/{ram}GB back to pool.",
}

def explain(template_key: str, **kwargs) -> str:
    tmpl = TEMPLATES.get(template_key, "Action recorded.")
    try:
        return tmpl.format(**kwargs)
    except KeyError:
        return tmpl

# ─── NOVAScheduler ────────────────────────────────────────────────────────────

class NOVAScheduler:
    def __init__(self):
        self.cluster   = ClusterState()
        self.jobs: Dict[str, Job] = {}
        self.decisions: List[Decision] = []
        self.conservative_mode = False
        self.pending_decision: Optional[Decision] = None
        self._dec_counter = 0
        self._savings_dollars = 0.0
        self.team_last_ran: Dict[str, float] = {}
        self.logs: List[Dict] = []

    # ── risk scoring ──────────────────────────────────────────────────────────

    def _risk_score(self, job: Job) -> int:
        score = 0
        now = datetime.now()
        hour = now.hour
        weekday = now.weekday()   # 0=Mon

        if weekday < 5 and 9 <= hour < 18:
            score += 30
        if weekday == 0 and 8 <= hour < 10:
            score += 15
        if job.hours_running() > 4:
            score += 25
        if not job.resumable:
            score += 20
        if job.affects_production:
            score += 40
        if self.cluster.utilization_pct() > 70:
            score += 20
        if self.conservative_mode:
            score += 25
        if job.checkpoint_epoch > 0:
            score -= 10
        if job.bid_multiplier < 0.9:
            score -= 15
        return max(0, score)

    def _decision_mode(self, risk: int) -> str:
        if risk <= 30:
            return DecisionMode.AUTONOMOUS
        if risk <= 60:
            return DecisionMode.NOTIFY_AND_ACT
        return DecisionMode.ASK_PERMISSION

    # ── queue ordering ────────────────────────────────────────────────────────

    def _deadline_weight(self, j: Job) -> int:
        if j.deadline == "today":   return 3
        if j.deadline == "friday":  return 1
        return 0

    def _fairness_score(self, j: Job) -> float:
        last = self.team_last_ran.get(j.team, 0.0)
        return time.time() - last   # higher = team waited longer → higher priority

    def _sorted_queue(self) -> List[Job]:
        queued = [j for j in self.jobs.values() if j.status == Status.QUEUED]
        return sorted(
            queued,
            key=lambda j: (
                -self._deadline_weight(j),
                0 if j.priority == "high" else 1,
                -j.bid_multiplier,
                -self._fairness_score(j),
                j.submitted_at,
            )
        )

    # ── helpers ───────────────────────────────────────────────────────────────

    def _spot_used_cores(self) -> int:
        return sum(
            j.cores for j in self.jobs.values()
            if j.status in (Status.RUNNING, Status.PAUSED)
        )

    def _next_dec_id(self) -> str:
        self._dec_counter += 1
        return f"dec-{self._dec_counter:04d}"

    def _record(self, decision: Decision):
        self.decisions.insert(0, decision)
        if len(self.decisions) > 100:
            self.decisions = self.decisions[:100]

    def _log(self, level: str, component: str, message: str):
        entry = {
            "ts": datetime.now().strftime("%H:%M:%S.%f")[:-3],
            "level": level,
            "component": component,
            "message": message,
        }
        self.logs.append(entry)
        if len(self.logs) > 200:
            self.logs = self.logs[-200:]
        return entry

    # ── submit ────────────────────────────────────────────────────────────────

    def submit_job(self, job: Job) -> Decision:
        self.jobs[job.id] = job
        spot_used = self._spot_used_cores()

        if self.conservative_mode:
            job.status = Status.QUEUED
            job.risk_score = self._risk_score(job)
            job.decision_mode = DecisionMode.NOTIFY_AND_ACT
            reason = explain("prometheus_failsafe", job=job.name)
            dec = Decision(self._next_dec_id(), "QUEUED (failsafe)", job.name,
                           DecisionMode.NOTIFY_AND_ACT, reason, job.risk_score)
            self._record(dec)
            return dec

        risk = self._risk_score(job)
        job.risk_score = risk
        mode = self._decision_mode(risk)
        job.decision_mode = mode

        if not self.cluster.can_fit(job, spot_used):
            # Too big for spot cap → schedule future slot
            slot = "14:00" if datetime.now().hour < 13 else "next window"
            job.status = Status.SCHEDULED
            job.scheduled_for = slot
            if spot_used >= self.cluster.spot_cap_cores():
                reason = explain("blast_radius_block",
                    spot=spot_used, cap=self.cluster.spot_cap_cores(),
                    pct=spot_used/self.cluster.total_cores*100, job=job.name)
                action = "BLAST_RADIUS_BLOCK"
            else:
                reason = explain("schedule_future",
                    risk=risk, util=self.cluster.utilization_pct(),
                    job=job.name, slot=slot, drop=12.0)
                action = "SCHEDULED"
            dec = Decision(self._next_dec_id(), action, job.name, mode, reason, risk)
            self._record(dec)
            self._log("nova", "nova-agent",
                      f"Scheduled {job.name} → slot {slot} (util {self.cluster.utilization_pct():.0f}%)")
            return dec

        if mode == DecisionMode.ASK_PERMISSION:
            # Check if we need to preempt
            victim = self._cheapest_victim(job)
            if victim:
                reason = explain("preempt_ask",
                    risk=risk, victim=victim.name,
                    pct=victim.progress, lost=victim.progress)
                suggestion = (f"Schedule {job.name} for next free window instead of "
                              f"preempting {victim.name}")
                consequence_approve = (
                    f"Pauses {victim.name} at {victim.progress:.0f}% "
                    f"({'checkpoint saved' if victim.resumable else 'WORK LOST'}). "
                    f"Starts {job.name} immediately ({job.cores}c/{job.ram_gb}GB)."
                )
                consequence_reject = (
                    f"{job.name} stays queued. {victim.name} continues running. "
                    f"Job may miss deadline."
                )
                dec = Decision(self._next_dec_id(), "ASK_PERMISSION", job.name, mode,
                               reason, risk, pending_approval=True,
                               pending_job_id=job.id, suggestion=suggestion,
                               consequence_approve=consequence_approve,
                               consequence_reject=consequence_reject)
                self.pending_decision = dec
                self._record(dec)
                self._log("nova", "nova-agent",
                          f"[bold red]ASK_PERMISSION[/] risk={risk}/100 — {job.name} "
                          f"needs human approval")
                return dec
            # No victim needed — just start (high risk but fits)
            self._start_job(job)
            reason = explain("start_notify", risk=risk, job=job.name,
                             cores=job.cores, ram=job.ram_gb)
            dec = Decision(self._next_dec_id(), "STARTED (human review)", job.name,
                           mode, reason, risk)
            self._record(dec)
            return dec

        # AUTONOMOUS or NOTIFY_AND_ACT
        # Check if we need to preempt a lower-priority job
        if self.cluster.free_cores() < job.cores:
            victim = self._cheapest_victim(job)
            if victim:
                self._pause_job(victim)
                self._start_job(job)
                reason = explain("preempt_autonomous",
                    risk=risk, victim=victim.name,
                    pct=victim.paused_progress, epoch=victim.checkpoint_epoch,
                    cost=victim.preemption_cost(), job=job.name)
                action = "PREEMPT+START"
                self._log("nova", "nova-agent",
                          f"Preempted {victim.name}@{victim.paused_progress:.0f}% "
                          f"→ started {job.name}")
            else:
                job.status = Status.QUEUED
                reason = f"No preemption candidate found — {job.name} queued."
                action = "QUEUED"
        else:
            self._start_job(job)
            reason = explain("start_autonomous" if mode == DecisionMode.AUTONOMOUS
                             else "start_notify",
                             risk=risk, job=job.name,
                             spot_pct=self._spot_used_cores()/self.cluster.total_cores*100,
                             cap=self.cluster.spot_cap_cores(),
                             cores=job.cores, ram=job.ram_gb,
                             util=self.cluster.utilization_pct())
            action = "STARTED"
            self._log("nova", "nova-agent",
                      f"Started {job.name} ({job.cores}c/{job.ram_gb}GB) "
                      f"risk={risk}/100 mode={mode}")

        dec = Decision(self._next_dec_id(), action, job.name, mode, reason, risk)
        self._record(dec)
        return dec

    def _cheapest_victim(self, incoming: Job) -> Optional[Job]:
        candidates = [
            j for j in self.jobs.values()
            if j.status == Status.RUNNING
            and j.priority == "low"
            and incoming.priority == "high"
        ]
        if not candidates:
            return None
        return min(candidates, key=lambda j: j.preemption_cost())

    def _start_job(self, job: Job):
        job.status = Status.RUNNING
        job.started_at = time.time()
        self.cluster.allocate(job)
        self.team_last_ran[job.team] = time.time()

    def _pause_job(self, job: Job):
        job.paused_progress = job.progress
        job.status = Status.PAUSED
        self.cluster.release(job)
        self._log("checkpoint", "minio-checkpoint",
                  f"Checkpoint flush: {job.name} epoch={job.checkpoint_epoch} "
                  f"progress={job.progress:.1f}%")

    # ── approval flow ─────────────────────────────────────────────────────────

    def approve_action(self) -> List[Dict]:
        logs = []
        if not self.pending_decision:
            return logs
        dec = self.pending_decision
        job = self.jobs.get(dec.pending_job_id)
        if job:
            victim = self._cheapest_victim(job)
            if victim:
                self._pause_job(victim)
                logs.append(self._log("nova", "nova-agent",
                    f"Human APPROVED — pausing {victim.name} → starting {job.name}"))
            self._start_job(job)
            dec.pending_approval = False
            logs.append(self._log("nova", "nova-agent",
                f"[green]APPROVED[/] {job.name} now RUNNING ({job.cores}c/{job.ram_gb}GB)"))
        self.pending_decision = None
        return logs

    def use_nova_suggestion(self) -> List[Dict]:
        logs = []
        if not self.pending_decision:
            return logs
        dec = self.pending_decision
        job = self.jobs.get(dec.pending_job_id)
        if job:
            slot = "next available window"
            job.status = Status.SCHEDULED
            job.scheduled_for = slot
            dec.pending_approval = False
            logs.append(self._log("nova", "nova-agent",
                f"Using NOVA suggestion — {job.name} scheduled for {slot}"))
        self.pending_decision = None
        return logs

    def reject_action(self) -> List[Dict]:
        logs = []
        if not self.pending_decision:
            return logs
        dec = self.pending_decision
        job = self.jobs.get(dec.pending_job_id)
        if job:
            job.status = Status.QUEUED
            dec.pending_approval = False
            logs.append(self._log("nova", "nova-agent",
                f"Human REJECTED — {job.name} returned to queue"))
        self.pending_decision = None
        return logs

    # ── tick ──────────────────────────────────────────────────────────────────

    def tick(self, delta: float = 2.0) -> List[Dict]:
        new_logs = []
        now = time.time()

        for job in list(self.jobs.values()):
            if job.status != Status.RUNNING:
                continue

            # Stall?
            if job.stalled_until > now:
                continue

            if random.random() < 0.12:
                stall_type = random.choice([
                    "disk I/O wait", "network fetch", "checkpoint flush", "GPU sync barrier"
                ])
                stall_secs = random.uniform(2, 5)
                job.stalled_until = now + stall_secs
                new_logs.append(self._log("warn", "k8s-controller",
                    f"{job.name}: {stall_type} — stall {stall_secs:.1f}s"))
                continue

            step = random.uniform(0.6, 2.8)
            job.progress = min(100.0, job.progress + step)

            # Checkpoint every ~5 epochs
            old_epoch = job.checkpoint_epoch
            job.checkpoint_epoch = int(job.progress / 5)
            if job.checkpoint_epoch > old_epoch:
                mb = random.randint(128, 2048)
                new_logs.append(self._log("checkpoint", "minio-checkpoint",
                    f"{job.name}: checkpoint epoch={job.checkpoint_epoch} "
                    f"saved {mb}MB → s3://nova-checkpoints/{job.id}/ep{job.checkpoint_epoch}.pt"))

            if job.progress >= 100.0:
                job.status = Status.DONE
                hrs = job.hours_running()
                savings = job.cores * hrs * 0.15
                self._savings_dollars += savings
                self.cluster.release(job)
                new_logs.append(self._log("success", "nova-agent",
                    explain("done", job=job.name, hrs=hrs,
                            cores=job.cores, ram=job.ram_gb)))
                reason = explain("done", job=job.name, hrs=hrs,
                                 cores=job.cores, ram=job.ram_gb)
                self._record(Decision(self._next_dec_id(), "COMPLETED", job.name,
                                      DecisionMode.AUTONOMOUS, reason, 0))
                self._try_resume_paused(new_logs)
                self._try_start_scheduled(new_logs)

        return new_logs

    def _try_resume_paused(self, logs: List[Dict]):
        for job in sorted(
            [j for j in self.jobs.values() if j.status == Status.PAUSED],
            key=lambda j: j.paused_progress, reverse=True
        ):
            spot = self._spot_used_cores()
            if self.cluster.can_fit(job, spot):
                job.status = Status.RUNNING
                job.progress = job.paused_progress
                self.cluster.allocate(job)
                reason = explain("resume", job=job.name,
                                 epoch=job.checkpoint_epoch, pct=job.paused_progress)
                self._record(Decision(self._next_dec_id(), "RESUMED", job.name,
                                      DecisionMode.AUTONOMOUS, reason, 0))
                logs.append(self._log("nova", "nova-agent",
                    f"Resumed {job.name} from epoch {job.checkpoint_epoch} "
                    f"({job.paused_progress:.0f}% saved)"))
                break

    def _try_start_scheduled(self, logs: List[Dict]):
        for job in [j for j in self.jobs.values() if j.status == Status.SCHEDULED]:
            spot = self._spot_used_cores()
            if self.cluster.can_fit(job, spot):
                self._start_job(job)
                job.status = Status.RUNNING
                logs.append(self._log("nova", "nova-agent",
                    f"Slot opened — starting scheduled job {job.name} "
                    f"({job.cores}c/{job.ram_gb}GB)"))
                break

    # ── demo scenarios ────────────────────────────────────────────────────────

    def simulate_utilization_drop(self, drop_cores: int):
        self.cluster.used_cores = max(20, self.cluster.used_cores - drop_cores)
        self.cluster.used_ram_gb = max(80, self.cluster.used_ram_gb - drop_cores * 4)
        self._try_start_scheduled([])

    def simulate_production_spike(self, spike_cores: int):
        self.cluster.used_cores = min(
            self.cluster.total_cores - 5,
            self.cluster.used_cores + spike_cores
        )
        self.cluster.used_ram_gb = min(
            self.cluster.total_ram_gb - 20,
            self.cluster.used_ram_gb + spike_cores * 4
        )

    def simulate_prometheus_down(self):
        self.cluster.prometheus_healthy = False
        self.conservative_mode = True
        self._log("error", "prometheus", "Prometheus scrape FAILED — entering conservative mode")

    def simulate_prometheus_recovered(self):
        self.cluster.prometheus_healthy = True
        self.conservative_mode = False
        self._log("success", "prometheus", "Prometheus healthy — conservative mode DEACTIVATED")

    # ── state snapshot ────────────────────────────────────────────────────────

    def get_state(self) -> Dict[str, Any]:
        spot_used = self._spot_used_cores()
        counts = {s: 0 for s in [Status.RUNNING, Status.QUEUED,
                                   Status.PAUSED, Status.DONE, Status.SCHEDULED]}
        for j in self.jobs.values():
            counts[j.status] = counts.get(j.status, 0) + 1

        return {
            "cluster": {
                "total_cores":        self.cluster.total_cores,
                "total_ram_gb":       self.cluster.total_ram_gb,
                "used_cores":         self.cluster.used_cores,
                "used_ram_gb":        self.cluster.used_ram_gb,
                "free_cores":         self.cluster.free_cores(),
                "free_ram_gb":        self.cluster.free_ram_gb(),
                "utilization_pct":    self.cluster.utilization_pct(),
                "spot_used_cores":    spot_used,
                "spot_cap_cores":     self.cluster.spot_cap_cores(),
                "spot_pct":           round(spot_used / self.cluster.total_cores * 100, 1),
                "prometheus_healthy": self.cluster.prometheus_healthy,
                "conservative_mode":  self.conservative_mode,
            },
            "jobs":       [j.to_dict() for j in self.jobs.values()],
            "decisions":  [d.to_dict() for d in self.decisions[:20]],
            "pending_decision": self.pending_decision.to_dict() if self.pending_decision else None,
            "savings_dollars": round(self._savings_dollars, 2),
            "job_counts": counts,
        }
