#!/usr/bin/env node

import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';

function parseArgs(argv) {
  const args = {
    dryRun: false,
    submit: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = argv[i + 1];
    if (token === '--report-file') args.reportFile = next, i += 1;
    else if (token === '--projects-file') args.projectsFile = next, i += 1;
    else if (token === '--daily-note-file') args.dailyNoteFile = next, i += 1;
    else if (token === '--codex-json-file') args.codexJsonFile = next, i += 1;
    else if (token === '--output-file') args.outputFile = next, i += 1;
    else if (token === '--api-base') args.apiBase = next, i += 1;
    else if (token === '--date') args.date = next, i += 1;
    else if (token === '--dry-run') args.dryRun = true;
    else if (token === '--submit') args.submit = true;
    else if (token === '--help' || token === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${token}`);
  }

  return args;
}

function usage() {
  console.log(`harvest-activity-router

Usage:
  harvest-activity-router --report-file report.json --projects-file projects.json [options]

Options:
  --daily-note-file PATH    Optional markdown note for extra context
  --codex-json-file PATH    Use a local JSON file instead of calling Codex
  --output-file PATH        Write routed entries to a JSON file
  --api-base URL            Base API URL for PATCH/POST submission
  --dry-run                 Print planned submissions only
  --submit                  PATCH and POST routed entries to the API
  --date YYYY-MM-DD         Override the date used in the Codex prompt
  --help                    Show this help
`);
}

function readJson(path) {
  return JSON.parse(fs.readFileSync(path, 'utf8'));
}

function normalizeName(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function tokenize(value) {
  return normalizeName(value).split(/\s+/).filter(Boolean);
}

function findTaskId(project, preferredNames) {
  const tasks = Array.isArray(project?.tasks) ? project.tasks : [];
  const normalized = new Map(tasks.map((task) => [normalizeName(task.name), task.id]));
  for (const name of preferredNames) {
    const id = normalized.get(normalizeName(name));
    if (id) return id;
  }
  return tasks.length === 1 ? tasks[0].id : null;
}

function inferTaskId(block, project) {
  if (block.harvest_task_id) return block.harvest_task_id;

  const tasks = Array.isArray(project?.tasks) ? project.tasks : [];
  if (!tasks.length) return null;

  const exactGuess = findTaskId(project, [block.task_guess, block.summary]);
  if (exactGuess) return exactGuess;

  const text = normalizeName(`${block.task_guess || ''} ${block.summary || ''}`);
  const textTokens = new Set(tokenize(text));
  const keywordGroups = [
    { keywords: ['brainstorm', 'idea', 'ideate', 'outline', 'plan'], preferred: ['Brainstorming', 'Planning', 'Discovery'] },
    { keywords: ['research', 'read', 'study', 'investigate', 'analysis', 'news'], preferred: ['Research', 'Research and News', 'R&D', 'Discovery'] },
    { keywords: ['build', 'program', 'code', 'dev', 'debug', 'implement', 'automation'], preferred: ['Programming', 'Building', 'Building Productivity Tools', 'Engineering', 'Development', 'R&D'] },
    { keywords: ['design', 'ui', 'ux', 'brand', 'visual', 'creative'], preferred: ['Design', 'Creative'] },
    { keywords: ['market', 'content', 'outreach', 'sales', 'prospect', 'bizdev'], preferred: ['Marketing', 'Business Development', 'Sales'] },
    { keywords: ['project', 'manage', 'coordination', 'coordinating', 'ops', 'meeting'], preferred: ['Project Management', 'Coordinating', 'Operations'] },
  ];

  for (const group of keywordGroups) {
    if (group.keywords.some((keyword) => text.includes(keyword) || textTokens.has(keyword))) {
      const match = findTaskId(project, group.preferred);
      if (match) return match;
    }
  }

  let bestTaskId = null;
  let bestScore = 0;
  for (const task of tasks) {
    const taskTokens = tokenize(task.name);
    const overlap = taskTokens.filter((token) => textTokens.has(token)).length;
    if (overlap > bestScore) {
      bestScore = overlap;
      bestTaskId = task.id;
    }
  }

  return bestScore > 0 ? bestTaskId : null;
}

function summarizeBlock(block) {
  let raw = {};
  try {
    raw = JSON.parse(block.raw_activities || '{}');
  } catch {
    raw = {};
  }
  const apps = Object.entries(raw.apps || {})
    .map(([app, info]) => `${app}(${Math.round((info.count || 0) * 0.5)}min)`)
    .join(', ');
  const urls = Object.keys(raw.urls || {}).slice(0, 8).join(', ');

  let out = `Block ${block.id}:`;
  if (block.summary) out += `\n  Summary: ${block.summary}`;
  if (block.task_guess) out += `\n  Task guess: ${block.task_guess}`;
  if (apps) out += `\n  Apps: ${apps}`;
  if (urls) out += `\n  URLs: ${urls}`;
  return out;
}

function buildCodexPrompt({ date, dailyNote, ambiguousBlocks, projects }) {
  const projectList = projects.map((project) => {
    const tasks = (project.tasks || []).map((task) => `    task_id:${task.id} "${task.name}"`).join('\n');
    return `  project_id:${project.id} "${project.client_name} / ${project.name}"\n${tasks}`;
  }).join('\n');

  const blockSummaries = ambiguousBlocks.map(summarizeBlock).join('\n\n');

  return `You are categorizing local activity blocks for Harvest for ${date}.

Return ONLY a JSON array. No explanation. No markdown.

DAILY NOTE:
${dailyNote || '(none provided)'}

AMBIGUOUS BLOCKS:
${blockSummaries}

AVAILABLE PROJECTS AND TASKS:
${projectList}

Rules:
- Prefer the most specific matching project and task.
- Use skip:true for idle or clearly non-billable activity.
- Keep hours at the provided block amount unless the block obviously mixes work and non-work.

Output format:
[{"block_id":123,"project_id":456,"task_id":789,"hours":0.5,"notes":"specific note"}]`;
}

function runCodex(prompt) {
  const codexBin = process.env.CODEX_BIN || 'codex';
  const model = process.env.CODEX_MODEL || 'gpt-5.5';
  const reasoning = process.env.CODEX_REASONING_EFFORT || 'low';
  const outputFile = `/tmp/harvest-activity-router-${process.pid}.json`;

  const result = spawnSync(
    codexBin,
    [
      'exec',
      '--skip-git-repo-check',
      '-C',
      process.cwd(),
      '-m',
      model,
      '-c',
      `model_reasoning_effort="${reasoning}"`,
      '-o',
      outputFile,
      '-',
    ],
    {
      input: prompt,
      encoding: 'utf8',
      timeout: Number(process.env.CODEX_TIMEOUT_MS || 300000),
      env: { ...process.env },
    }
  );

  let output = '';
  try {
    output = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf8') : (result.stdout || '');
  } finally {
    try {
      fs.unlinkSync(outputFile);
    } catch {
      // ignore cleanup failure
    }
  }

  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr || `exit status ${result.status}`;
    throw new Error(`Codex failed: ${detail}`);
  }

  const match = output.match(/\[[\s\S]*\]/);
  if (!match) {
    throw new Error('Codex did not return a JSON array');
  }

  return JSON.parse(match[0]);
}

function curlJson(method, url, body) {
  const payload = JSON.stringify(body);
  const out = execFileSync(
    'curl',
    ['-sf', '-X', method, url, '-H', 'Content-Type: application/json', '-d', payload],
    { encoding: 'utf8', timeout: 15000 }
  );
  return out ? JSON.parse(out) : {};
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }

  if (!args.reportFile || !args.projectsFile) {
    usage();
    process.exitCode = 1;
    return;
  }

  const report = readJson(args.reportFile);
  const projectsData = readJson(args.projectsFile);
  const dailyNote = args.dailyNoteFile ? fs.readFileSync(args.dailyNoteFile, 'utf8') : '';
  const date = args.date || new Date().toISOString().split('T')[0];
  const allBlocks = report.time_blocks || [];
  const unsubmitted = allBlocks.filter((block) => !block.submitted);
  const projects = projectsData.projects || [];
  const projectsById = new Map(projects.map((project) => [Number(project.id), project]));

  console.log(`[router] ${unsubmitted.length} unsubmitted blocks found`);

  const deterministic = [];
  const ambiguous = [];
  for (const block of unsubmitted) {
    const project = projectsById.get(Number(block.harvest_project_id));
    const taskId = inferTaskId(block, project);
    if (block.harvest_project_id && taskId && block.summary && (block.hours || 0) > 0) {
      deterministic.push({
        block_id: block.id,
        project_id: block.harvest_project_id,
        task_id: taskId,
        hours: block.hours,
        notes: block.summary,
      });
    } else {
      ambiguous.push(block);
    }
  }

  console.log(`[router] Deterministic routes: ${deterministic.length}`);
  console.log(`[router] Ambiguous blocks: ${ambiguous.length}`);

  let routed = [...deterministic];
  if (ambiguous.length) {
    if (args.codexJsonFile) {
      console.log(`[router] Using mock Codex classifications from ${args.codexJsonFile}`);
      routed = routed.concat(readJson(args.codexJsonFile));
    } else {
      try {
        routed = routed.concat(runCodex(buildCodexPrompt({ date, dailyNote, ambiguousBlocks: ambiguous, projects })));
        console.log('[router] Codex classifications appended');
      } catch (error) {
        console.error(`[router] Codex skipped: ${error.message}`);
      }
    }
  }

  if (args.outputFile) {
    fs.writeFileSync(args.outputFile, JSON.stringify(routed, null, 2));
    console.log(`[router] Wrote ${routed.length} routes to ${args.outputFile}`);
  }

  if (args.submit) {
    if (!args.apiBase) {
      throw new Error('--submit requires --api-base');
    }
    let submitted = 0;
    let totalHours = 0;
    for (const route of routed) {
      if (route.skip) continue;
      curlJson('PATCH', `${args.apiBase}/blocks/${route.block_id}`, {
        harvest_project_id: route.project_id,
        harvest_task_id: route.task_id,
        hours: route.hours,
        summary: route.notes,
      });
      curlJson('POST', `${args.apiBase}/blocks/${route.block_id}/submit`, {});
      submitted += 1;
      totalHours += route.hours || 0;
    }
    console.log(`[router] Submitted ${submitted} entries, ${totalHours.toFixed(1)}h total`);
    return;
  }

  const plannedEntries = routed.filter((route) => !route.skip);
  const plannedHours = plannedEntries.reduce((sum, route) => sum + (route.hours || 0), 0);
  const mode = args.dryRun ? 'Dry run' : 'Plan';
  console.log(`[router] ${mode}: ${plannedEntries.length} entries, ${plannedHours.toFixed(1)}h total`);
}

main().catch((error) => {
  console.error(`[router] Fatal: ${error.message}`);
  process.exit(1);
});
