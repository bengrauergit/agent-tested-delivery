# Review-record check

A CI check that turns "review in proportion to risk" from a habit into a required status check. It reads the `## Reviews` section of the pull request description, works out the minimum risk class from the paths the pull request changes, and fails unless:

- the declared `Risk:` is at least that minimum;
- every review that class requires has a row with a passing verdict;
- every row names the head commit it passed at, and that commit is the current head.

The last rule matters most. A review records what the reviewer saw. If the builder pushes after an APPROVE, that approval covers code that no longer exists, so any push sends every review back to be redone.

Node built-ins only: no dependencies, no install step.

## What it does not do

It checks the record, not the review. An agent can write a row for a review that never ran. What the check adds is that a missing review, a blocking verdict, a stale review or a risk class set too low becomes a red check, so nobody has to spot it. To make the rows harder to fake, have each reviewer post its verdict and head sha as its own PR comment and link it in the Notes column, or move to a GitHub App that posts commit statuses for each reviewer.

The path rules are a floor, not a classifier. A one-line change in `src/` that rewrites an access check is data-access, even if no rule says so. The author can always declare a higher class than the paths require, and the higher class then sets the reviews required.

## The record

```markdown
## Reviews

Risk: ordinary

| Reviewer | Verdict | Head sha | Notes |
|---|---|---|---|
| code-reviewer | APPROVE | 3f9c2a1 | |
| browser-tester | PASS | 3f9c2a1 | report in comment 2 |
| devils-advocate | SHIP | 3f9c2a1 | |
```

- Reviewer names match the agent names in `agents/`. `devils-advocate-plan` is the review of the plan before code, which data-access changes need.
- Passing verdicts are APPROVE, PASS, GO, GO WITH CUTS and SHIP. Anything else, including FIX FIRST, SHIP WITH FIXES and DON'T SHIP, blocks.
- If a reviewer has several rows, the last one counts. Append a new row after each review round rather than editing the old one, so the history stays readable.
- The sha needs at least 7 hex characters.

When the check fails, its log prints the table the pull request needs, with the current head sha filled in.

## Risk classes

`risk-paths.json` holds the rules. A changed file takes the class of the first rule it matches, or `default` if none matches; the riskiest file sets the minimum for the pull request. The example rules:

| Class | Example paths | Required reviews |
|---|---|---|
| data-access | `.github/**`, `**/migrations/**`, `**/*.sql`, `**/auth/**`, `**/policies/**`, `**/payments/**` | plan review, code, security, browser tester, devil's advocate |
| ordinary | anything not matched, plus `CLAUDE.md`, `.claude/**`, `agents/**` | code, browser tester, devil's advocate |
| cosmetic | `**/*.md`, `**/*.css`, `docs/**` | code |

Two choices in there are deliberate. CI files and the review rules are data-access, because a pull request that edits them can switch other checks off. Agent instructions are ordinary, not cosmetic, even though they are markdown, because they change how every later pull request is built and reviewed.

Edit the paths to match your repo. Keep the rule order from riskiest to safest, because the first match wins.

## Setting it up

1. Copy `check-review-record.mjs` and `risk-paths.json` to `.github/review-record/` in your repo, and `review-record.yml` to `.github/workflows/`.
2. Copy `templates/pull_request_template.md` to `.github/pull_request_template.md`, so every new pull request starts with an empty Reviews table.
3. Open a pull request with those files. It changes `.github/**`, so it needs the data-access reviews.
4. Once it is merged, make `review-record` a required status check under branch protection.

The workflow runs the script and rules from the base branch, not from the pull request, so a pull request cannot loosen its own check. The one exception is the first pull request, which adds them: it has no base copy, so it uses its own copy and prints a warning.

It runs on `pull_request`, not `pull_request_target`, with read-only permissions, and passes the description through an environment variable rather than templating it into the script. The description is text anyone who can edit the pull request controls.

## Tests

```sh
node --test
```

The tests cover the cases that should fail (no section, risk too low, a stale sha, a missing reviewer, a blocking verdict, a short sha, a later blocking row) and the fail-closed cases (no changed files, no head sha). In line with [red first for checks](../../docs/05-red-first.md#red-first-applies-to-checks-too), the tests were written first and run against a stub that approved everything: 14 of 16 failed. The 2 that passed were the "should pass" cases, which is why the failure cases matter.
