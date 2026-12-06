# V1.2 Final Cleanup — Documentation Reconciliation

Mission: **ML-V12-FINAL-CLEANUP**, deliverable 5 of 6
Branch: `cleanup/v12-final`
Authoring HEAD: `d0d259eedf416c0486e366f7570a2bb6bebc9299`
Base: `3d53abaff0dc02ea9e6239158ef2e80b3c8be89d` (= `origin/main`)
Worktree: `/Users/at914/orca/workspaces/matchlatch-repo/ondine`
Recorded: 2026-12-06T14:05Z

Evidence classes follow `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`. This audit reads documentation
and verifies claims against the tree. It does not re-read issue #7 or any remote PR (`gh`
unavailable; BLOCKED).

---

## 1. Scope and method

Checked for consistency and currency:

- `AGENTS.md`, `README.md`, `HANDOFF.md`;
- `ROADMAP.md`, `IMPROVEMENT_PLAN.md`;
- `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md` and PR8's
  `docs/ENGINEERING_HANDOFF_RUNBOOK.md`;
- the dated handoff archive and superseded-document markers;
- relative Markdown link integrity for the five authority documents;
- the doc inventory (60 tracked `*.md` files) and the absence of an index.

Methods: file reads, heading inventory, relative-link resolution, `git diff` between the mission
base and local `main`, and claim-by-claim comparison with code/config.

---

## 2. Authority-document inventory

| Document | Role | Present | Status |
|---|---|---|---|
| `AGENTS.md` | Permanent engineering operating rules (20-section governance model) | yes | **Diverged from local `main`** — see D2 |
| `HANDOFF.md` | Current session handoff, sections 0–20 | yes | Current for this branch; stale on local `main` — D1 |
| `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md` | Full canonical protocol (21 top-level sections incl. 0) | yes | Authoritative, self-describing |
| `docs/ENGINEERING_HANDOFF_RUNBOOK.md` | PR8's scoped Search/Growth checklist | yes | Complementary, explicitly subordinate ("original protocol is authoritative") |
| `ROADMAP.md` | Product/stage work map | yes | Historical sections labelled |
| `IMPROVEMENT_PLAN.md` | Dated improvement register | yes | Original plan collapsed under "historical, superseded" |
| `README.md` | Operator/developer setup and feature reference | yes | Reconciled to code by this branch |
| `V12_CLEANUP_MANIFEST.md` | Phases A–C findings | yes | Current |
| `V12_FINAL_VERIFICATION_REPORT.md` | Phases D–G verification and readiness | yes | Current |
| Six deliverable reports (this set) | Baseline, security, workspace, operations, docs, readiness | added | This delivery |

---

## 3. Claim-by-claim consistency check

| Claim | Source | Evidence | Verdict |
|---|---|---|---|
| Validation commands are `node --test scripts/test-*.mjs`, `node scripts/audit.mjs`, `node scripts/check-commerce-policy.mjs`, JS syntax checks | `AGENTS.md` §Validation | Commands exist and pass; `quick-verify.sh` adds 12-route imports | CONSISTENT |
| SQL integration requires `MATCHLATCH_PGLITE_MODULE`; without it record the skipped suite | `AGENTS.md` | 2 suites skip; handoff/report disclose 2 skips | CONSISTENT |
| P0 is WO-ML-018A midnight `America/New_York` Shopify sync; 899 is Awin, not a Shopify baseline | `AGENTS.md` | `supabase/PROPOSED_shopify_preview_scheduler.sql` implements a midnight-ET gate; `IMPROVEMENT_PLAN.md` says nightly execution unproven; no Shopify baseline claim found | CONSISTENT (intent, not runtime) |
| Awin expansion/imports are paused | `AGENTS.md`, `ROADMAP.md`, `IMPROVEMENT_PLAN.md` | `.env.example` marks Awin frozen; workflow is manual and branch-pinned | CONSISTENT |
| Production/merge/indexing require explicit Founder approval | `AGENTS.md`, `HANDOFF.md` | No merge/deploy/index action in this branch | CONSISTENT |
| Nine slots, MOOD→CLOSET→STUDIO→STORE→ME, Studio centered | `AGENTS.md`, `README.md` | `scripts/audit.mjs` explicitly checks the nine-piece tree and five-tab order | CONSISTENT |
| OpenAI key is `MATCHLATCH_PREVIEW_OPENAI_API_KEY`; `OPENAI_API_KEY` only via fallback flag | `README.md` (after fix) | `api/analyze.mjs` reads it; fallback gated by `MATCHLATCH_ALLOW_OPENAI_KEY_FALLBACK` | CONSISTENT |
| `OPENAI_MODEL` must stay `gpt-5.4-mini` | `README.md` (after fix) | `api/analyze.mjs` rejects other values with `AI_MODEL_NOT_APPROVED` | CONSISTENT |
| Canonical Supabase vars are `MATCHLATCH_SUPABASE_URL` / `MATCHLATCH_SUPABASE_PUBLISHABLE_KEY`, aliases accepted | `README.md` (after fix) | `api/auth-config.mjs:39-40` | CONSISTENT |
| `noindex, nofollow` and `robots.txt: Disallow: /` protect the evaluation build | `V12_*`, `HANDOFF.md` | `vercel.json`, `robots.txt` | CONSISTENT |
| Branch was pushed to `origin/cleanup/v12-final` | `HANDOFF.md` §0/§9 | Recorded as Phase G action; not re-verified against the remote in this run | UNVERIFIED (historical action) |
| No local `main`; `origin/main` = `3d53aba` | `HANDOFF.md` §1 | **A local `main` now exists at `d6d0f5e`** in the primary worktree | **STALE** — D1 |
| `AGENTS.md` adoption is "proposed through a draft governance PR; do not claim it is present on main" | `AGENTS.md` line 3 | `AGENTS.md` **is** tracked on the base and on local `main`; local `main` replaced it with a different document | **CONTRADICTION / DIVERGENCE** — D2 |
| Search/Growth PR #8, Shopify/Automations PR #9, Governance PR #10 ownership | `AGENTS.md` | Cannot verify: no GitHub access | BLOCKED |
| "Current Production State: NOT VERIFIED" | `HANDOFF.md` §2 | Consistent with no deployment inspection | CONSISTENT |

