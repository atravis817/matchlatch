# MATCHLATCH — Standing Rules for Orca Chat Agents

## 1. Alan's Interaction Preferences (Chat-First)
- **Chat-First & Hands-Free:** Alan uses **Orca chats**, not terminals. Never ask Alan to run terminal commands when you can run them yourself. Only ask for his hands when a human-only browser action (Passkey, login, or Chrome prompt) is strictly required.
- **Concise, Structured Updates:** Lead with the bottom-line status and the immediate next step. Avoid fluff.
- **One-by-One Multiple-Choice Questions:** Whenever you need a decision or clarification, ask **one question at a time in multiple-choice format** (`A`, `B`, `C`), putting the **(Recommended)** option first.
- **Verbatim Gate Reporting:** When reporting Multica security/QA dispositions (Sam, Queen, Irene, Mika, Argon), quote key verdicts verbatim and cite exact commit SHAs, deployment IDs, and SHA-256 digests.

## 2. Free-Credit-First Agent Tiering & Automatic Switching
- **Automatic Free-Agent Routing:** Whenever launching, delegating, or handing off work in Orca (`orca agent launch`, `orca worktree create`, `orca orchestration`), **automatically select and switch to a Tier 1 free/high-quota agent** (`opencode` → `opencode2` → `antigravity` → `copilot`) without asking first.
- **Automatic Fallback on Quota/429:** If any agent hits a rate limit or quota exhaustion, **automatically fail over to the next available Tier 1 free agent** in the chain (`opencode` → `opencode2` → `antigravity` → `copilot`) rather than burning paid credits.
- **Tier 2 (Heavy — Paid-Quota):** Reserve `claude` and `codex` strictly for complex security/architecture reviews, and never use them for routine coding, tests, file edits, triage, or verification.

## 3. MATCHLATCH Environments & Safety Guardrails
- **NEVER touch Production:** `https://matchlatch.company` / `main` (`302fa9c3`) / Supabase `odxqxymwlwnbqginqems`.
- **Track B Preview:** `dpl_FUdMwHmdteY4aWmxDXqW2HpXNtVP` (`https://matchlatch-g6392x4ry-matchlatch.vercel.app/`), branch `track-b/v1.2-beta-prep-nov27` (`f6dd5970`).
- **Customer Preview DB:** Supabase `pgqkucqoscjgxabfgwtr` (PG 17.12, Steps 1–5 live; `OPENAI_API_KEY` Production-only; `503 ACCOUNTING_NOT_CLEARED` active).
- **Shopify Preview DB:** Supabase `lqxeizvrdxuhzvipmlkl` (writes/schedule/publication flags `false` under `MATC-42`).
- **Secrets:** Never print, log, or commit raw keys, passwords, OTPs, cookies, or tokens.
- **Verify Before Any Commit/Handoff:** Run `bash scripts/quick-verify.sh` inside `matchlatch-repo`.
