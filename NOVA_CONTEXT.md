# NOVA v2 — Project Context for Claude Code

## What is NOVA
An Agentic Internal Spot Market Scheduler for private data centers.
Private data centers run at 15-20% CPU utilization. 80% of servers sit idle.
NOVA fills idle servers with batch jobs, reclaims them for production in <30s,
and decides autonomously for safe actions or asks humans for risky ones.
Tagline: "The AWS Spot Instance experience for servers you already own."
Hackathon: T3PS1 — Theme 3, Problem Statement 1.

---

## Project Structure
```
nova-demo/
  backend/
    scheduler.py     ← Job brain: ordering, risk scoring, 3 modes, blast radius
    main.py          ← FastAPI + WebSocket + Rich logs + ambient stream + jitter
    requirements.txt
  frontend/
    src/App.jsx      ← React dashboard: gauge, chart, jobs, terminal, modal, chat
    src/main.jsx
    index.html
    package.json
    vite.config.js
```

---

## Architecture (10 Layers)

| Layer | Name | What It Does |
|-------|------|--------------|
| 0 | Workload Sources | ML training, Spark, ETL, CI/CD, reports — no code changes needed |
| 1 | Checkpoint Sidecar | MutatingWebhook injects sidecar — PyTorch hooks, MinIO storage, blast radius ≤40% |
| 2 | Observability | Prometheus+Thanos, cAdvisor, NVIDIA DCGM, kube-state-metrics |
| 3 | AI Prediction (Python, OFF critical path) | Prophet (24hr forecast), Isolation Forest+seasonality (anomaly), XGBoost (runtime estimate) |
| 4 | NOVA Controller (Go, hot path <30s SLA) | Kueue (queuing) + Volcano (gang scheduling) as foundation — NOVA adds intelligence on top |
| 5 | Agentic Decision Layer | Risk evaluator 0-100 → 🟢AUTO / 🟡NOTIFY / 🔴ASK — NOVA's core contribution |
| 6 | Internal Spot Market | Team credits 1000/week, bid per core-hour, dynamic pricing, OPA policies |
| 7 | K8s Executor | kubectl evict, patch ClusterQueue, PodDisruptionBudget, PostgreSQL audit log |
| 8 | Multi-Cloud + Hybrid Burst | EKS/AKS/GKE/bare-metal — auto-burst to public cloud spot when internal exhausted |
| 9 | Command Center | Live dashboard + NOVA Chat (Claude API, on-demand only) |

---

## Risk Evaluator (Layer 5 detail)
```
+30  business hours (9am-6pm weekdays)
+25  job runtime > 4 hours
+20  job not resumable (no checkpoint)
+40  affects production namespace
+20  cluster utilization > 70%
+15  Monday 9am (seasonality — not anomaly)
-10  valid checkpoint exists
-15  team bid is low (they accept preemption)
```

