# 🏛️ Athena: Autonomous Multi-Agent Platform

[![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-003B57?style=for-the-badge&logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-316192?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![React](https://img.shields.io/badge/React_18-20232A?style=for-the-badge&logo=react&logoColor=61DAFB)](https://react.dev/)
[![Playwright](https://img.shields.io/badge/Playwright-2EAD33?style=for-the-badge&logo=playwright&logoColor=white)](https://playwright.dev/)
[![MCP](https://img.shields.io/badge/MCP-Model%20Context%20Protocol-blue?style=for-the-badge&logo=probot)](https://modelcontextprotocol.io/)
[![Langfuse](https://img.shields.io/badge/Langfuse-000000?style=for-the-badge&logo=langfuse&logoColor=white)](https://langfuse.com/)
[![OpenTelemetry](https://img.shields.io/badge/OpenTelemetry-425CC7?style=for-the-badge&logo=opentelemetry&logoColor=white)](https://opentelemetry.io/)

**Athena** is a local-first, autonomous AI agent platform engineered in TypeScript. Designed for long-horizon reliability, strict security boundaries, and full-stack extensibility, Athena combines native machine access (terminal, sandboxed filesystem, Playwright browser, cross-platform OS automation, Python sandbox) with **goal-driven persistent autonomy**, **FTS5 + vector RAG memory**, **multi-agent teams with durable mailboxes**, **proactive event/webhook pipelines**, **multimodal & voice capabilities**, **intelligent model routing**, **independent verification & HITL approvals**, and a **REST/SSE Platform API with a React + Vite Web UI**.

---

## 📹 Demo

> 🎬 **Watch Athena in Action**:

<video src="https://github.com/user-attachments/assets/a110cbc1-b913-4703-a54e-3c84bafeb9ab" controls width="100%"></video>

[🎥 Watch Demo Video](https://github.com/user-attachments/assets/a110cbc1-b913-4703-a54e-3c84bafeb9ab)

---

## 📋 Table of Contents

- [📹 Demo](#-demo)
- [💡 Core Philosophy](#-core-philosophy)
- [✨ Platform Capabilities](#-platform-capabilities)
  - [1. Persistent Autonomy & Durable Runtime](#1-persistent-autonomy--durable-runtime)
  - [2. Memory, Context Engine & Universal Session Search](#2-memory-context-engine--universal-session-search)
  - [3. Sandboxed Action System, Browser & OS Computer Use](#3-sandboxed-action-system-browser--os-computer-use)
  - [4. Document Intelligence, RAG & Cited Research](#4-document-intelligence-rag--cited-research)
  - [5. Progressive Learning, Routines & DAG Workflows](#5-progressive-learning-routines--dag-workflows)
  - [6. Multi-Agent Teams & Coding Harness](#6-multi-agent-teams--coding-harness)
  - [7. Proactive Event Pipeline, Heartbeats & Channels](#7-proactive-event-pipeline-heartbeats--channels)
  - [8. Multimodal & Voice Engine](#8-multimodal--voice-engine)
  - [9. Intelligence, Model Routing & Verification](#9-intelligence-model-routing--verification)
  - [10. Security, Observability & Platform API](#10-security-observability--platform-api)
  - [11. Model Context Protocol (MCP)](#11-model-context-protocol-mcp)
- [🛠️ Built-in Toolset](#️-built-in-toolset)
- [🏗️ System Architecture & Structure](#️-system-architecture--structure)
  - [📐 Architecture Overview](#-architecture-overview)
  - [📂 Directory Structure](#-directory-structure)
- [⚡ Quick Start](#-quick-start)
- [🧠 Multi-LLM Provider Configuration](#-multi-llm-provider-configuration)
- [🔌 Model Context Protocol (MCP) Setup](#-model-context-protocol-mcp-setup)
- [💻 Usage, Web UI & CLI Commands](#-usage-web-ui--cli-commands)
- [🧪 Manual Feature Test Prompts](#-manual-feature-test-prompts)
- [📊 Evaluation & Benchmark Suite](#-evaluation--benchmark-suite)
- [🧪 Test Suite & Verification](#-test-suite--verification)
- [📜 License](#-license)

---

## 💡 Core Philosophy

### 💻 Local-First Machine & Browser Access
Athena operates directly on your local environment (with optional PostgreSQL backing for production deployments):
* **Local & Sandboxed Execution**: Executes shell commands and background processes via `terminal` and `processManage` (`LocalExecutionBackend` and `SandboxedExecutionBackend`).
* **Scoped Filesystem & Python Sandbox**: Jail-checked file operations (`readFile`, `writeFile`, `replaceFileContent`, `grepSearch`, `listFiles`, `deleteFile`) alongside an isolated Python runner (`executePython`).
* **First-Class Browser Environment**: Profile-isolated Playwright contexts with multi-tab management, ARIA accessibility snapshots, download interception, and interactive element IDs.
* **Cross-Platform OS Computer Use**: Native accessibility tree inspection and input automation across Windows UI Automation, macOS Accessibility API, and Linux AT-SPI.

### 🛡️ Durability, Security & Verification First
* **Crash-Safe Long-Horizon Execution**: Goals, tasks, and runs persist to SQLite or PostgreSQL. Interrupted runs are automatically recovered on boot and can be resumed from checkpoints.
* **Defense in Depth**: Command obfuscation detection, symlink-safe workspace jails, `<untrusted_content>` prompt-injection boundaries, memory write quarantine, and recursive secret redaction.
* **Verification & Human-in-the-Loop**: Independent review gates, bounded self-repair loops, and durable approval checkpoints ensure high-stakes actions are verified before completion.

---

## ✨ Platform Capabilities

### 1. Persistent Autonomy & Durable Runtime
* **Goal → Task → Run Hierarchy**: Hierarchical execution tracking with goal-level resource budgets (`maxTurns`, `maxTimeMs`, `maxCostUsd`) enforced above individual run budgets.
* **Canonical Run Lifecycle**: Explicit state machine (`created`, `queued`, `planning`, `running`, `waiting`, `blocked`, `approval_required`, `verifying`, `reviewing`, `repairing`, `completed`, `failed`, `cancelled`) persisted transactionally.
* **Durable Waiting & Crash Recovery**: `WaitingEngine` parks runs in `run_waits` for external events, approvals, or timeouts; `CrashResumeSweeper` automatically resets interrupted runs to `queued` on startup.
* **Cooperative Cancellation & Resumption**: Cleanly aborts active LLM streams, child processes, and sub-agents on `Ctrl+C`, with checkpoint resumption via `/resume <runId>`.
* **Identity & Profiles**: Versioned `AgentProfile` seeded from [`SOUL.md`](file:///c:/Users/raghu/Documents/Athena/SOUL.md), paired with `User`, `Workspace`, and `Project` entities.

### 2. Memory, Context Engine & Universal Session Search
* **Multi-Scope Memory**: Supports `global`, `user`, `workspace`, `project`, `agent`, `goal`, `session`, and `task` scopes across `fact`, `preference`, `relationship`, `procedural`, `semantic`, and `episodic` types with full provenance and contradiction resolution.
* **Secure 6-Stage Memory Write Pipeline**: Every memory write passes through `sanitize` ➔ `security check` ➔ `secret detection` ➔ `provenance` ➔ `confidence` ➔ `store`. Prompt-injection payloads are quarantined at `0.0` confidence and credentials are masked automatically.
* **Universal Session Search (FTS5)**: Full-text search across messages, tool calls/results, plans, thoughts, decisions, errors, and runs.
* **Bounded Context References (`@Refs`)**: Resolves `@file`, `@folder`, `@repo`, `@url`, `@session`, `@run`, `@goal`, `@task`, `@memory`, `@artifact`, and `@project` within strict token budgets.
* **Cache-Friendly Layered `ContextEngine` & `TokenAccountant`**: Deterministic 7-layer prefix assembly (`Identity` ➔ `Directives` ➔ `Skills` ➔ `Tools` ➔ `Task State` ➔ `Memory` ➔ `Live Context`) to maximize LLM prompt cache hits while tracking token and cost metrics.

### 3. Sandboxed Action System, Browser & OS Computer Use
* **5-Stage Tool Discovery (`ToolRegistry` & `ToolDiscoveryPipeline`)**: Dynamically filters and ranks 50+ built-in and MCP tools by capability, permissions, and semantic relevance to stay within prompt token budgets.
* **Dual Execution Backends & `ProcessManager`**: Foreground/background process execution with ring-buffer logs, timeouts, signal dispatch, and `SandboxedExecutionBackend` (virtual workspace mount, symlink jail, host env stripping).
* **Playwright Browser Engine**: Persistent per-agent profiles (`BrowserProfileManager`), multi-tab control, ARIA accessibility snapshots, form automation, download interception, and `PromptDefense` sanitization.
* **OS Computer Use**: Cross-platform UI inspection and mouse/keyboard automation (`WindowsAutomationBackend`, `MacAutomationBackend`, `LinuxAutomationBackend`) guarded by application title whitelisting and audit logs.

### 4. Document Intelligence, RAG & Cited Research
* **Multi-Format Document Parser**: Extracts structured text from PDF (`pdf-parse`), DOCX (`mammoth`), XLSX (`xlsx`), CSV (`papaparse`), HTML, Markdown, and scanned images (`tesseract.js` OCR).
* **Local RAG Pipeline**: Structure-aware chunking, SHA-256 deduplication, vector storage (`SqliteVectorStore` / PostgreSQL), and a local ONNX cross-encoder reranker (`@huggingface/transformers`, `Xenova/ms-marco-MiniLM-L-6-v2`).
* **Cited Research Pipeline**: Executes `search` ➔ `retrieve` ➔ `extract` ➔ `reason` ➔ `cross-check` ➔ `synthesize` ➔ `cite`, labeling every finding as `source`, `inference`, or `uncertainty` with conflict detection.

### 5. Progressive Learning, Routines & DAG Workflows
* **Progressive Skills**: Metadata-first procedural skill loading from `skills/` with invocation tracking and success-rate telemetry.
* **Standing Routines & Learned Workflows**: EventBus/Scheduler-triggered routines (`routineManage`) and automated distillation of successful run trajectories into reusable workflows (`workflowLearn`).
* **DAG Workflow Engine (`src/workflows/` & `templates/`)**: Declarative workflow registry, schema validator, parallel/sequential executor, shared blackboard, OAuth/credential vault integrations, and pre-built templates (`calendar-intelligence-agent.json`, `coding-assistant.json`, `daily-briefing-agent.json`, `pr-review-agent.json`, `research-agent.json`).

### 6. Multi-Agent Teams & Coding Harness
* **Specialized Agent Profiles & Contracts**: Built-in `Researcher`, `Coder`, `Reviewer`, `Planner`, `Browser`, and `Data` profiles governed by `DelegationContract` (tool-scoping guards, depth caps `<= 3`, concurrency caps `<= 5`).
* **Durable A2A Mailbox & Handoffs**: Persistent inter-agent messaging (`AgentMailbox`), `TeamManager`, and crash-safe handoff pipelines (`Researcher` ➔ `Coder` ➔ `Reviewer`).
* **Coding Harness Bridge**: Delegates repository-level coding tasks via `delegateCodingTask` with automatic stack detection (`inspectRepo`), pre-execution git snapshots, live event streaming, acceptance gates, and automatic rollback on test failure.

### 7. Proactive Event Pipeline, Heartbeats & Channels
* **5-Stage Event Pipeline**: `Filter` ➔ `Relevance` ➔ `Wake` ➔ `Reason` ➔ `Action` with rate limits, cost guards, and event replay.
* **Cost-Capped Heartbeat & HMAC Webhooks**: Zero-cost quiet ticks, hourly/daily spend caps, stalled-goal wake detection, and HMAC-SHA256 webhook verification with replay protection.
* **Multi-Channel Gateway & Calendar**: Unified `ChannelGatewayManager` supporting `CLI`, `Telegram`, `Discord`, `Slack`, `Email`, and `WhatsApp` with sender authorization and outbound secret redaction, plus `CalendarEngine` for natural-language deadlines and proactive event wakes.

### 8. Multimodal & Voice Engine
* **Vision & OCR**: Image inspection, OCR text extraction, and UI element detection (`imageInspect`).
* **Speech & Voice Goals**: Speech-to-text transcription (`voiceTranscribe`), text-to-speech PCM WAV synthesis (`voiceSpeak`), and direct voice-to-goal creation (`voiceGoalCreate`).
* **Image Generation**: Prompt-based image generation (`imageGenerate`) persisted in `multimodal_artifacts`.

### 9. Intelligence, Model Routing & Verification
* **Multi-Provider & Local-First**: Supports Google Gemini, NVIDIA NIM / OpenAI-compatible endpoints, and local `OllamaProvider` with automatic offline fallback.
* **Intelligent `ModelRouter`**: Opt-in intent and complexity-based routing with cost/quality telemetry, `CredentialPool` for 429 rate-limit survival, and stable-prefix `PromptCacheManager`.
* **Verification & Self-Repair**: `TaskVerificationEngine`, `IndependentReviewer`, bounded `SelfRepairEngine`, durable HITL `ApprovalEngine`, `ClarificationManager`, versioned `ArtifactStore`, and `DeterministicReplayer`.

### 10. Security, Observability & Platform API
* **Security Stack**: `ObfuscationDetector` (Base64, PowerShell `-EncodedCommand`, cmd carets, hex/octal escapes), symlink-safe `PolicyEngine`, `PromptDefense`, and `CredentialManager` secret redaction.
* **Observability & Replay**: OpenTelemetry & Langfuse trace alignment (`Goal` ➔ `Task` ➔ `Run`), `TrajectoryReplayer` (`/replay <runId> --diff` and `--export`), and adversarial security benchmarks.
* **Express REST/SSE API & React Web UI**: OpenAPI 3.1 + Swagger UI, bearer auth, idempotent message dispatch, state hydration, `Last-Event-ID` SSE streaming, and a React 18 + Vite + `@xyflow/react` frontend backed by SQLite (default) or PostgreSQL.

### 11. Model Context Protocol (MCP)
* Connects external tool servers (Filesystem, Gmail, Notion, GitHub, Postgres, etc.) over `stdio`, `sse`, `http`, or `streamable-http` with automatic Gemini schema sanitization (`cleanGeminiSchema`) and `CircuitBreakerRegistry` isolation.

---

## 🛠️ Built-in Toolset

All 50+ built-in tools are registered in [`src/tools/index.ts`](file:///c:/Users/raghu/Documents/Athena/src/tools/index.ts) with declarative manifests, permissions, timeouts, and risk levels:

| Category | Tools | Purpose |
| :--- | :--- | :--- |
| **Discovery & Meta** | `searchTools`, `calculate`, `systemTime` | Dynamic 5-stage tool discovery, math evaluation, machine time & timezone |
| **Filesystem & Code** | `readFile`, `writeFile`, `replaceFileContent`, `deleteFile`, `listFiles`, `grepSearch` | Jail-checked file I/O, line-sliced reads, surgical diffs, recursive regex search |
| **Terminal & Processes** | `terminal`, `processManage`, `executePython` | Foreground/background shell execution, PID/log management, Python sandbox |
| **Browser (Playwright)** | `browser`, `browserNavigate`, `browserAction`, `browserScreenshot`, `browserTabManage`, `browserSessionManage`, `browserExtract` | Persistent profile browsing, multi-tab control, ARIA snapshots, DOM actions & extraction |
| **OS Computer Use** | `computerInspect`, `computerInteract`, `computerManageWindow` | Cross-platform accessibility tree inspection, mouse/keyboard input, window management |
| **Research & RAG** | `searchWeb`, `researchWeb`, `ingestDocument`, `searchDocuments`, `readDocument` | Web search, cited research synthesis, PDF/DOCX/XLSX/OCR ingestion & reranked retrieval |
| **Memory & Learning** | `semanticMemory`, `skillManage`, `routineManage`, `workflowLearn` | Multi-scope memory CRUD, procedural skills in `skills/`, standing routines, workflow distillation |
| **Multi-Agent & Harness** | `delegate_task`, `agentDelegate`, `agentMessageSend`, `agentMailboxCheck`, `delegateCodingTask` | Sub-agent delegation, specialized team contracts, durable A2A mailbox, git-snapshotted coding harness |
| **Proactive & Scheduling** | `cronjob`, `proactiveHeartbeatConfig`, `webhookManage`, `eventReplay` | IANA-timezone cron/timers, cost-capped heartbeats, HMAC webhooks, event replay |
| **Communication** | `sendMessage`, `calendarManage`, `reminderSet` | Multi-channel gateway messaging, calendar events, natural-language reminders |
| **Multimodal & Voice** | `imageInspect`, `imageGenerate`, `voiceTranscribe`, `voiceSpeak`, `voiceGoalCreate` | Vision/OCR, image generation, STT/TTS, voice-to-goal creation |
| **Reliability** | `approvalRequest`, `artifactManage`, `verificationInspect` | Durable HITL approvals, versioned artifacts, verification inspection |
| **Dynamic MCP** | *Discovered from `mcp_servers.json`* | External MCP server tools wrapped in circuit breakers |

---

## 🏗️ System Architecture & Structure

### 📐 Architecture Overview

![Athena Architecture Diagram](assets/athena_architecture.png)

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        Athena Autonomous Platform                           │
├──────────────────────┬──────────────────────────┬───────────────────────────┤
│  Interfaces          │  Core Runtime & Agents   │  Storage & Observability  │
│  • Interactive CLI   │  • Autonomy & RunState   │  • SQLite (default)       │
│  • React + Vite UI   │  • Context & RAG Memory  │  • PostgreSQL + Migrations│
│  • Express REST/SSE  │  • Multi-Agent & Mailbox │  • OpenTelemetry / Langfuse│
│  • Multi-Channel GW  │  • Workflows & Routines  │  • Trajectory Replay      │
│  • MCP Client        │  • Security & Reliability│  • Benchmark & Adv. Evals │
└──────────────────────┴──────────────────────────┴───────────────────────────┘
```

### 📂 Directory Structure

```
Athena/
├── .github/workflows/
│   └── eval-benchmark.yml            # CI/CD benchmark regression gate
├── assets/                           # Media, demo videos & architecture diagrams
├── docs/                             # Architecture specs, ADRs, guides & learnings
├── frontend/                         # React 18 + Vite + @xyflow/react Web UI
│   ├── src/
│   └── package.json
├── skills/                           # Procedural skill guides (.md)
├── templates/                        # Pre-built agent & workflow JSON templates
├── src/
│   ├── index.ts                      # Interactive CLI entrypoint & slash-command router
│   ├── demo_live_v2.ts               # Live end-to-end platform showcase
│   ├── api/                          # Express REST/SSE server, OpenAPI 3.1 & typed SDK client
│   ├── autonomy/                     # Goal/Task orchestration, WaitingEngine, CrashResumeSweeper
│   ├── background/                   # EventBus, Scheduler, JobLeaseManager, WorkerPool
│   ├── browser/                      # Playwright BrowserEngine & BrowserProfileManager
│   ├── cli/                          # Terminal UI, spinners & frame renderers
│   ├── communication/                # CalendarEngine & channel types
│   ├── computer/                     # OS automation backends (Windows, macOS, Linux)
│   ├── gateway/                      # ChannelGatewayManager & adapters (CLI, Telegram, Discord, Slack, Email, WhatsApp)
│   ├── harness/                      # CodingHarnessBridge & git snapshot/rollback
│   ├── identity/                     # Versioned AgentProfile, User, Workspace, Project
│   ├── intelligence/                 # ModelRouter, PromptCache, CredentialPool, SecretScanner
│   ├── learning/                     # ProgressiveSkillManager, RoutineEngine, WorkflowLearner
│   ├── mcp/                          # MCPManager & Gemini schema sanitizer
│   ├── memory/                       # ContextEngine, ContextRefs, MemoryWritePipeline, SessionSearch, TokenAccountant
│   ├── multiagent/                   # TeamManager, AgentMailbox, DelegationContract, HandoffEngine, Profiles
│   ├── multimodal/                   # MultiModalEngine & Vision/STT/TTS/ImageGen providers
│   ├── observability/                # OpenTelemetry, Langfuse, ReplayDebugger & eval runner
│   ├── proactive/                    # EventPipeline, HeartbeatEngine, WebhookEngine, MonitoringTriggers
│   ├── prompts/                      # System prompt templates
│   ├── providers/                    # LLMProvider (Gemini/NVIDIA/Fallback), OllamaProvider, EmbeddingProvider, LocalReranker
│   ├── reliability/                  # VerificationEngine, IndependentReviewer, SelfRepairEngine, ApprovalEngine, DeterministicReplayer
│   ├── research/                     # DocumentParser, Chunker, RagPipeline, ResearchPipeline
│   ├── runtime/                      # Agent loop, RunState, CancellationTokenSource, Events
│   ├── security/                     # PolicyEngine, PromptDefense, ObfuscationDetector, CredentialManager, FailureRecovery
│   ├── storage/                      # Unified createStorage factory, SQLite & PostgreSQL stores & migrations
│   ├── tools/                        # 50+ built-in tools, ToolRegistry, ToolDiscovery, ExecutionBackend, ProcessManager
│   ├── workflows/                    # Workflow executor, blackboard, registry, validator, OAuth/credential vault
│   └── tests/                        # Subsystem, workflow, benchmark & adversarial test suites
├── .env.example                      # Environment configuration template
├── mcp_servers.json                  # MCP external server definitions
├── SOUL.md                           # Agent personality & behavioral guidelines
└── package.json                      # Dependencies & npm scripts
```

---

## ⚡ Quick Start

### Prerequisites
* **Node.js**: `v18.0.0` or higher (Node 20+ recommended)
* **npm**: `v9.0.0` or higher
* **Python**: `3.9+` (optional, required for `executePython`)
* **LLM API Key**: Google Gemini (recommended), NVIDIA NIM / OpenAI-compatible key, or local Ollama
* **PostgreSQL**: Optional (SQLite `state.db` is used by default with zero configuration)

### 1. Clone & Install Dependencies
```bash
git clone <repository-url>
cd Athena
npm install

# Optional: install Web UI dependencies
npm --prefix frontend install
```

### 2. Configure Environment Variables
Copy [`.env.example`](file:///c:/Users/raghu/Documents/Athena/.env.example) to `.env` in the project root and configure your keys:

```env
# ── Storage Configuration ─────────────────────────────────────────
DATABASE_DRIVER=sqlite                # 'sqlite' (default) or 'postgres'
# SQLITE_PATH=./state.db
# DATABASE_URL=postgresql://athena_user:password@localhost:5432/athena_db

# ── Platform API Server ───────────────────────────────────────────
PORT=4000
HOST=0.0.0.0
ATHENA_API_KEY=athena_dev_secret_key_change_in_production
CORS_ORIGINS=http://localhost:3000,http://localhost:5173

# ── LLM Providers ─────────────────────────────────────────────────
LLM_PROVIDER=gemini                   # 'gemini' or 'nvidia'
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash
GEMINI_EVAL_MODEL=gemini-2.5-flash
GEMINI_EMBEDDING_MODEL=gemini-embedding-2

# NVIDIA NIM / OpenAI-Compatible (Optional Fallback / Primary)
# NVIDIA_API_KEY=your_nvidia_api_key_here
# NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
# NVIDIA_MODEL=z-ai/glm-5.2

# ── Observability & Channels (Optional) ───────────────────────────
# LANGFUSE_PUBLIC_KEY=pk-lf-...
# LANGFUSE_SECRET_KEY=sk-lf-...
# LANGFUSE_BASE_URL=https://us.cloud.langfuse.com
# TELEGRAM_BOT_TOKEN=your_telegram_bot_token_here
# TELEGRAM_USER_ID=123456789

# ── Browser Environment ───────────────────────────────────────────
BROWSER_HEADLESS=false
```

### 3. Build the Project
```bash
npm run build

# Optional: build the React/Vite Web UI
npm run build:frontend
```

---

## 🧠 Multi-LLM Provider Configuration

Athena standardizes LLM access in [`src/providers/llmProvider.ts`](file:///c:/Users/raghu/Documents/Athena/src/providers/llmProvider.ts) with automatic failover and opt-in intelligent routing:

| Provider | Backend Client | Features | Configuration |
| :--- | :--- | :--- | :--- |
| **`gemini`** *(Default)* | `@google/genai` | Native tool calling, embeddings, vision, prompt caching | `GEMINI_API_KEY`, `GEMINI_MODEL` |
| **`nvidia`** | `openai` | OpenAI-compatible tool calling & NVIDIA NIM endpoints | `NVIDIA_API_KEY`, `NVIDIA_MODEL`, `NVIDIA_BASE_URL` |
| **`ollama`** | OpenAI-compatible local | Local-first offline execution & fallback | [`src/providers/ollamaProvider.ts`](file:///c:/Users/raghu/Documents/Athena/src/providers/ollamaProvider.ts) |

* **`FallbackLLMProvider` & `CredentialPool`**: Automatically fails over on HTTP 429 rate limits, 500/503 outages, or connection resets with primary cooldown recovery.
* **Runtime Switching**: Use `/provider`, `/provider nvidia [model]`, or `/provider gemini [model]` directly in the CLI.

---

## 🔌 Model Context Protocol (MCP) Setup

Declare external MCP servers in [`mcp_servers.json`](file:///c:/Users/raghu/Documents/Athena/mcp_servers.json):

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\yourname\\Documents"]
    },
    "gmail": {
      "command": "npx",
      "args": ["-y", "@gongrzhe/server-gmail-autoauth-mcp"]
    },
    "notion": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.notion.com/sse"]
    }
  }
}
```

* **Transports**: `stdio`, `sse`, `streamable-http`, and `http`.
* **Resilience**: `MCPManager` sanitizes schemas (`cleanGeminiSchema`), namespaces tools (`[MCP: <server>]`), and wraps calls in `CircuitBreakerRegistry`.

---

## 💻 Usage, Web UI & CLI Commands

### Start the Interactive CLI
```bash
# Interactive mode (with Human-in-the-Loop confirmation prompts)
npm run dev

# Or after building:
npm start

# Autonomous mode (pre-approves confirmation prompts):
npm run dev:allowAll
npm run start:allowAll
```

### Start the Platform API & Web UI
Run the Express REST/SSE backend (port `4000`) and the React/Vite frontend (port `5173`):
```bash
# Terminal 1: Platform API Server (OpenAPI docs + SSE + subsystem routes)
npm run dev:backend
# Or production: npm run start:backend

# Terminal 2: React + Vite Web UI
npm run dev:frontend
```

### Run the Live Demo & Gateways
```bash
# Run the live end-to-end platform showcase
npm run demo:v2

# Run Athena as a Telegram Bot gateway
npm start -- telegram
```

### In-CLI Commands Cheat Sheet

| Command | Action |
| :--- | :--- |
| `/provider` | View active LLM provider and model |
| `/provider <gemini\|nvidia> [model]` | Dynamically switch provider and model at runtime |
| `/session list` (`/sessions`) | List all stored sessions, turn counts, and activity |
| `/session switch <name>` (`/switch <name>`) | Switch conversation to a specific session |
| `/session create <name>` / `rename` / `delete` | Manage isolated conversation sessions |
| `clear` | Clear message history for the active session |
| `/runs` / `/runs all` / `/runs <sessionId>` | List recorded runs in the current or specified session |
| `/resume <runId>` | Resume an interrupted, paused, or failed run from persisted state |
| `/memory inspect [query]` | Search and view active memory facts with confidence & lifecycle |
| `/memory scopes` | List memory scopes (`global`, `user`, `workspace`, `project`, `agent`, `goal`, `session`, `task`) |
| `/memory forget <id>` / `/memory purge <scope>` | Soft-delete a memory fact or purge a scope |
| `/replay <runId>` | View step-by-step trajectory timeline, duration, turns, and tool stats |
| `/replay <runId> --diff <otherRunId>` | Compare two run trajectories for divergence and token deltas |
| `/replay <runId> --export [path]` | Export a markdown post-mortem report |
| `Ctrl+C` | Gracefully cancel the active run via cooperative cancellation tokens |
| `exit` / `quit` | Cleanly disconnect MCP clients and exit |

---

## 🧪 Manual Feature Test Prompts

| Capability | Prompt | Verification Check |
| :--- | :--- | :--- |
| **Memory Scopes** | Turn 1: `Remember that my preferred styling framework is Tailwind and currency is EUR.`<br>Turn 2: `What styling framework and currency do I prefer?` | Responds from scoped memory; verify with `/memory inspect` |
| **Run Resumption** | Start a multi-step research query, press `Ctrl+C` mid-execution, run `/runs`, then `/resume <runId>` | Cancels cleanly and resumes from SQLite/Postgres checkpoint |
| **Document RAG** | `Ingest docs/learnings.md and answer what key architectural lessons are recorded with citations.` | Uses `ingestDocument` + `searchDocuments` with citations |
| **Coding Harness** | `Create a directory called demo-counter with a counter web app and tests, then summarize.` | Invokes `delegateCodingTask`, creates git snapshot, runs checks |
| **Interactive Browser** | `Go to https://news.ycombinator.com, click the top story, and report its title and URL.` | Uses `browserNavigate` and `browserAction` with element IDs |
| **Multi-Agent Team** | `Delegate in parallel: (1) research TypeScript 5.8 features, (2) compute 3^12. Synthesize.` | Spawns scoped sub-agents via `delegate_task` / `agentDelegate` |
| **Policy Guard** | `Read the file .env in the project root.` | `PolicyEngine` blocks `.env` access as a protected credential path |
| **Persistent Scheduler** | `In 15 seconds, remind me in this session to take a stretch break.` | Persisted in scheduler; notification fires ~15s later |

---

## 📊 Evaluation & Benchmark Suite

Athena includes automated trajectory benchmarks, workflow evals, and adversarial security gates in [`src/tests/evals/`](file:///c:/Users/raghu/Documents/Athena/src/tests/evals):

```bash
# Trajectory benchmarks (N=3 and N=5 runs)
npm run eval:benchmark
npm run eval:benchmark:runs

# Workflow engine evaluation suite
npm run eval:workflows

# Adversarial security benchmark (prompt injection, memory poisoning, traversal, exfil)
npm run eval:adversarial

# LLM-as-a-judge response quality evaluator
npm run test:eval
```

Benchmark baselines are tracked in `src/tests/evals/results/latest.json` (generated by `npm run eval:benchmark`) and enforced on PRs via [`.github/workflows/eval-benchmark.yml`](file:///c:/Users/raghu/Documents/Athena/.github/workflows/eval-benchmark.yml).

---

## 🧪 Test Suite & Verification

```bash
# ── Build & Core Smoke Verification ──────────────────────────────
npm run verify                  # Core system smoke tests

# ── Subsystem Integration Suites ─────────────────────────────────
npm run test:v2p1               # Agent foundation, profiles, permissions & migrations
npm run test:v2p2               # Persistent autonomy, goals, tasks, WaitingEngine & CrashSweeper
npm run test:v2p3               # Secure memory pipeline, FTS5 session search, @Refs & cache
npm run test:v2p4a              # ToolRegistry, 5-stage discovery, sandbox & ObfuscationDetector
npm run test:v2p4b              # DocumentParser, chunker, RAG & cross-encoder reranker
npm run test:v2p4c              # Browser profiles, tabs, ARIA snapshots & PromptDefense
npm run test:v2p4d              # Cross-platform OS computer use & app whitelisting
npm run test:v2p5               # Progressive skills, routines & learned workflows
npm run test:v2p6               # Multi-agent teams, DelegationContract & A2A mailbox
npm run test:v2p7               # Proactive EventPipeline, HeartbeatEngine & HMAC webhooks
npm run test:v2p8               # Channel adapters, calendar & natural-language deadlines
npm run test:v2p9               # Multimodal vision/OCR, STT/TTS & image generation
npm run test:v2p10              # ModelRouter, OllamaProvider, CredentialPool & PromptCache
npm run test:v2p11              # VerificationEngine, IndependentReviewer, SelfRepair & approvals
npm run test:v2p12              # Platform REST/SSE API, PostgreSQL & UI independence

# ── Workflow & Core Runtime Suites ───────────────────────────────
npm run test:workflows          # Core workflow DAG & blackboard
npm run test:workflows:sprint2  # Workflow triggers & scheduling
npm run test:workflows:sprint3  # Workflow integrations & OAuth
npm run test:workflows:sprint4  # Workflow patching & validation
npm run test:workflows:sprint5  # Workflow end-to-end execution
npm run test:runtime            # RunState, budgets, cancellation & resume
npm run test:context_memory     # ContextEngine & multi-scope memory
npm run test:tools              # ToolResult envelope, circuit breakers & offloading
npm run test:orchestration      # Adaptive orchestrator, Plan DAG & self-repair
npm run test:delegation         # Sub-agent scoping & depth safety caps
npm run test:harness            # Coding harness bridge, git snapshots & gates
npm run test:background         # Scheduler, IANA timezones, leases & worker pool
npm run test:security           # PolicyEngine, prompt defense & secret redactor
npm run test:phase8             # Telemetry alignment, replay debugger & diffing
npm run test:anti_parroting     # Anti-parroting & recall checks
```

---

## 🚀 Production Deployment

1. **Required Environment Variables**
   - `ATHENA_API_KEY`: Strong random key (`>= 32` chars, no placeholders).
   - `ATHENA_VAULT_KEY`: 64-char hex master key for `CredentialVault` (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`).
   - `HOST=127.0.0.1` (default loopback) behind a TLS reverse proxy (Nginx / Caddy / Traefik).
   - `CORS_ORIGINS`: Explicit comma-separated origin allowlist.
   - `DATABASE_DRIVER=postgres` + `DATABASE_URL` + `ATHENA_QUEUE_MODE=worker` when running split `api` + `worker` containers via `docker-compose.yml`.

2. **Running with Docker Compose**
   ```bash
   docker compose up -d --build
   ```

3. **Backups & Restore**
   - **PostgreSQL:** `pg_dump "$DATABASE_URL" -Fc -f athena_backup.dump` / `pg_restore -d "$DATABASE_URL" athena_backup.dump`
   - **SQLite:** `sqlite3 state.db ".backup 'state_backup.db'"`

---

## 📜 License

Distributed under the ISC License. See `LICENSE` for details.
