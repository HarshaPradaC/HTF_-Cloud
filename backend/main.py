# DEMO: Python simulates Go controller behavior.
# Production: Go controller-runtime, real K8s APIs, trained Prophet+XGBoost models.

import asyncio
import json
import os
import random
import time
from datetime import datetime
from typing import List, Set

import httpx
import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from rich.console import Console
from rich.theme import Theme

from scheduler import (
    ClusterState, DecisionMode, Job, NOVAScheduler, Status
)

# ─── Rich terminal ────────────────────────────────────────────────────────────

NOVA_THEME = Theme({
    "k8s":        "bold blue",
    "ml":         "bold magenta",
    "checkpoint": "bold green",
    "nova":       "bold cyan",
    "market":     "bold yellow",
    "info":       "cyan",
    "success":    "bold green",
    "warn":       "yellow",
    "error":      "bold red",
})
console = Console(theme=NOVA_THEME)

# ─── FastAPI ──────────────────────────────────────────────────────────────────

app = FastAPI(title="NOVA v2 — Agentic Spot Market Scheduler")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

scheduler = NOVAScheduler()
ws_clients: Set[WebSocket] = set()
log_buffer: List[dict] = []
history: List[dict] = []   # utilization history for chart

# ─── WebSocket broadcast ──────────────────────────────────────────────────────

async def broadcast(payload: dict):
    dead = set()
    for ws in ws_clients:
        try:
            await ws.send_text(json.dumps(payload))
        except Exception:
            dead.add(ws)
    ws_clients -= dead

async def broadcast_log(entry: dict):
    log_buffer.append(entry)
    if len(log_buffer) > 400:
        log_buffer.pop(0)
    level = entry.get("level", "info")
    component = entry.get("component", "system")
    message = entry.get("message", "")
    style = level if level in ("k8s","ml","checkpoint","nova","market",
                               "success","warn","error") else "info"
    console.print(f"[dim]{entry['ts']}[/]  [{style}][{component}][/]  {message}")
    await broadcast({"type": "log", "entry": entry})

def make_log(level: str, component: str, message: str) -> dict:
    return {
        "ts": datetime.now().strftime("%H:%M:%S.%f")[:-3],
        "level": level,
        "component": component,
        "message": message,
    }

# ─── Ambient log templates ────────────────────────────────────────────────────