## 3 Decision Modes
- 🟢 AUTONOMOUS (0-30): Act immediately. Template explanation. No human needed.
- 🟡 NOTIFY & ACT (31-60): Act + send Slack notification.
- 🔴 ASK PERMISSION (61+): STOP. Show human UI. Wait up to 5 min.
  Human sees: [APPROVE] [USE NOVA'S SUGGESTION] [REJECT]

---

## Demo Jobs
```python
j1: Tax Compliance Report   — 2 cores,  8GB,  deadline=TODAY,  bid=1.2x  → runs FIRST
j2: Monthly Sales Report    — 4 cores, 16GB,  deadline=friday, bid=1.0x  → runs second
j3: Customer Churn Analysis — 3 cores, 12GB,  no deadline,     bid=0.8x  → runs third
j4: Fraud Model Retrain     — 32 cores, 96GB, no deadline,     bid=1.0x  → SCHEDULED (too big)
j5: Recommendation Model    — 28 cores, 80GB, no deadline,     bid=0.9x  → SCHEDULED (too big)
j6: Board Presentation      — 6 cores,  20GB, HIGH priority,   bid=2.0x  → preempts j3 autonomously
j7: Emergency Trading Report— 40 cores,160GB, HIGH priority,   bid=2.0x  → triggers 🔴 modal
```

---

## Smart Job Ordering
```
Priority: deadline=today(3) > deadline=friday(1) > no deadline(0)
Then: high priority > low priority
Then: higher bid_multiplier
Then: team fairness (how long since team last ran a job)
Then: submitted_at (FIFO as tiebreaker)
```

---

## Key Technical Decisions (from senior engineer review)
- Go controller for hot path (not Python) — <30s SLA requires it
- Python only for AI prediction service (off critical path, cached in Redis)
- Template engine for routine explanations (NOT Llama 3.2 — too heavy)
- Claude API only for NOVA Chat (on-demand, never per-decision)
- Prophet over LSTM (handles seasonality natively, easier to demo)
- Isolation Forest + day/hour features (Monday 9am is not anomalous)
- Kueue + Volcano as foundation (NOVA adds intelligence, not replacing them)
- Blast radius hard cap: spot ≤ 40% of cluster at all times
- Prometheus failsafe: if down → K8s Metrics API → conservative mode → no preemptions

---

## Backend Details (main.py)

### Endpoints
```
GET  /state                    → full cluster state
GET  /logs                     → last 60 log entries
POST /demo/load-jobs           → load 5 demo jobs
POST /demo/lunch-dip           → smooth 4-step utilization drop (Prophet window)
POST /demo/production-spike    → smooth 4-step spike (Isolation Forest alert)
POST /demo/add-high-priority   → board export job (🟢 autonomous preemption)
POST /demo/trigger-critical    → trading report job (🔴 ask permission)
POST /demo/prometheus-down     → failsafe mode on
POST /demo/prometheus-recovered→ failsafe mode off
POST /approval/approve         → human approves
POST /approval/nova-suggestion → human picks NOVA's suggestion
POST /approval/reject          → human rejects
POST /chat                     → NOVA Chat (Claude API, model: claude-sonnet-4-6)
WS   /ws                       → real-time state + log stream
```

### Rich Terminal Colors
```
k8s        → blue    (k8s-controller, kube-state, kueue-ctrl, volcano-gang)
ml         → magenta (prophet-svc, isolation-forest, xgboost-rt)
checkpoint → green   (minio-checkpoint)
nova       → cyan    (nova-agent)
market     → yellow  (spot-market)
info       → cyan    (prometheus, thanos-query, grafana)
success    → green
warn       → yellow
error      → red
```

### Ambient Log Stream
Runs forever in background even with no activity:
- K8s reconciliation loops every 1.6-4.2 seconds
- Prophet forecast updates
- Isolation Forest anomaly checks (with live cluster numbers)
- MinIO checkpoint heartbeats
- Prometheus scrape cycles
- Dynamic blast radius display

### Jitter Tick
- Jobs have 12% chance per tick of I/O stall (2-5 seconds)
- Stall types: disk I/O wait, network fetch, checkpoint flush, GPU sync barrier
- Normal progress: 0.6-2.8 units per tick (randomized)
- Micro-fluctuation: ±2-3 cores on base production load so chart breathes

---

## Frontend Details (App.jsx)

### Color Scheme
```
bg:      #060b16  (main background)
card:    #0c1120  (panel background)
border:  #151e33
text:    #e2e8f0
muted:   #64748b
```

### Components
1. Header — NOVA logo, Prometheus status dot, LIVE indicator, conservative mode warning
2. Demo Controls — 7 buttons across the top
3. LEFT column — Utilization gauge (animated) + SpotBar (40% cap) + dual live chart
4. CENTER column — Tabs: Jobs | Decisions | NOVA Chat
5. RIGHT column — Tabs: Decision Modes | System Logs (terminal feed)
6. Approval Modal — risk score, countdown 5min, consequences, NOVA suggestion, 3 buttons

### Chart
- Two lines: total utilization (purple solid) + spot usage (cyan dashed)
- Reference lines: 40% amber (spot cap), 80% red (alert threshold)
- isAnimationActive={true}, animationDuration={600}
- type="monotoneX" for smooth Grafana-like curves

---

## Demo Video Script (8 minutes)
```
0:00  Dashboard idle at 64% — "18% of servers doing nothing"
1:00  Click: Load 5 Jobs
      → 3 start (j1,j2,j3), 2 scheduled (j4,j5)
      → Terminal: sidecar injection logs
      → NOVA Chat: "Why did tax report run first?"
2:30  Watch jobs run — jitter visible, epochs ticking (💾 epoch 4, 8, 12...)
3:30  Click: Lunch Dip
      → Chart drops smoothly over 4 steps
      → Terminal: Prophet logs fire
      → j4, j5 auto-start
5:00  Click: Add HIGH Priority
      → Board export arrives
      → 🟢 AUTONOMOUS — pauses j3 (risk 28/100)
      → "No human needed"
6:15  Click: Trigger Critical ← MONEY SHOT
      → 🔴 RED MODAL fills screen
      → Shows risk 105/100, consequences, NOVA's suggestion
      → Click: USE NOVA'S SUGGESTION
      → Modal closes, logs fire
7:15  Hold on final dashboard
      → Multiple job states visible
      → 12+ decisions in feed
      → Chart shows full session story
      → "53 decisions. $12,840 recovered. 1 human call."
```

---

## Winning Quote
> "NOVA made 53 intelligent decisions overnight, recovered $12,840 in compute value,
>  and only woke up the engineer once — for the one decision that actually needed a human."

---

## Current Status
- scheduler.py ✅ complete
- main.py ✅ complete  
- App.jsx ✅ complete
- NOVA Chat: needs credits at console.anthropic.com → Billing (template fallback works)
- Model string: claude-sonnet-4-6

## Disclaimer for demo
"In production: Go controller handles hot path (<30s SLA), real Kubernetes APIs,
 trained Prophet + XGBoost models. Demo uses Python simulation of the same logic."