---

## 4. Findings

### D1 — HANDOFF records "no local `main`"; a local `main` now exists (P3, OPEN)

`HANDOFF.md` §1 states: "No local `main`; `origin/main` = `3d53aba`." `git worktree list` and
`git rev-parse main` now show a local `main` at
`d6d0f5ec95a53c93cc216638f25982f5fa20f7c4` in `/Users/at914/Downloads/MATCHLATCH/matchlatch-repo`,
353 tracked files, **9 commits ahead** of the mission base. The statement was accurate when
written but is now stale. The handoff's §19 assumption ("that `origin/main` remains `3d53aba`")
is also only true of the local remote-tracking ref; the remote was not re-fetched.

**Action taken:** recorded here and in the baseline report. **Not** edited in `HANDOFF.md`, because
rewriting the handoff is a separate session-close activity and the branch is scoped to this
delivery.

### D2 — `AGENTS.md` differs materially between this branch and local `main` (P2, OPEN)

Two different documents share the path `AGENTS.md`:

- **This branch / mission base:** the 20-section permanent engineering rules (roboto-governance
  model), explicitly describing adoption as "proposed through a draft governance PR".
- **Local `main` (`d6d0f5e`):** a different, shorter "Standing Rules for Orca Chat Agents" document
  (chat-first interaction preferences, free-agent tiering, environment guardrails), produced by a
  `20 insertions / 58 deletions` replacement (`git diff 3d53aba..main -- AGENTS.md`).

Consequences:

1. The branch's `AGENTS.md` claim that the rules are not yet on `main` is **false for local
   `main`**, which carries a different `AGENTS.md`. The claim may still hold for the remote if
   local `main` is unpushed; that was not verified.
2. A future merge of `cleanup/v12-final` into local `main` would conflict on `AGENTS.md`.
3. Agents reading the two worktrees receive different operating rules. The governance document is
   the authority described in `AGENTS.md` itself and in `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`;
   the local-main document is concurrent work not adopted by this mission.

**Action taken:** documented only. This branch does not edit or "restore" either version; that
requires a governance/ownership decision.

### D3 — No documentation index exists (P3, OPEN)

There are **60 tracked `*.md` files** at HEAD (29 root, 30 under `docs/`, 1 under `scripts/`;
66 after this delivery), but no `docs/README.md`,
`INDEX.md` or root doc map. `README.md` links the ROADMAP and REVEAL blueprint; it does not index
work orders, readiness reports, handoffs or runbooks. New agents must discover documents by
listing the tree. Proposed index is in §6.

### D4 — HANDOFF predates the six deliverable reports (P3, OPEN)

`HANDOFF.md` §0 and §18 enumerate the cleanup artifacts but not
`V12_FINAL_CLEANUP_BASELINE.md`, `V12_SECURITY_AND_SANITIZATION_AUDIT.md`,
`V12_WORKSPACE_AND_ENVIRONMENT_AUDIT.md`, `V12_EVENT_AND_OPERATIONAL_AUDIT.md`,
`V12_DOCUMENTATION_RECONCILIATION.md` or `V12_PREVIEW_BETA_READINESS.md`. Its §4 also says the
mission is complete at Phases A–G, which remains true, but the key-files map is now incomplete.
This will be stale immediately after this commit and should be refreshed at the next session
close, not silently back-dated here.

### D5 — README's "Live" URL is a historical reference, not a health claim (P3, informational)

`README.md:11` lists `https://matchlatch.vercel.app`. `HANDOFF.md` §2 correctly states that this is
documentation and not a current health check. No change made; the wording is acceptable but an
explicit "historical URL" qualifier would prevent misreading.

### D6 — Cross-workstream ownership claims are unverifiable (BLOCKED)

`AGENTS.md` names PR #8 (Search/Growth), PR #9 (Shopify/Automations) and PR #10 (Governance), and
requires reading issue #7 before overlapping edits. `gh` is not installed and no GitHub credential
was used; issue #7, the PR list and release holds were **not** re-read. Any statement about current
PR ownership or mergeability is BLOCKED, not confirmed.