def ambient_templates() -> List[dict]:
    s = scheduler
    st = s.get_state()
    util = st["cluster"]["utilization_pct"]
    spot = st["cluster"]["spot_used_cores"]
    cap  = st["cluster"]["spot_cap_cores"]
    running_count = st["job_counts"].get("RUNNING", 0)
    ckpt_count    = sum(j["checkpoint_epoch"] for j in st["jobs"])
    ckpt_mb       = random.randint(128, 4096)
    cpu_delta     = round(random.uniform(-3.2, 4.8), 2)
    iso_score     = round(random.uniform(0.01, 0.18), 4)
    node_cpu      = round(util + random.uniform(-2, 2), 1)
    used          = st["cluster"]["used_cores"]
    total         = st["cluster"]["total_cores"]
    free          = st["cluster"]["free_cores"]
    prom_ok       = "healthy" if st["cluster"]["prometheus_healthy"] else "UNREACHABLE"

    return [
        {"level": "k8s",        "component": "k8s-controller",
         "message": f"Reconcile loop: {running_count} running pods, "
                    f"used={used}c/{total}c, free={free}c"},
        {"level": "k8s",        "component": "cadvisor",
         "message": f"cAdvisor stats: cpu_usage={node_cpu:.1f}% mem_rss=17.3GB "
                    f"net_rx=142MB/s net_tx=38MB/s"},
        {"level": "k8s",        "component": "cadvisor",
         "message": f"node/compute-04 cpu_throttle=0.0% memory_working_set={util:.1f}%"},
        {"level": "k8s",        "component": "kube-state",
         "message": f"kube-state-metrics scrape OK — pods={total} nodes=12 pvcs=34"},
        {"level": "k8s",        "component": "kueue-ctrl",
         "message": f"ClusterQueue nova-batch: admitted={running_count} "
                    f"pending={st['job_counts'].get('QUEUED',0)} borrowing=false"},
        {"level": "k8s",        "component": "volcano-gang",
         "message": f"Gang-schedule check: minMember satisfied for all active PodGroups"},
        {"level": "k8s",        "component": "webhook",
         "message": "MutatingWebhookConfiguration nova-sidecar: ready, latency=0.8ms"},
        {"level": "k8s",        "component": "pdb-ctrl",
         "message": f"PodDisruptionBudget nova-batch: disruptions_allowed="
                    f"{max(0, running_count - 1)} current_healthy={running_count}"},
        {"level": "ml",         "component": "prophet-svc",
         "message": f"Prophet 24h forecast updated: peak={util+12:.1f}% "
                    f"@14:30, trough={max(20,util-25):.1f}% @03:00 — confidence=0.91"},
        {"level": "ml",         "component": "prophet-svc",
         "message": f"Seasonality decomposition: trend={util:.1f}% "
                    f"weekly_effect=+3.2% daily_effect={cpu_delta:+.2f}%"},
        {"level": "ml",         "component": "xgboost-rt",
         "message": f"Runtime estimate refresh: "
                    f"{random.randint(2,8)} active model fits, "
                    f"RMSE=0.{random.randint(11,19)}h"},
        {"level": "ml",         "component": "isolation-forest",
         "message": f"Anomaly check: cpu_delta={cpu_delta:+.2f}% "
                    f"score={iso_score:.4f} threshold=0.15 → "
                    f"{'ANOMALY' if iso_score > 0.15 else 'normal'}"},
        {"level": "ml",         "component": "isolation-forest",
         "message": f"Feature vector: [hour={datetime.now().hour}, "
                    f"weekday={datetime.now().weekday()}, util={util:.1f}, "
                    f"delta={cpu_delta:+.2f}] — seasonality-adjusted"},
        {"level": "checkpoint",  "component": "minio-checkpoint",
         "message": f"MinIO heartbeat: s3://nova-checkpoints — "
                    f"{ckpt_count} objects, {ckpt_mb}MB, latency=2ms"},
        {"level": "checkpoint",  "component": "minio-checkpoint",
         "message": f"Checkpoint GC: retained last 3 epochs per job, "
                    f"freed {random.randint(50,300)}MB"},
        {"level": "nova",       "component": "nova-agent",
         "message": f"Blast radius: spot={spot}c / cap={cap}c "
                    f"({spot/max(1,total)*100:.1f}% of cluster) — within limit"},
        {"level": "nova",       "component": "nova-agent",
         "message": f"Risk evaluator: conservative_mode={s.conservative_mode} "
                    f"pending_approvals={1 if s.pending_decision else 0}"},
        {"level": "info",       "component": "prometheus",
         "message": f"Prometheus scrape cycle complete — status={prom_ok} "
                    f"targets=47 duration=1.2s"},
        {"level": "info",       "component": "thanos-query",
         "message": f"Thanos cross-cluster query OK: "
                    f"clusters=[dc-east, dc-west, dc-central] latency=48ms"},
        {"level": "info",       "component": "grafana",
         "message": "Grafana dashboard nova-overview: 4 panels refreshed, "
                    "alerts=0 silences=0"},
        {"level": "market",     "component": "spot-market",
         "message": f"Dynamic pricing update: "
                    f"base_rate=$0.15/core-hr spot_discount={random.randint(30,55)}% "
                    f"demand_factor={random.uniform(0.7,1.3):.2f}x"},
        {"level": "market",     "component": "spot-market",
         "message": f"Team credits: analytics=847 ml-platform=612 "
                    f"data-eng=934 finance=1000"},
        {"level": "k8s",        "component": "opa-policy",
         "message": "OPA policy eval: nova.blast_radius PASS, "
                    "nova.preemption_budget PASS, nova.namespace_isolation PASS"},
        {"level": "info",       "component": "prometheus",
         "message": f"AlertManager: 0 firing alerts, "
                    f"inhibited=2 (maintenance window) silenced=0"},
        {"level": "k8s",        "component": "k8s-controller",
         "message": f"Node pool autoscaler: scale_up=false scale_down=false "
                    f"utilization_threshold=80% current={util:.1f}%"},
        {"level": "ml",         "component": "xgboost-rt",
         "message": f"P95 runtime CI: [{random.randint(2,5):.0f}h, "
                    f"{random.randint(6,12):.0f}h] — "
                    f"training_samples={random.randint(1200,3400)}"},
        {"level": "checkpoint",  "component": "minio-checkpoint",
         "message": f"Presigned URL refresh: {running_count} active jobs, "
                    f"TTL=3600s, encryption=AES-256"},
        {"level": "info",       "component": "prometheus",
         "message": f"NVIDIA DCGM exporter: gpu_util={random.randint(0,45)}% "
                    f"gpu_mem={random.randint(10,80)}% temp={random.randint(42,71)}C"},
        {"level": "k8s",        "component": "kube-state",
         "message": f"PersistentVolumeClaim nova-scratch: "
                    f"capacity=500Gi used={random.randint(80,220)}Gi phase=Bound"},
        {"level": "nova",       "component": "nova-agent",
         "message": f"Fairness check: "
                    f"teams_served_last_hour={random.randint(2,5)} "
                    f"max_queue_wait={random.randint(3,18)}min"},
    ]

