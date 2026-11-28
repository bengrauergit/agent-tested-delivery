# Red first

Each bug fix ships with a test that failed before the fix and passes after it. Each feature's acceptance criteria become tests in the same pull request.

A test you never saw fail may not be testing anything. The failing run shows the bug was real, the passing run shows it is gone, and the test stays behind so the bug cannot return unnoticed.

In the pull request, the builder names the test file and gives both results, for example "failing on main, passing on the branch". Reviewers treat a fix without a red-first test as incomplete.

Some faults have no unit-level seam, such as a layout problem or something that only happens in a real browser. In that case the red-first check is a Playwright spec that fails against the old build, for example "the first list item is cut off: its left edge is outside the container". Say so in the pull request.

## "Flake" is never a root cause

A test that passes on one run and fails on the next is reporting something real: a race in the app, a race in the test, shared state between tests, or an environment that is not what the test assumes. "Flaky" describes the symptom. It is not a diagnosis, and it is not a reason to close a bug.

When a test fails intermittently:

1. Rerun it enough times to get a failure rate, for example `npx playwright test the.spec.ts --repeat-each 20`. A rate turns "sometimes" into a number you can show is fixed.
2. Find the cause, from the trace of a failing run. Common ones: asserting before the app has settled, two specs writing the same server record, a fixed timeout that is too short on a slow runner, and clock or time zone assumptions.
3. Fix it red first, like any other bug: show the failure rate before the fix and zero failures over the same number of runs after it.

Retries in CI are there to collect a trace, not to turn red into green. A test that passes only on retry is a failing test with extra steps; treat it as a bug in the test or the app, never as noise.

## Known bugs you cannot fix yet

Sometimes you find a real bug, can show it with a test, and cannot fix it in this pull request. Do not skip the test, and do not mark it as expected to fail in a way that hides why. Commit a test that asserts the bug is still there, so that:

- CI stays green while the bug is open;
- the test fails, and someone has to look, the moment the bug is fixed (on purpose or by accident);
- the test then becomes an ordinary passing test by flipping one assertion.

The assertion must be specific to the bug. A generic "expected to fail" marker such as `it.fails` or `test.fail()` passes on any failure, including a typo, a missing import or a changed function signature, so it can stay green long after it stopped checking the bug. `skip` checks nothing at all. Instead, run the check, capture its result, and assert what the result should be while the bug is open.

With a property-based test library such as [fast-check](https://fast-check.dev/), `fc.check` returns the result instead of throwing, so the test can assert that the property fails, and fails in the expected way:

```ts
import fc from "fast-check";
import { expect, test } from "vitest";
import { mergeVisits } from "../src/visits";

// KNOWN BUG (backlog item: "merge loses a visit when two share a start time").
// When this test fails, the bug is fixed: change the assertions below to
// `expect(result.failed).toBe(false)` and move the backlog item to Shipped.
test("known bug: merging visits with equal start times drops one", () => {
  const visit = fc.record({ start: fc.integer({ min: 0, max: 10 }), id: fc.uuid() });
  const result = fc.check(
    fc.property(fc.uniqueArray(visit, { selector: (v) => v.id }), (visits) => mergeVisits(visits).length === visits.length),
    { seed: 42 },
  );
  expect(result.failed).toBe(true);
  // Pin the failure to this bug, not to any failure: the counterexample shares a start time,
  // and the merge ran without throwing (a thrown error would be a different fault).
  const [visits] = result.counterexample!;
  expect(new Set(visits.map((v) => v.start)).size).toBeLessThan(visits.length);
  expect(() => mergeVisits(visits)).not.toThrow();
});
```

Give the test a name that starts with "known bug", link the backlog item in a comment, and list open known-bug tests in the pull request that adds them. Review them when the backlog is groomed; a known bug with no owner is a decision to ship it, and that decision belongs to the owner.

## Red first applies to checks, too

A new check is code, and it can be wrong in the same ways. Before you rely on a new spec, harness or CI job, show it catching something:

- run it against a build with a known bug (an old commit, or a branch with the bug put back on purpose) and see it fail;
- give it a floor: an assertion that it did the work at all, such as "at least one item was measured" or "at least one flow reached the end". A check that ran over nothing passes, and a harness that cannot reach the app can look exactly like one that found no bugs;
- make it fail closed: if the tool crashes, times out or cannot start, the job is red, not skipped.

Record that evidence in the pull request that adds the check, before it leaves draft.
