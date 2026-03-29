# NOVA v2 — Agentic Internal Spot Market Scheduler

> "NOVA made 53 intelligent decisions overnight, recovered $12,840 in compute value,
> and only woke up the engineer once — for the one decision that actually needed a human."

Private data centers run at 15–20% CPU utilization. 80% of servers sit idle.
NOVA fills idle servers with batch jobs, reclaims them for production in <30s,
and decides autonomously for safe actions — or asks humans only for risky ones.

**Tagline:** The AWS Spot Instance experience for servers you already own.

---

## What it does

| | |
|---|---|
| **Agentic decisions** | Risk score 0–100 → 🟢 Act alone / 🟡 Act + notify / 🔴 Ask human |
| **Smart queue ordering** | deadline=today > friday > high priority > bid > fairness > FIFO |
| **Blast radius cap** | Spot jobs never exceed 40% of cluster — production always safe |
| **Checkpoint & resume** | MutatingWebhook sidecar saves PyTorch epochs to MinIO |
| **Prometheus failsafe** | If observability goes down → conservative mode → queue freezes |
| **Live terminal feed** | Real K8s controller log output streaming in real time |
| **NOVA Chat** | Ask questions about the cluster in plain English |

---

## Prerequisites

| Tool | Version | Check |
|------|---------|-------|
| Node.js | v18+ | `node --version` |
| npm | v9+ | `npm --version` |

> No Python needed. The backend runs entirely on Node.js.

---

## Quick Start

### 1. Clone the repo

```bash
git clone https://github.com/HarshaPradaC/HTF_-Cloud.git
cd HTF_-Cloud
```

### 2. Install backend dependencies

```bash
cd backend
npm install
```

### 3. Install frontend dependencies

```bash
cd ../frontend
npm install
```

### 4. Run the backend

Open a terminal in the `backend/` folder:

```bash
cd backend
node server.js
```

You should see:

```
╔══════════════════════════════════════════╗
║  NOVA v2 — Agentic Spot Market Scheduler  ║
╚══════════════════════════════════════════╝
✓ Backend listening on http://localhost:8000
```

### 5. Run the frontend

Open a **second terminal** in the `frontend/` folder:

```bash
cd frontend
npm run dev
```

You should see:

```
VITE v5.x  ready in 200ms
➜  Local:   http://localhost:3000/
```

### 6. Open the dashboard

Go to **http://localhost:3000** in your browser.

---

## Demo walkthrough

Click the buttons in this order for the full story:

| Step | Button | What happens |
|------|--------|-------------|
| 1 | **▶ Load 5 Jobs** | Tax report starts first (TODAY deadline), large ML jobs get scheduled, sidecar injection logs appear |
| 2 | Wait ~30s | Watch epochs tick (`💾 epoch 4, 8...`), chart breathes with jitter, ambient K8s logs stream |
| 3 | **↓ Lunch Dip** | Chart drops smoothly, Prophet logs fire, Fraud/Rec Model auto-start |
| 4 | **★ Add HIGH Priority** | Board Export arrives → 🟢 AUTONOMOUS preempts lower job, no modal needed |
| 5 | **🔴 Trigger Critical** | Trading Report → **RED MODAL** fills screen (risk 90+/100) → click **USE NOVA'S SUGGESTION** |
| 6 | **⚠ Prometheus Down** | Conservative mode badge pulses red, queue freezes |
| 7 | **✓ Prometheus Back** | Full scheduling resumes |

---

## Optional: NOVA Chat with Claude API

NOVA Chat works with keyword-based template answers out of the box.
For full AI responses, add your Anthropic API key:

**Mac/Linux:**
```bash
export ANTHROPIC_API_KEY=sk-ant-...
node server.js
```

**Windows (PowerShell):**
```powershell
$env:ANTHROPIC_API_KEY = "sk-ant-..."
node server.js
```

**Windows (CMD):**
```cmd
set ANTHROPIC_API_KEY=sk-ant-...
node server.js
```

Get an API key at [console.anthropic.com](https://console.anthropic.com) → Billing → API Keys.

---

## Project structure

```
HTF_-Cloud/
├── backend/
│   ├── server.js        ← Express + WebSocket server, demo routes, ambient logs
│   ├── scheduler.js     ← Job brain: risk scoring, 3 decision modes, blast radius
│   ├── package.json
│   ├── main.py          ← Python equivalent (reference, requires Python + pip)
│   ├── scheduler.py     ← Python scheduler (reference)
│   └── requirements.txt ← Python deps (reference)
└── frontend/
    ├── src/
    │   ├── App.jsx      ← Full dashboard: gauge, chart, jobs, terminal, modal, chat
    │   └── main.jsx
    ├── index.html
    ├── vite.config.js
    └── package.json
```

---

## Architecture (10 layers)

```
0  Workload Sources      ML training, Spark, ETL, CI/CD — no code changes needed
1  Checkpoint Sidecar    MutatingWebhook injects sidecar — PyTorch hooks, MinIO, blast radius ≤40%
2  Observability         Prometheus + Thanos, cAdvisor, NVIDIA DCGM, kube-state-metrics
3  AI Prediction         Prophet (24h forecast), Isolation Forest (anomaly), XGBoost (runtime)
4  NOVA Controller       Kueue + Volcano as foundation — NOVA adds intelligence on top
5  Agentic Decision      Risk evaluator 0-100 → AUTO / NOTIFY / ASK — NOVA's core
6  Internal Spot Market  Team credits 1000/week, bid per core-hour, OPA policies
7  K8s Executor          kubectl evict, patch ClusterQueue, PodDisruptionBudget, audit log
8  Multi-Cloud Burst     EKS/AKS/GKE/bare-metal — burst to public cloud when internal exhausted
9  Command Center        Live dashboard + NOVA Chat (Claude API, on-demand only)
```

---

## Decision modes

| Mode | Risk Score | Behavior |
|------|-----------|----------|
| 🟢 AUTONOMOUS | 0 – 30 | Acts immediately, logs a template explanation |
| 🟡 NOTIFY & ACT | 31 – 60 | Acts + sends Slack notification to #nova-ops |
| 🔴 ASK PERMISSION | 61+ | **Stops.** Shows human approval UI with 5-min countdown |

**Risk factors:**
```
+30  business hours (9am–6pm weekdays)
+25  job runtime > 4 hours
+20  job not resumable (no checkpoint)
+40  affects production namespace
+20  cluster utilization > 70%
+15  Monday 8–10am traffic spike
-10  valid checkpoint exists
-15  low bid multiplier (team accepts preemption)
```

---

## Disclaimer

> This demo uses Node.js to simulate Go controller behavior.
> In production: Go controller-runtime handles the hot path (<30s SLA),
> real Kubernetes APIs, trained Prophet + XGBoost models.