# ─── Background: tick ─────────────────────────────────────────────────────────

async def background_tick():
    while True:
        await asyncio.sleep(2)

        # Micro-jitter on base load
        jitter = random.randint(-3, 3)
        scheduler.cluster.used_cores = max(
            60, min(scheduler.cluster.total_cores - 5,
                    scheduler.cluster.used_cores + jitter)
        )

        tick_logs = scheduler.tick(2.0)
        for entry in tick_logs:
            await broadcast_log(entry)

        state = scheduler.get_state()

        # Record history for chart
        history.append({
            "t": datetime.now().strftime("%H:%M:%S"),
            "util": state["cluster"]["utilization_pct"],
            "spot": state["cluster"]["spot_pct"],
        })
        if len(history) > 60:
            history.pop(0)

        await broadcast({
            "type": "state",
            "state": state,
            "history": history[-30:],
        })

# ─── Background: ambient log stream ──────────────────────────────────────────

async def ambient_log_stream():
    await asyncio.sleep(3)
    while True:
        delay = random.uniform(1.6, 4.2)
        await asyncio.sleep(delay)
        templates = ambient_templates()
        entry_data = random.choice(templates)
        entry = make_log(entry_data["level"], entry_data["component"], entry_data["message"])
        await broadcast_log(entry)

# ─── Demo job definitions ─────────────────────────────────────────────────────

def make_demo_jobs() -> List[Job]:
    now = time.time()
    return [
        Job("j1", "Tax Compliance Report",    "alice@corp",  "finance",
            cores=2,  ram_gb=8,   priority="low",  deadline="today",
            resumable=True,  bid_multiplier=1.2, submitted_at=now),
        Job("j2", "Monthly Sales Report",     "bob@corp",    "analytics",
            cores=4,  ram_gb=16,  priority="low",  deadline="friday",
            resumable=True,  bid_multiplier=1.0, submitted_at=now+1),
        Job("j3", "Customer Churn Analysis",  "carol@corp",  "data-eng",
            cores=3,  ram_gb=12,  priority="low",  deadline=None,
            resumable=True,  bid_multiplier=0.8, submitted_at=now+2),
        Job("j4", "Fraud Model Retrain",      "dave@corp",   "ml-platform",
            cores=32, ram_gb=96,  priority="low",  deadline=None,
            resumable=True,  bid_multiplier=1.0, submitted_at=now+3),
        Job("j5", "Recommendation Model",     "eve@corp",    "ml-platform",
            cores=28, ram_gb=80,  priority="low",  deadline=None,
            resumable=True,  bid_multiplier=0.9, submitted_at=now+4),
    ]

# ─── Routes ───────────────────────────────────────────────────────────────────

@app.get("/state")
async def get_state():
    return {**scheduler.get_state(), "history": history[-30:]}

@app.get("/logs")
async def get_logs():
    return log_buffer[-60:]

