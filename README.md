# Harvest Activity Router

Route messy local activity blocks into clean Harvest entries, then escalate only the ambiguous ones to Codex.

![Preview](./assets/preview.svg)

`harvest-activity-router` is a small Node CLI for operators who already have some upstream activity timeline and need a sane, repeatable way to turn it into Harvest-ready project/task assignments.

It does three things:

1. Reads a day report plus a Harvest project/task catalog.
2. Deterministically routes anything obvious.
3. Optionally asks Codex to classify only the unresolved blocks.

This repo is the public extraction of a private workflow. It ships with offline sample fixtures so you can verify the full path without my local services.

## At a glance

- Keep the obvious routing logic deterministic.
- Escalate only the fuzzy leftovers to Codex.
- Verify everything offline before you point it at a real API.

## Why this is useful

Most AI-assisted workdays leave behind fragmented evidence: app usage, URLs, rough time blocks, daily notes. The painful part is not storing that data. The painful part is turning it into accurate time entries without manually re-living the day.

This tool keeps the deterministic rules in code and limits LLM usage to the genuinely fuzzy cases.

## What it expects

- A report JSON with a `time_blocks` array
- A projects JSON with a `projects` array and Harvest task metadata
- Optionally, a daily note for extra context

The JSON shape in `examples/` is the reference format.

## Quick start

```bash
npm run dry-run
```

That command uses only local sample files and writes `examples/dry-run-output.json`.

You should see a summary like:

```text
[router] 3 unsubmitted blocks found
[router] Deterministic routes: 2
[router] Ambiguous blocks: 1
[router] Using mock Codex classifications from ./examples/codex-response.sample.json
[router] Dry run: 3 entries, 2.0h total
```

## Install

```bash
npm install
npm link
```

Then run:

```bash
harvest-activity-router \
  --report-file ./examples/report.sample.json \
  --projects-file ./examples/projects.sample.json \
  --daily-note-file ./examples/daily-note.sample.md \
  --dry-run
```

## Real usage

### Offline with local files

```bash
harvest-activity-router \
  --report-file /path/to/report.json \
  --projects-file /path/to/projects.json \
  --daily-note-file /path/to/daily-note.md \
  --dry-run \
  --output-file /tmp/routes.json
```

### Optional Codex escalation

If you want the CLI to classify unresolved blocks automatically, point `CODEX_BIN` at a compatible `codex` executable:

```bash
CODEX_BIN=/path/to/codex \
harvest-activity-router \
  --report-file /path/to/report.json \
  --projects-file /path/to/projects.json \
  --daily-note-file /path/to/daily-note.md \
  --dry-run
```

The CLI asks Codex for a JSON array only. If Codex fails, deterministic routes still complete.

### Optional API submission

If your upstream system exposes compatible endpoints, you can submit routed blocks:

```bash
harvest-activity-router \
  --report-file /path/to/report.json \
  --projects-file /path/to/projects.json \
  --api-base http://127.0.0.1:8787/api \
  --submit
```

Expected endpoints:

- `PATCH /blocks/:id`
- `POST /blocks/:id/submit`

## Files

- [`bin/harvest-activity-router.mjs`](./bin/harvest-activity-router.mjs): CLI
- [`examples/report.sample.json`](./examples/report.sample.json): synthetic day report
- [`examples/projects.sample.json`](./examples/projects.sample.json): sample Harvest projects/tasks
- [`examples/codex-response.sample.json`](./examples/codex-response.sample.json): mock ambiguous-block response
- [`assets/preview.svg`](./assets/preview.svg): truthful diagram based on the sample run

## Verification

```bash
npm run check
npm run dry-run
```

## Adaptation notes

- Keep your deterministic routing rules small and explicit.
- Tune `inferTaskId` around your own task names and vocabulary instead of hard-coding one client's naming scheme.
- Do not feed private logs or browser history into a public repo without redaction.