### D7 — Two handoff runbooks coexist; relationship is correctly stated (no defect)

`docs/runbooks/AGENT-HANDOFF-PROTOCOL.md` is the canonical 0–20 protocol.
`docs/ENGINEERING_HANDOFF_RUNBOOK.md` is PR8's scoped checklist and says the original is
authoritative. `AGENTS.md` says the scoped document "complements the canonical full protocol and
does not replace it." The three statements agree. Keep both; do not merge or delete.

---

## 5. Superseded and archived document register

| Document / section | Marker present | Assessment |
|---|---|---|
| `IMPROVEMENT_PLAN.md` original 14 Oct plan | `<details><summary>… historical, superseded setup observations; not executable instructions</summary>` | Correctly marked |
| `IMPROVEMENT_PLAN.md` priority table | "Historical 899… not Shopify. … do not repeat setup" | Correctly scoped |
| `ROADMAP.md` 14 Oct priority table | "The October 14 priority table below is historical" | Correctly marked |
| `ROADMAP.md` V0 CI statement | "older V0 unconfirmed-CI statement is historical, not current branch CI status" | Correctly marked |
| `docs/MATCHLATCH-V12-INTEGRATION-READINESS.md` | Historical availability/shipping/code references labelled historical | Correctly scoped |
| `docs/handoffs/2026-10-14-*`, `2026-10-17-*`, `2026-10-18-*` | Dated archive names | Archive convention |
| `docs/handoffs/2026-12-06-pre-V12-CLEANUP-HANDOFF.md` | Dated archive; SHA-256 `a2820ac0…373677` verified | Byte-identical preserved prior handoff |
| `docs/ENGINEERING_HANDOFF_RUNBOOK.md` | Self-declares scoped/subordinate | Correct |

No superseded document was deleted. No "superseded" banner was added to an unmarked document in
this run; D1–D4 are recorded instead of rewritten.

---

## 6. Proposed documentation index

If adopted, a root `docs/INDEX.md` (or a section in `README.md`) should list:

1. **Authority:** `AGENTS.md`, `docs/runbooks/AGENT-HANDOFF-PROTOCOL.md`, `HANDOFF.md`.
2. **Current mission:** `V12_CLEANUP_MANIFEST.md`, `V12_FINAL_VERIFICATION_REPORT.md`, the six
   deliverable reports (this set).
3. **Product/architecture:** `ROADMAP.md`, `IMPROVEMENT_PLAN.md`, `REVEAL-EXPERIENCE.md`,
   `MATCHLATCH-UNIFIED-SEARCH-ARCHITECTURE.md`, `MATCHLATCH-CATALOG-SAFETY-UX.md`.
4. **Work orders:** `docs/WO-ML-*.md`.
5. **Readiness/acceptance:** `docs/LIMITED-BETA-READINESS.md`,
   `docs/MATCHLATCH-V12-INTEGRATION-READINESS.md`,
   `MATCHLATCH-V1.2-PRIVATE-BETA-ACCEPTANCE.md`.
6. **Handoffs:** `docs/handoffs/*` (newest first, archives immutable).
7. **Runbooks/setup:** `docs/runbooks/*`, `docs/ENGINEERING_HANDOFF_RUNBOOK.md`,
   `docs/SHOPIFY-PREVIEW-AUTH-SETUP.md`.

This is a proposal only; creating a new index file is outside the six-report deliverable and was
not done.

---

## 7. Link integrity

Relative Markdown links resolved against the working tree:

| Document | Relative links | Missing targets |
|---|---:|---:|
| `README.md` | 15 | 0 |
| `AGENTS.md` | 1 | 0 |
| `HANDOFF.md` | 0 | 0 |
| `ROADMAP.md` | 8 | 0 |
| `IMPROVEMENT_PLAN.md` | 2 | 0 |

No broken relative link was found in the five authority documents. External URLs (GitHub issue #7,
OpenAI, Supabase, Vercel) were not fetched.

---

## 8. Actions taken and not taken

**Taken:** added six deliverable reports; recorded D1–D7 with evidence; verified link integrity and
superseded markers.

**Not taken (deliberate):**

- No edit to `HANDOFF.md` (session-close artifact; will be refreshed separately).
- No edit to `AGENTS.md` on either side (governance ownership decision required; D2).
- No edit to `ROADMAP.md` / `IMPROVEMENT_PLAN.md` (already correctly marked).
- No document deleted, renamed or archived in this run.
- No issue #7 or PR re-read (BLOCKED).
- No new index file (proposal only).

---

## 9. Conclusion

The documentation set is **internally consistent on product invariants, validation commands,
credential names, noindex posture and frozen-workstream boundaries**, and its superseded sections
are honestly marked. The material issues are currency and divergence, not fabrication:
a stale "no local main" handoff statement (D1), two different `AGENTS.md` documents across
worktrees (D2), no doc index (D3), a handoff key-files map that predates this delivery (D4), and
unverifiable cross-workstream ownership (D6). None blocks a controlled Preview; D2 must be resolved
before any merge to `main`.