@app.post("/demo/load-jobs")
async def load_jobs():
    for job in make_demo_jobs():
        dec = scheduler.submit_job(job)
        msg = f"Submitted {job.name} → {dec.action}"
        entry = make_log("nova", "nova-agent", msg)
        await broadcast_log(entry)

    # Sidecar injection logs
    for jname in ["Tax Compliance Report", "Monthly Sales Report", "Customer Churn Analysis"]:
        entry = make_log("k8s", "webhook",
            f"MutatingWebhook: injected nova-checkpoint-sidecar into {jname}")
        await broadcast_log(entry)
        await asyncio.sleep(0.15)
        entry = make_log("checkpoint", "minio-checkpoint",
            f"Sidecar ready: {jname} — PyTorch hooks registered, MinIO bucket verified")
        await broadcast_log(entry)
        await asyncio.sleep(0.1)

    state = scheduler.get_state()
    await broadcast({"type": "state", "state": state, "history": history[-30:]})
    return {"ok": True, "decisions": len(scheduler.decisions)}

@app.post("/demo/lunch-dip")
async def lunch_dip():
    steps = [12, 10, 8, 6]
    for i, drop in enumerate(steps):
        scheduler.simulate_utilization_drop(drop)
        util = scheduler.cluster.utilization_pct()
        entries = [
            make_log("ml", "prophet-svc",
                f"Lunch-window forecast: utilization dropping to {util:.1f}% "
                f"(step {i+1}/4) — pattern matches historical 12:00-14:00 trough"),
            make_log("k8s", "kueue-ctrl",
                f"ClusterQueue nova-batch: {drop}c freed by production ramp-down, "
                f"re-evaluating pending queue"),
            make_log("nova", "nova-agent",
                f"Utilization at {util:.1f}% — checking scheduled jobs for opportunistic start"),
        ]
        for e in entries:
            await broadcast_log(e)
            await asyncio.sleep(0.3)

        logs = []
        scheduler._try_start_scheduled(logs)
        scheduler._try_resume_paused(logs)
        for log in logs:
            await broadcast_log(log)

        state = scheduler.get_state()
        await broadcast({"type": "state", "state": state, "history": history[-30:]})
        await asyncio.sleep(0.9)

    return {"ok": True}

@app.post("/demo/production-spike")
async def production_spike():
    steps = [8, 7, 6, 5]
    for i, spike in enumerate(steps):
        scheduler.simulate_production_spike(spike)
        util = scheduler.cluster.utilization_pct()
        cpu_delta = round(random.uniform(3.5, 8.2), 2)
        iso_score = round(random.uniform(0.17, 0.31), 4)
        entries = [
            make_log("ml", "isolation-forest",
                f"ANOMALY DETECTED: cpu_delta=+{cpu_delta:.2f}% "
                f"score={iso_score:.4f} > threshold=0.15 "
                f"— NOT Monday-morning seasonality"),
            make_log("warn", "prometheus",
                f"AlertManager: nova_production_spike FIRING — "
                f"utilization={util:.1f}% step={i+1}/4"),
            make_log("k8s", "k8s-controller",
                f"Production namespace pressure: {spike}c reclaimed, "
                f"spot pool contracting to maintain SLA"),
        ]
        for e in entries:
            await broadcast_log(e)
            await asyncio.sleep(0.25)

        state = scheduler.get_state()
        await broadcast({"type": "state", "state": state, "history": history[-30:]})
        await asyncio.sleep(0.8)

    return {"ok": True}

@app.post("/demo/add-high-priority")
async def add_high_priority():
    now = time.time()
    job = Job(
        "j6", "Board Presentation Export", "cfo@corp", "finance",
        cores=6, ram_gb=20, priority="high", deadline="today",
        resumable=False, bid_multiplier=2.0, submitted_at=now,
        affects_production=False,
    )
    dec = scheduler.submit_job(job)
    entries = [
        make_log("nova", "nova-agent",
            f"HIGH PRIORITY job received: {job.name} (bid=2.0x, deadline=today)"),
        make_log("nova", "nova-agent",
            f"Risk eval: {dec.risk_score}/100 → mode={dec.mode}"),
        make_log("nova", "nova-agent", dec.reason),
    ]
    for e in entries:
        await broadcast_log(e)
        await asyncio.sleep(0.2)

    state = scheduler.get_state()
    await broadcast({"type": "state", "state": state, "history": history[-30:]})
    return {"ok": True, "decision": dec.to_dict()}

