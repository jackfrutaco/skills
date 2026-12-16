# Flaky tests

A flaky test passes and fails on the same code and inputs. Treat every claim of
flakiness as a hypothesis until evidence identifies the same test, inputs and
environment.

## Diagnose

1. Start from the **first** failing attempt: its log, report, runner, image, seed and
   timing. A workflow re-run that passed hides it; collect it before anything else.
2. Classify: product regression, test defect (timing, order, shared state, real
   network), infrastructure (runner, network, service, disk), cancellation/timeout, or
   unknown.
3. Reproduce under controlled variation: same commit, repeated
   (`--repeat-each`, `--count`, `vitest --retry=0` in a loop), shuffled order, the
   runner's CPU count, with and without parallelism. Two failures do not prove the
   test deterministic; two passes do not prove it fixed.
4. Fix the cause: wait on events, inject clocks, isolate state, use OS-assigned ports,
   replace live third-party calls with fakes or recordings. Raising a timeout is valid
   only with a measured reason and review; lowering one invites flakiness.

## After a speedup

Making tests concurrent or cutting their waits creates flakes that a quiet run hides.
Before keeping such a change:

- Re-read every timing window. A window that used to start after a child process was
  running may now include its startup, and several children now start at once.
- Keep the margin that proves a regression would fail. Shortening a wait from 4 s to
  3.5 s against a 3 s default halves that margin; under load a late timer can then
  hide the regression.
- Run the changed files several times under deliberate load (low CPU priority, such as
  `taskpolicy -c background` on macOS or `nice -n 19`, beside other work), and the old
  versions under the same load, so a failure is compared like with like.
- Have someone other than the author check for dropped assertions, exact-output checks
  and exit codes. In one audited project, review of 30 sped-up files found one
  reproducible flake and three weakened checks.

## Retries

- **Diagnostic retries** (re-running to learn) keep every attempt and never change the
  first result.
- **Gate retries** (a framework retry that can turn a check green) have an explicit cap,
  report every attempt, and are not used for unit tests. A retry pass is recorded as a
  flaky signal for that test.
- Workflow re-runs count against `maxAttempts` in the gate policy; beyond it the gate
  reports incomplete verification.
- A diagnostic rerun of a few failed files (one project reruns up to 20 files once, at
  two workers) finds intermittent tests, and the first failure still blocks. Keep a test
  that proves a passing rerun cannot turn the gate green: one gate let it.

## Failures under load

On a shared machine, treat a failure under overload as a load suspect, not a verdict, until
it fails again on a quiet machine.

- Record strain with every failure, measured during the run: load per core above about 2
  or memory pressure, beyond what the run's own workers explain. Strain asserted
  afterwards does not count.
- Give gate lanes a per-test limit that tolerates load (one project: 30 s in gate lanes,
  10 s elsewhere). A test that fails at that limit is too slow, not unlucky.
- A deciding run that failed only on timeouts, with recorded strain, may run once more:
  a complete fresh run of the same candidate, never a rerun of the failed files, after
  the machine quiets (one landing queue waits up to 30 minutes for no waiters and no
  strain). If the wait ends without a quiet machine, the failure stands. A pass may land;
  a second failure blocks. Tests matching the policy's `critical` patterns never get this
  retry. The first failure stays in the intermittent ledger.
- Keep the intermittent ledger visible: in one project ten test files were rerun three or
  more times in two weeks. A file that keeps appearing is a defect to fix, not load.

## Quarantine: the test keeps running, its failure stops blocking

The file is optional: without `ci/quarantine.json` nothing is quarantined and every
failure blocks. Entry requires, in that file:

| Field | Meaning |
|---|---|
| `test` | the exact report id (`classname::name`) |
| `check` | the policy check it belongs to |
| `owner` | who fixes it |
| `issue` | the tracking issue |
| `reason` | evidence summary: rate, conditions |
| `riskApproval` | who accepted the coverage risk |
| `entered`, `review` | dates; the review date is a deadline, not a renewal |

`reports.mjs` enforces it:

- Only listed test assertions become nonblocking. Setup, discovery, missing reports and
  a failing command without a reported failure still fail.
- Tests matching the policy's `critical` patterns (auth, billing, data loss, security)
  cannot be quarantined; a consistently failing test is broken, not flaky, and is
  fixed or reverted.
- After the review date the check fails with the entry named. The owner restores the
  test to blocking or renews the entry through review. Nothing deletes the test;
  removing obsolete coverage is a separate reviewed change.
- In the merge step, entries that match no reported test are listed so they can be
  removed in a reviewed change.

Keep the list short. Include its size and the oldest entry date in audits; a growing
list is a finding.
