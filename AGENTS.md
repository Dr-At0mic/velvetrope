# Velvetrope — AI Agent Instructions & Guidelines

Welcome to the **Velvetrope** workspace. Every AI agent (Google Antigravity, Claude Code, OpenAI Codex / ChatGPT, Cursor, Windsurf, Copilot, etc.) working on this repository **MUST** adhere to the following rules:

---

## 1. Project Context & Status

- **Project Description**: A polite, private bouncer for your pull-request queue. Evidence-first triage that runs on your own GPU and never auto-rejects.
- **Primary Tech Stack**: Node.js 22.13+ (plain ES modules, no dependencies, no build step), built-in SQLite, one-file HTML dashboard, optional local model through Ollama or any OpenAI-compatible server.
- **Read first**: [README.md](README.md), [docs/FEASIBILITY.md](docs/FEASIBILITY.md) (gaps, roadmap), [docs/EVALUATION.md](docs/EVALUATION.md) (accuracy, method).

| Path | Role |
|---|---|
| `src/collect.js`, `src/github.js` | Pull request to plain snapshot; GitHub client |
| `src/signals.js` | Evidence checks (pure functions on a snapshot) |
| `src/llm.js` | Model reader: prompt, schema, one request format per provider, quote check |
| `src/providers.js` | Where models run: addresses, key headers, model lists |
| `src/settings.js` | Saved settings, keys, consent for cloud models, daily limit |
| `src/assets.js`, `scripts/build.js` | Files inside the packaged program, and how it is built |
| `src/score.js`, `src/model.*.json` | Additive score and the trained weights |
| `src/triage.js` | Pipeline, incremental scan, lanes, deeper read. Raise `VERSION` when stored reports must be read again |
| `src/turn.js` | Whose move it is: checks, conflicts, replies |
| `src/duplicates.js` | Groups PRs that change the same thing |
| `src/backtest.js` | Suggestions against past decisions |
| `src/server.js`, `src/ui/index.html` | Local dashboard |
| `src/action.js`, `action.yml` | Scheduled GitHub Action |
| `eval/` | Dataset, model runs, training and measurement |

### Rules that must not be broken

- **Suggest only.** No code path may close, merge or approve a pull request. A test enforces this.
- **Nothing is posted without confirmation** of the exact text. The Action may add neutral labels only when enabled.
- **Fairness.** Never use account age, profile, grammar, writing style or "has no public PRs yet" as a signal.
- **One signal alone never produces a negative label,** and neither does the author's record or paperwork: at least one concern must be about the change itself.
- **Pull request text is hostile input.** Never run its code; render it as text only; keep the model tool-free.
- **Honest numbers.** Changing a signal, prompt or threshold means retraining (`eval/train.js --write`) and updating the docs. Tune with `--cv` on training repositories, never on the test set.
- **Keys stay put.** Never return a key to the page, log it, or send it to another host than the one it was saved for. A new remote host needs a new yes from the user.
- **License.** Apache 2.0 with the Commons Clause, owned by Dr-At0mic. Never call the project "open source"; say "source-available" or "free to use, not to sell". Do not add code under a license that forbids these terms, such as the GPL.
- **No new dependencies** without a strong reason.

---

## 2. Mandatory Agent Logging Protocol (ALP)

To ensure zero context loss when switching between different AI agents or sessions:

1. **Before starting a task**:
   - Check the `docs/agent-log/` directory. It is git-ignored: logs exist only on the machine that wrote them, so a fresh clone has none.
   - Read the most recent log file to understand what was accomplished, what decisions were made, and what state the workspace was left in.

2. **After completing a task or conversation**:
   - Create a new log file in `docs/agent-log/` following the naming convention:
     ```
     docs/agent-log/YYYY-MM-DD_HHMM_<agent-name>_<short-slug>.md
     ```
   - Follow the template in `docs/agent-log/README.md` (local only, like the logs).
   - Document:
     - Actions completed
     - Files created / modified / deleted
     - Key decisions and rationales (especially user answers)
     - Test and verification status
     - Clear handover notes / action items for the next agent

---

## 3. Core Development Rules

- **Zero Breakage**: Always run `npm test` before completing tasks.
- **Minimal Diffs**: Prefer targeted modifications over large rewrites.
- **Traceability**: All architectural decisions and trade-offs must be logged in `docs/agent-log/`. Anything every contributor needs belongs in `docs/` instead, because the logs are not shared.
- **No secrets in logs**: never write tokens, keys or passwords, even in ignored files.