@app.post("/demo/trigger-critical")
async def trigger_critical():
    now = time.time()
    job = Job(
        "j7", "Emergency Trading Report", "cto@corp", "finance",
        cores=40, ram_gb=160, priority="high", deadline="today",
        resumable=False, bid_multiplier=2.0, submitted_at=now,
        affects_production=True,
    )
    dec = scheduler.submit_job(job)
    entries = [
        make_log("error", "nova-agent",
            f"CRITICAL job: {job.name} — affects_production=True, "
            f"non-resumable, 40 cores"),
        make_log("error", "nova-agent",
            f"Risk score: {dec.risk_score}/100 → ASK_PERMISSION"),
        make_log("warn", "nova-agent",
            "Halting scheduler — waiting for human approval before any preemption"),
    ]
    for e in entries:
        await broadcast_log(e)
        await asyncio.sleep(0.2)

    state = scheduler.get_state()
    await broadcast({"type": "state", "state": state, "history": history[-30:]})
    return {"ok": True, "decision": dec.to_dict()}

@app.post("/demo/prometheus-down")
async def prometheus_down():
    scheduler.simulate_prometheus_down()
    entries = [
        make_log("error", "prometheus", "Prometheus scrape target unreachable — "
                 "retrying (1/3)..."),
        make_log("error", "prometheus", "Prometheus scrape target unreachable — "
                 "retrying (2/3)..."),
        make_log("error", "prometheus", "Prometheus scrape FAILED — "
                 "falling back to K8s Metrics API"),
        make_log("warn",  "nova-agent",  "Conservative mode ACTIVATED — "
                 "no new preemptions until observability restored"),
    ]
    for e in entries:
        await broadcast_log(e)
        await asyncio.sleep(0.3)

    state = scheduler.get_state()
    await broadcast({"type": "state", "state": state, "history": history[-30:]})
    return {"ok": True}

@app.post("/demo/prometheus-recovered")
async def prometheus_recovered():
    scheduler.simulate_prometheus_recovered()
    entries = [
        make_log("success", "prometheus", "Prometheus scrape recovered — "
                 "all 47 targets healthy"),
        make_log("success", "nova-agent",  "Conservative mode DEACTIVATED — "
                 "full scheduling resumed"),
    ]
    for e in entries:
        await broadcast_log(e)
        await asyncio.sleep(0.2)

    state = scheduler.get_state()
    await broadcast({"type": "state", "state": state, "history": history[-30:]})
    return {"ok": True}

# ─── Approval routes ──────────────────────────────────────────────────────────

@app.post("/approval/approve")
async def approval_approve():
    logs = scheduler.approve_action()
    for e in logs:
        await broadcast_log(e)
    state = scheduler.get_state()
    await broadcast({"type": "state", "state": state, "history": history[-30:]})
    return {"ok": True}

@app.post("/approval/nova-suggestion")
async def approval_nova_suggestion():
    logs = scheduler.use_nova_suggestion()
    for e in logs:
        await broadcast_log(e)
    state = scheduler.get_state()
    await broadcast({"type": "state", "state": state, "history": history[-30:]})
    return {"ok": True}

@app.post("/approval/reject")
async def approval_reject():
    logs = scheduler.reject_action()
    for e in logs:
        await broadcast_log(e)
    state = scheduler.get_state()
    await broadcast({"type": "state", "state": state, "history": history[-30:]})
    return {"ok": True}

# ─── NOVA Chat ────────────────────────────────────────────────────────────────

