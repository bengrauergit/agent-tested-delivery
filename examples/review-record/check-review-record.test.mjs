// Run with: node --test   (Node 20 or later, no dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkReviewRecord, deriveRisk, globToRegExp, parseReviews } from "./check-review-record.mjs";

const config = JSON.parse(readFileSync(new URL("./risk-paths.json", import.meta.url), "utf8"));
const HEAD = "3f9c2a1b7d4e5f60718293a4b5c6d7e8f9012345";
const OLD = "aa11bb22cc33dd44ee55ff6600112233445566778";

function body(risk, rows) {
  return [
    "## What",
    "Something changed.",
    "",
    "## Reviews",
    "",
    `Risk: ${risk}`,
    "",
    "| Reviewer | Verdict | Head sha | Notes |",
    "|---|---|---|---|",
    ...rows.map(([who, verdict, sha]) => `| ${who} | ${verdict} | \`${sha}\` | |`),
    "",
    "## Untested",
    "Nothing.",
  ].join("\n");
}

const run = (prBody, files, head = HEAD) => checkReviewRecord({ body: prBody, headSha: head, changedFiles: files, config });

test("globs: ** spans folders, * stays inside one", () => {
  assert.ok(globToRegExp("**/migrations/**").test("db/migrations/001_init.sql"));
  assert.ok(globToRegExp("**/migrations/**").test("migrations/001_init.sql"));
  assert.ok(globToRegExp("docs/*.md").test("docs/a.md"));
  assert.ok(!globToRegExp("docs/*.md").test("docs/sub/a.md"));
  assert.ok(globToRegExp("**/*.md").test("README.md"));
});

test("risk: the riskiest changed file sets the minimum", () => {
  assert.equal(deriveRisk(["README.md", "docs/a.md"], config).risk, "cosmetic");
  assert.equal(deriveRisk(["README.md", "src/app.ts"], config).risk, "ordinary");
  assert.equal(deriveRisk(["src/app.ts", "supabase/migrations/002.sql"], config).risk, "data-access");
});

test("risk: changing CI or the review rules themselves is data-access", () => {
  assert.equal(deriveRisk([".github/workflows/ci.yml"], config).risk, "data-access");
  assert.equal(deriveRisk([".github/review-record/risk-paths.json"], config).risk, "data-access");
});

test("risk: agent instructions are not cosmetic, even though they are markdown", () => {
  assert.equal(deriveRisk(["CLAUDE.md"], config).risk, "ordinary");
  assert.equal(deriveRisk([".claude/agents/builder.md"], config).risk, "ordinary");
});

test("parse: reads the table, ignores backticks and case", () => {
  const parsed = parseReviews(body("Ordinary", [["Code-Reviewer", "approve", "3f9c2a1"]]));
  assert.equal(parsed.declaredRisk, "ordinary");
  assert.deepEqual(parsed.rows, [{ reviewer: "code-reviewer", verdict: "APPROVE", sha: "3f9c2a1" }]);
});

test("pass: cosmetic change with a code review at the head sha", () => {
  const r = run(body("cosmetic", [["code-reviewer", "APPROVE", HEAD.slice(0, 7)]]), ["README.md"]);
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test("pass: data-access change with every required review at the head sha", () => {
  const sha = HEAD.slice(0, 12);
  const r = run(
    body("data-access", [
      ["devils-advocate-plan", "GO", sha],
      ["code-reviewer", "APPROVE", sha],
      ["security-reviewer", "APPROVE", sha],
      ["browser-tester", "PASS", sha],
      ["devils-advocate", "SHIP", sha],
    ]),
    ["supabase/migrations/002.sql"],
  );
  assert.deepEqual(r.errors, []);
});

test("fail: no Reviews section", () => {
  const r = run("## What\nA change.", ["src/app.ts"]);
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /no "## Reviews" section/);
});

test("fail: declared risk below what the paths require", () => {
  const r = run(body("cosmetic", [["code-reviewer", "APPROVE", HEAD]]), ["supabase/migrations/002.sql"]);
  assert.match(r.errors.join("\n"), /declares cosmetic.*need at least data-access/);
});

test("fail: a review recorded at an older commit is stale", () => {
  const r = run(body("cosmetic", [["code-reviewer", "APPROVE", OLD.slice(0, 7)]]), ["README.md"]);
  assert.match(r.errors.join("\n"), /code-reviewer.*aa11bb2.*not the head/);
});

test("fail: a required reviewer is missing", () => {
  const r = run(body("ordinary", [["code-reviewer", "APPROVE", HEAD]]), ["src/app.ts"]);
  assert.match(r.errors.join("\n"), /browser-tester: no row/);
  assert.match(r.errors.join("\n"), /devils-advocate: no row/);
});

test("fail: a blocking verdict does not count", () => {
  const r = run(body("cosmetic", [["code-reviewer", "FIX FIRST", HEAD]]), ["README.md"]);
  assert.match(r.errors.join("\n"), /code-reviewer.*FIX FIRST/);
});

test("fail: a sha shorter than 7 characters is too easy to match by accident", () => {
  const r = run(body("cosmetic", [["code-reviewer", "APPROVE", HEAD.slice(0, 4)]]), ["README.md"]);
  assert.match(r.errors.join("\n"), /at least 7/);
});

test("fail: a later blocking row for the same reviewer wins over an earlier pass", () => {
  const r = run(
    body("cosmetic", [
      ["code-reviewer", "APPROVE", HEAD],
      ["code-reviewer", "FIX FIRST", HEAD],
    ]),
    ["README.md"],
  );
  assert.equal(r.ok, false);
});

test("fail closed: no changed files means the risk cannot be derived", () => {
  const r = run(body("cosmetic", [["code-reviewer", "APPROVE", HEAD]]), []);
  assert.match(r.errors.join("\n"), /no changed files/);
});

test("fail closed: no head sha", () => {
  const r = run(body("cosmetic", [["code-reviewer", "APPROVE", HEAD]]), ["README.md"], "");
  assert.equal(r.ok, false);
});
