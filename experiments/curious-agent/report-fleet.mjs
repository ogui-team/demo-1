#!/usr/bin/env node

/**
 * REPORT-FLEET — fold a hundred Testaments into one answer.
 *
 * Reads every `<fleet>/<runId>/curious-agent-ignite.json` written by ignite.mjs
 * and aggregates: runs/completed/failed, per-model proven/falsified/defects
 * (by category × severity), average distance the agent actually drove the body,
 * cognitive-latency incidents, and the deduplicated top findings. Emits
 * `report.json` (machine) + `report.md` (human) in the fleet directory.
 *
 * USAGE
 *   node experiments/curious-agent/report-fleet.mjs [--fleet=.artifacts/fleet]
 */

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit === undefined ? fallback : hit.slice(name.length + 3);
};

const fleetDir = path.resolve(flag('fleet', path.join(process.cwd(), '.artifacts', 'fleet')));
const LINE = '='.repeat(78);

function loadReports(dir) {
  const reports = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return reports;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir, entry.name, 'curious-agent-ignite.json');
    if (!fs.existsSync(file)) continue;
    try {
      reports.push(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      /* a half-written report is skipped, not fatal */
    }
  }
  return reports;
}

function emptyBucket() {
  return {
    runs: 0,
    completed: 0,
    proven: 0,
    falsified: 0,
    defects: 0,
    movedSum: 0,
    movedN: 0,
    latencyIncidents: 0,
    byCategory: {},
    bySeverity: { low: 0, medium: 0, high: 0 },
  };
}

function bump(map, key) {
  map[key] = (map[key] ?? 0) + 1;
}

function main() {
  const reports = loadReports(fleetDir);
  const perModel = {};
  const findings = new Map();
  let totalRuns = 0;
  let totalCompleted = 0;

  for (const r of reports) {
    totalRuns += 1;
    const model = r.model ?? '(scripted)';
    const bucket = (perModel[model] ??= emptyBucket());
    bucket.runs += 1;
    if (r.ok) {
      bucket.completed += 1;
      totalCompleted += 1;
    }

    const moved = r.probe && typeof r.probe.moved === 'number' ? r.probe.moved : 0;
    bucket.movedSum += moved;
    bucket.movedN += 1;

    const tail = Array.isArray(r.consoleTail) ? r.consoleTail.join('\n') : '';
    if (tail.includes('Cognitive Latency Incident')) bucket.latencyIncidents += 1;

    for (const t of r.testaments ?? []) {
      const s = t.summary ?? {};
      bucket.proven += s.theoremsProven ?? 0;
      bucket.falsified += s.theoremsFalsified ?? 0;
      bucket.defects += s.defectsLogged ?? 0;
      for (const d of t.census ?? []) {
        bump(bucket.byCategory, d.category);
        if (d.severity in bucket.bySeverity) bucket.bySeverity[d.severity] += 1;
        const key = `${d.category}::${d.evidence}`;
        const existing = findings.get(key);
        if (existing) existing.count += 1;
        else findings.set(key, { category: d.category, severity: d.severity, evidence: d.evidence, count: 1 });
      }
    }
  }

  const totals = emptyBucket();
  for (const b of Object.values(perModel)) {
    totals.runs += b.runs;
    totals.completed += b.completed;
    totals.proven += b.proven;
    totals.falsified += b.falsified;
    totals.defects += b.defects;
    totals.movedSum += b.movedSum;
    totals.movedN += b.movedN;
    totals.latencyIncidents += b.latencyIncidents;
    for (const [k, v] of Object.entries(b.byCategory)) totals.byCategory[k] = (totals.byCategory[k] ?? 0) + v;
    for (const k of ['low', 'medium', 'high']) totals.bySeverity[k] += b.bySeverity[k];
  }

  const topFindings = [...findings.values()].sort((a, b) => b.count - a.count).slice(0, 25);

  const report = {
    generatedAt: new Date().toISOString(),
    fleetDir,
    totalRuns,
    totalCompleted,
    totalFailed: totalRuns - totalCompleted,
    totals: { ...totals, avgMoved: totals.movedN ? totals.movedSum / totals.movedN : 0 },
    perModel: Object.fromEntries(
      Object.entries(perModel).map(([m, b]) => [m, { ...b, avgMoved: b.movedN ? b.movedSum / b.movedN : 0 }]),
    ),
    topFindings,
  };

  fs.writeFileSync(path.join(fleetDir, 'report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(fleetDir, 'report.md'), renderMarkdown(report));

  console.log(`\n${LINE}`);
  console.log(`FLEET REPORT — ${totalRuns} runs, ${totalCompleted} completed, ${totalRuns - totalCompleted} failed`);
  console.log(`  proven=${totals.proven} falsified=${totals.falsified} defects=${totals.defects}`);
  console.log(`  → ${path.join(fleetDir, 'report.md')}`);
  console.log(LINE);
}

function renderMarkdown(report) {
  const t = report.totals;
  const lines = [];
  lines.push(`# Curious-Agent Fleet Report`);
  lines.push(``);
  lines.push(`Generated ${report.generatedAt} · ${report.totalRuns} runs · ${report.totalCompleted} completed · ${report.totalFailed} failed`);
  lines.push(``);
  lines.push(`## Totals`);
  lines.push(``);
  lines.push(`- Theorems proven: **${t.proven}** · falsified: **${t.falsified}**`);
  lines.push(`- Defects logged: **${t.defects}** (low ${t.bySeverity.low} / medium ${t.bySeverity.medium} / high ${t.bySeverity.high})`);
  lines.push(`- Avg distance driven: **${t.avgMoved.toFixed(2)} m**`);
  lines.push(`- Cognitive-latency incidents: **${t.latencyIncidents}**`);
  lines.push(``);
  lines.push(`## Per model`);
  lines.push(``);
  lines.push(`| model | runs | ok | proven | falsified | defects | avg moved (m) | latency |`);
  lines.push(`|---|---|---|---|---|---|---|---|`);
  for (const [model, b] of Object.entries(report.perModel)) {
    lines.push(
      `| ${model} | ${b.runs} | ${b.completed} | ${b.proven} | ${b.falsified} | ${b.defects} | ${b.avgMoved.toFixed(2)} | ${b.latencyIncidents} |`,
    );
  }
  lines.push(``);
  lines.push(`## Defects by category`);
  lines.push(``);
  for (const [cat, n] of Object.entries(t.byCategory).sort((a, b) => b[1] - a[1])) {
    lines.push(`- ${cat}: ${n}`);
  }
  lines.push(``);
  lines.push(`## Top findings (deduplicated)`);
  lines.push(``);
  if (report.topFindings.length === 0) {
    lines.push(`_No defects recorded._`);
  } else {
    for (const f of report.topFindings) {
      lines.push(`- [${f.severity}] ${f.category} ×${f.count} — ${f.evidence}`);
    }
  }
  lines.push(``);
  return lines.join('\n');
}

main();