CHAT_FALLBACKS = {
    "tax":         lambda s: f"Tax Compliance Report runs first because it has a TODAY deadline "
                             f"(priority weight=3). NOVA's ordering: deadline=today > friday > high_bid > fairness. "
                             f"Current cluster: {s['cluster']['utilization_pct']}% utilized.",
    "first":       lambda s: f"Tax Compliance Report runs first because it has a TODAY deadline "
                             f"(priority weight=3). NOVA's ordering: deadline=today > friday > high_bid > fairness. "
                             f"Current cluster: {s['cluster']['utilization_pct']}% utilized.",
    "order":       lambda s: f"Job ordering: deadline=today(3pts) > deadline=friday(1pt) > "
                             f"high priority > bid_multiplier > team_fairness > FIFO. "
                             f"Currently {s['job_counts'].get('RUNNING',0)} running, "
                             f"{s['job_counts'].get('QUEUED',0)} queued.",
    "waiting":     lambda s: f"Fraud Model (32c) and Recommendation Model (28c) are SCHEDULED — "
                             f"cluster is at {s['cluster']['utilization_pct']}% util, "
                             f"spot pool {s['cluster']['spot_used_cores']}c/{s['cluster']['spot_cap_cores']}c used. "
                             f"They'll start during the lunch dip.",
    "scheduled":   lambda s: f"Large jobs wait for Prophet to forecast a utilization drop. "
                             f"Current spot: {s['cluster']['spot_used_cores']}c / {s['cluster']['spot_cap_cores']}c cap "
                             f"({s['cluster']['spot_pct']}% of cluster).",
    "blast":       lambda s: f"Blast radius is hard-capped at 40% of cluster ({s['cluster']['spot_cap_cores']} cores). "
                             f"Currently using {s['cluster']['spot_used_cores']}c "
                             f"({s['cluster']['spot_pct']}%). This prevents spot jobs from "
                             f"starving production workloads.",
    "cap":         lambda s: f"The 40% spot cap ensures production always has 60 cores available. "
                             f"Spot used: {s['cluster']['spot_used_cores']}c / {s['cluster']['spot_cap_cores']}c.",
    "spot":        lambda s: f"Spot pool: {s['cluster']['spot_used_cores']}c used / "
                             f"{s['cluster']['spot_cap_cores']}c cap ({s['cluster']['spot_pct']}%). "
                             f"Hard limit at 40% of {s['cluster']['total_cores']} total cores.",
    "prometheus":  lambda s: f"If Prometheus goes down, NOVA enters conservative mode — "
                             f"no new preemptions, queue freezes. Currently: "
                             f"{'HEALTHY' if s['cluster']['prometheus_healthy'] else 'DOWN — conservative mode ACTIVE'}.",
    "down":        lambda s: f"When Prometheus is unreachable, NOVA falls back to K8s Metrics API "
                             f"and activates conservative mode. No scheduling changes until observability recovers.",
    "failsafe":    lambda s: f"Conservative mode = no preemptions, queue frozen. "
                             f"Status: {'ACTIVE' if s['cluster']['conservative_mode'] else 'inactive'}. "
                             f"Prometheus: {'healthy' if s['cluster']['prometheus_healthy'] else 'DOWN'}.",
    "stop":        lambda s: f"ASK_PERMISSION fires when risk ≥ 61/100. Triggers include: "
                             f"affects_production(+40), business hours(+30), not resumable(+20), "
                             f"utilization>70%(+20). Human sees consequences + NOVA's safer suggestion.",
    "human":       lambda s: f"NOVA only asks humans when risk ≥ 61/100. "
                             f"Routine decisions (risk 0-30) run autonomously. "
                             f"Pending approval: {'YES' if s.get('pending_decision') else 'none'}.",
    "red":         lambda s: f"🔴 ASK_PERMISSION = risk ≥ 61. Shows human: proposed action, "
                             f"consequences (approve vs reject), NOVA's safer suggestion, "
                             f"5-minute countdown. {'Currently pending!' if s.get('pending_decision') else 'No pending approvals.'}",
    "utilization": lambda s: f"Current cluster utilization: {s['cluster']['utilization_pct']}% "
                             f"({s['cluster']['used_cores']}c/{s['cluster']['total_cores']}c). "
                             f"Spot pool: {s['cluster']['spot_used_cores']}c/{s['cluster']['spot_cap_cores']}c. "
                             f"Free: {s['cluster']['free_cores']}c/{s['cluster']['free_ram_gb']}GB.",
    "cores":       lambda s: f"Total: {s['cluster']['total_cores']}c. "
                             f"Used: {s['cluster']['used_cores']}c (base prod=64c + spot jobs). "
                             f"Free: {s['cluster']['free_cores']}c. "
                             f"Spot cap: {s['cluster']['spot_cap_cores']}c (40%).",
    "pause":       lambda s: f"NOVA pauses the cheapest victim first (sorted by preemption_cost). "
                             f"Resumable job: cost=progress×0.5. Non-resumable: cost=progress×2.0. "
                             f"Checkpoint saved to MinIO before pause.",
    "preempt":     lambda s: f"Preemption: cheapest victim first (preemption_cost = "
                             f"progress×0.5 if resumable, progress×2.0 if not). "
                             f"Non-resumable jobs are much more expensive to preempt.",
    "checkpoint":  lambda s: f"Checkpoints saved to s3://nova-checkpoints/ via MutatingWebhook sidecar. "
                             f"PyTorch hooks flush every 5 epochs. Resumable jobs restart from last epoch.",
    "go":          lambda s: "Production uses Go controller-runtime for <30s SLA. "
                             "Python handles AI prediction (Prophet, XGBoost, Isolation Forest) off the "
                             "critical path, cached in Redis. This demo simulates the Go controller in Python.",
    "python":      lambda s: "Python runs the AI prediction layer only (off critical path, cached). "
                             "The Go controller handles hot-path scheduling at <30s SLA. "
                             "Template engine generates explanations — no LLM per decision.",
    "architecture": lambda s: "10-layer architecture: Workload Sources → Checkpoint Sidecar → "
                              "Observability → AI Prediction (Python) → Go Controller → "
                              "Agentic Decision Layer → Spot Market → K8s Executor → "
                              "Multi-Cloud Burst → Command Center.",
    "ml":          lambda s: f"ML stack: Prophet (24h forecast, handles seasonality natively), "
                             f"XGBoost (runtime estimate, P95 CI), "
                             f"Isolation Forest+seasonality (anomaly detection — Monday 9am is NOT anomalous).",
    "savings":     lambda s: f"Recovered this session: ${s['savings_dollars']:.2f}. "
                             f"Formula: completed_cores × hours_running × $0.15/core-hour. "
                             f"Demo target: $12,840 overnight.",
}

