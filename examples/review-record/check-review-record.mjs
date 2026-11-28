#!/usr/bin/env node
// Review-record check. Reads the "## Reviews" section of a pull request description, works out the
// minimum risk class from the changed paths, and fails unless every review that class requires has a
// passing row recorded at the current head commit. Node built-ins only, no dependencies.
//
// It checks the record, not the review: a row is still a claim. What it adds is that a missing,
// blocking or stale review, or a risk class set too low, is a red status check instead of something
// a person has to notice. See README.md in this folder.
//
// Usage (CI): PR_BODY, HEAD_SHA set in the environment; changed paths in a file, one per line.
//   node check-review-record.mjs --config risk-paths.json --changed changed-files.txt

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MIN_SHA = 7;

export function globToRegExp(glob) {
  // Supports **, * and ?. "**/" also matches zero folders, so "**/a" matches "a".
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export function deriveRisk(files, config) {
  const rank = (cls) => config.classes.indexOf(cls);
  const rules = config.rules.map((r) => ({ ...r, res: r.paths.map(globToRegExp) }));
  let risk = config.classes[0];
  const reasons = [];
  for (const file of files) {
    // First matching rule wins for a file; unmatched files get the default class.
    const rule = rules.find((r) => r.res.some((re) => re.test(file)));
    const cls = rule ? rule.class : config.default;
    if (rank(cls) > rank(risk)) risk = cls;
    reasons.push({ file, class: cls });
  }
  return { risk, reasons };
}

const clean = (cell) => cell.replace(/`/g, "").trim();

export function parseReviews(body) {
  const lines = String(body ?? "").replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^#{1,6}\s+Reviews\s*$/i.test(l.trim()));
  if (start === -1) return null;
  const section = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line.trim())) break;
    section.push(line.trim());
  }
  const riskLine = section.find((l) => /^risk\s*:/i.test(l));
  const declaredRisk = riskLine ? clean(riskLine.split(":").slice(1).join(":")).toLowerCase() : null;

  const table = section.filter((l) => l.startsWith("|"));
  const split = (l) => l.replace(/^\|/, "").replace(/\|$/, "").split("|").map(clean);
  const rows = [];
  if (table.length >= 2) {
    const header = split(table[0]).map((h) => h.toLowerCase());
    const col = {
      reviewer: header.findIndex((h) => h.startsWith("reviewer")),
      verdict: header.findIndex((h) => h.startsWith("verdict")),
      sha: header.findIndex((h) => h.includes("sha")),
    };
    for (const line of table.slice(1)) {
      if (/^\|?[\s:|-]+\|?$/.test(line)) continue; // separator row
      const cells = split(line);
      rows.push({
        reviewer: (cells[col.reviewer] ?? "").toLowerCase(),
        verdict: (cells[col.verdict] ?? "").toUpperCase().replace(/\s+/g, " "),
        sha: (cells[col.sha] ?? "").toLowerCase(),
      });
    }
  }
  return { declaredRisk, rows };
}

export function checkReviewRecord({ body, headSha, changedFiles, config }) {
  const errors = [];
  const head = String(headSha ?? "").trim().toLowerCase();
  const files = (changedFiles ?? []).map((f) => f.trim()).filter(Boolean);

  // Fail closed: without these the check would be measuring nothing.
  if (!/^[0-9a-f]{40}$/.test(head)) errors.push(`head sha missing or not a full sha: "${head}"`);
  if (files.length === 0) errors.push("no changed files found, so the risk class cannot be derived (is the clone too shallow?)");
  if (errors.length) return { ok: false, errors };

  const { risk, reasons } = deriveRisk(files, config);
  const parsed = parseReviews(body);
  if (!parsed) {
    errors.push(`no "## Reviews" section in the pull request description; this change needs at least ${risk}`);
    return { ok: false, errors, risk, reasons };
  }

  const rank = (cls) => config.classes.indexOf(cls);
  let effective = risk;
  if (!parsed.declaredRisk) errors.push(`no "Risk:" line in the Reviews section; this change needs at least ${risk}`);
  else if (rank(parsed.declaredRisk) === -1) errors.push(`unknown risk "${parsed.declaredRisk}"; use one of ${config.classes.join(", ")}`);
  else if (rank(parsed.declaredRisk) < rank(risk)) {
    const why = reasons.filter((r) => r.class === risk).map((r) => r.file).slice(0, 5).join(", ");
    errors.push(`declares ${parsed.declaredRisk} but the changed paths need at least ${risk} (${why})`);
  } else effective = parsed.declaredRisk; // declaring higher than the minimum is allowed and raises the bar

  const passing = new Set(config.passing.map((v) => v.toUpperCase()));
  for (const reviewer of config.required[effective]) {
    // The last row for a reviewer is its current verdict, so a later FIX FIRST overrides an earlier APPROVE.
    const row = parsed.rows.filter((r) => r.reviewer === reviewer).at(-1);
    if (!row) errors.push(`${reviewer}: no row`);
    else if (!passing.has(row.verdict)) errors.push(`${reviewer}: verdict "${row.verdict}" is not a pass`);
    else if (!/^[0-9a-f]+$/.test(row.sha) || row.sha.length < MIN_SHA) errors.push(`${reviewer}: head sha "${row.sha}" must be at least ${MIN_SHA} hex characters`);
    else if (!head.startsWith(row.sha)) errors.push(`${reviewer}: reviewed at ${row.sha}, which is not the head (${head.slice(0, MIN_SHA)}); review again`);
  }
  return { ok: errors.length === 0, errors, risk, effective, reasons };
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function main() {
  const config = JSON.parse(readFileSync(arg("--config") ?? "risk-paths.json", "utf8"));
  const changedPath = arg("--changed");
  if (!changedPath) throw new Error("--changed <file> is required");
  const result = checkReviewRecord({
    body: process.env.PR_BODY,
    headSha: process.env.HEAD_SHA,
    changedFiles: readFileSync(changedPath, "utf8").split("\n"),
    config,
  });
  if (result.risk) console.log(`Minimum risk from changed paths: ${result.risk}`);
  if (result.ok) {
    console.log(`Review record OK at ${process.env.HEAD_SHA.slice(0, MIN_SHA)} (${result.effective}).`);
    return 0;
  }
  console.log("Review record check failed:");
  for (const e of result.errors) console.log(`  - ${e}`);
  const needed = result.risk ? config.required[result.effective ?? result.risk] : [];
  if (needed.length) {
    console.log("\nExpected in the PR description:\n\n## Reviews\n\nRisk: " + (result.effective ?? result.risk));
    console.log("\n| Reviewer | Verdict | Head sha | Notes |\n|---|---|---|---|");
    for (const r of needed) console.log(`| ${r} | | ${String(process.env.HEAD_SHA ?? "").slice(0, MIN_SHA)} | |`);
  }
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = main();
  } catch (err) {
    // Fail closed: a crash is a red check, never a skipped one.
    console.error(`Review record check could not run: ${err.message}`);
    process.exitCode = 1;
  }
}