NOVA_SYSTEM_PROMPT = """You are NOVA, an agentic internal spot market scheduler for private data centers.
You are knowledgeable about:
- Kubernetes scheduling (Kueue, Volcano, gang scheduling, PodDisruptionBudgets)
- ML workload management (Prophet forecasting, XGBoost runtime estimation, Isolation Forest anomaly detection)
- Risk scoring and autonomous decision modes (AUTONOMOUS/NOTIFY_AND_ACT/ASK_PERMISSION)
- Blast radius management (40% spot cap)
- Prometheus observability and failsafe modes
- Checkpoint/resume via MinIO and MutatingWebhook sidecars

Answer concisely as an SRE-focused AI assistant. Use technical language. Reference live cluster numbers when relevant.
Keep responses under 150 words. No fluff. Be direct."""

@app.post("/chat")
async def nova_chat(body: dict):
    message = body.get("message", "")
    state = scheduler.get_state()

    # Template fallback check (keyword match)
    msg_lower = message.lower()
    for keyword, fn in CHAT_FALLBACKS.items():
        if keyword in msg_lower:
            return {"response": fn(state), "source": "template"}

    # Try Claude API
    api_key = os.environ.get("ANTHROPIC_API_KEY", "")
    if not api_key:
        return {
            "response": (
                f"Cluster status: {state['cluster']['utilization_pct']}% utilized, "
                f"{state['job_counts'].get('RUNNING',0)} running, "
                f"spot pool {state['cluster']['spot_used_cores']}c/{state['cluster']['spot_cap_cores']}c. "
                f"Set ANTHROPIC_API_KEY for full NOVA Chat. "
                f"Template answers available for: utilization, blast radius, preemption, "
                f"scheduling, Prometheus failsafe, architecture."
            ),
            "source": "template"
        }

    cluster_ctx = (
        f"Live cluster: util={state['cluster']['utilization_pct']}%, "
        f"used={state['cluster']['used_cores']}c/{state['cluster']['total_cores']}c, "
        f"spot={state['cluster']['spot_used_cores']}c/{state['cluster']['spot_cap_cores']}c, "
        f"running={state['job_counts'].get('RUNNING',0)}, "
        f"queued={state['job_counts'].get('QUEUED',0)}, "
        f"savings=${state['savings_dollars']:.2f}, "
        f"conservative_mode={state['cluster']['conservative_mode']}, "
        f"prometheus={'healthy' if state['cluster']['prometheus_healthy'] else 'DOWN'}"
    )

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                "https://api.anthropic.com/v1/messages",
                headers={
                    "x-api-key": api_key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
                json={
                    "model": "claude-sonnet-4-6",
                    "max_tokens": 300,
                    "system": f"{NOVA_SYSTEM_PROMPT}\n\n{cluster_ctx}",
                    "messages": [{"role": "user", "content": message}],
                },
            )
            data = resp.json()
            text = data["content"][0]["text"]
            return {"response": text, "source": "claude"}
    except Exception as exc:
        return {
            "response": f"API unavailable ({exc.__class__.__name__}). "
                        f"Cluster: {state['cluster']['utilization_pct']}% util, "
                        f"spot {state['cluster']['spot_used_cores']}c/{state['cluster']['spot_cap_cores']}c.",
            "source": "template"
        }

# ─── WebSocket ────────────────────────────────────────────────────────────────

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    ws_clients.add(ws)
    try:
        # Send initial burst
        state = scheduler.get_state()
        await ws.send_text(json.dumps({
            "type": "init",
            "state": state,
            "history": history[-30:],
            "logs": log_buffer[-40:],
        }))
        while True:
            await asyncio.sleep(30)
    except WebSocketDisconnect:
        ws_clients.discard(ws)
    except Exception:
        ws_clients.discard(ws)

# ─── Startup ──────────────────────────────────────────────────────────────────

@app.on_event("startup")
async def startup_event():
    console.print("[nova]NOVA v2[/] — Agentic Internal Spot Market Scheduler")
    console.print("[info]Starting background workers...[/]")
    asyncio.create_task(background_tick())
    asyncio.create_task(ambient_log_stream())

    # Boot log burst
    boot_logs = [
        make_log("k8s", "k8s-controller",
                 "Controller-manager started — leader election won, watching nova-batch namespace"),
        make_log("k8s", "webhook",
                 "MutatingWebhookConfiguration nova-sidecar registered — "
                 "cert valid, caBundle injected"),
        make_log("k8s", "kueue-ctrl",
                 "Kueue ClusterQueue nova-batch: capacity=100c/400GB, "
                 "borrowing disabled, preemption=LowerPriority"),
        make_log("k8s", "volcano-gang",
                 "Volcano scheduler plugin loaded — gang-scheduling minMember enforcement active"),
        make_log("ml",  "prophet-svc",
                 "Prophet service warm — 24h forecast loaded, "
                 "seasonality decomposition ready"),
        make_log("ml",  "isolation-forest",
                 "Isolation Forest model loaded — contamination=0.05, "
                 "seasonality features: [hour, weekday, week_of_month]"),
        make_log("checkpoint", "minio-checkpoint",
                 "MinIO connection established — s3://nova-checkpoints, "
                 "bucket policy=nova-lifecycle-7d"),
        make_log("info", "prometheus",
                 "Prometheus scrape config loaded — 47 targets, "
                 "cAdvisor+DCGM+kube-state-metrics active"),
        make_log("nova", "nova-agent",
                 "NOVA v2 online — risk evaluator ready, "
                 "blast_radius_cap=40%, conservative_mode=False"),
        make_log("market", "spot-market",
                 "Spot market initialized — base_rate=$0.15/core-hr, "
                 "team_credits loaded, OPA policies active"),
    ]
    for e in boot_logs:
        log_buffer.append(e)

    history.append({
        "t": datetime.now().strftime("%H:%M:%S"),
        "util": scheduler.cluster.utilization_pct(),
        "spot": 0.0,
    })
    console.print("[success]NOVA v2 ready on http://localhost:8000[/]")

if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=False)
