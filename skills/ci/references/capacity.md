# Capacity: shared machines, duplicate checks and overflow

For checks that share one machine (several agents, checkouts or tabs on one computer) and
for deciding when work should leave it for a rented runner. What counts as passed stays
in [local-gates.md](local-gates.md); nothing here may change a verdict. These rules decide
which check runs, when, and where.

## Measure the tail and the waste first

A median hides the problem. Report per profile and caller:

- **Waits:** median, slowest tenth and worst, and what held the machine during each long
  wait (kind of work, checkout, workers, duration).
- **Minutes by outcome:** passed, failed and stopped (superseded, yielded, deadline,
  killed), and how many runs each candidate took.
- **Load:** at the start and end of each run, and how much slower runs got under it.

In one audited project (seven days to 2026-12-14) the median wait for a branch check was
under a second, the slowest tenth waited over 8m 53s, and nine waits over ten minutes
were two-thirds of all waiting. Five of them fell in one evening at load 84 to 140 on 15
cores, when checks that usually took 3.8 minutes ran 35 to 46 minutes and were then
stopped. One pull request's 28 checks used 406 minutes: stopped runs took 65% of them, 10
runs failed, and the 5 passes took 13 minutes. Cut stopped, duplicate and overloaded work
before buying capacity.

## One budget for heavy work

- **Size gate slots from performance cores and measured timeouts.** On a 15-core machine
  with 5 performance cores, a fast check timed out 14% of the time alone, 37% beside one
  other gate and 48% beside two (268 gates). That project settled on two complete-gate
  slots: performance cores divided by four, rounded up.
- **Give short feedback its own slots.** Typecheck, focused tests, builds and analyzers get
  small pools of their own (two each there), so a one-file test never waits behind a
  complete gate. Nested work reuses its parent's slot.
- **Route heavy tools through the slots.** Put a shim on the command name so a bare
  compiler call waits for a slot too. Six ungated 3 to 4 GB compiler runs once exhausted
  a 24 GB machine.
- **Count workers, not only slots.** Per-class slots still let a full suite, a branch check
  and a compiler overload the machine together. Record each holder's workers and admit
  heavy work only when the total fits one budget.
- **At severe load, admit one heavy run at a time.** Use peak load per core (strained above
  about 2) and the operating system's memory pressure and swap-in rate. Swap used is not
  a signal: one Mac showed normal pressure with 22 GB swapped out. A run that is alone
  keeps its workers.
- **Reserve for simultaneous starts.** Load averages lag. Two checks started 231 ms apart
  both saw a quiet machine, then swapped at 110 MB/s and hit their time limit. Count
  runs that are starting, not only measured load.
- **Reassess in place.** While waiting, re-read load and memory every few seconds without
  losing the waiter's place. Return to full capacity only after the newest run has shown
  its load (a minute there).
- **Serve waiters in arrival order.** Without order, polling let the newest check win and
  the oldest wait an hour or more. A waiter that stops refreshing its record loses its
  place.
- **Give freed workers back.** A run that started beside another kept one worker for its
  whole life: 328 of 2,252 test files in 30 minutes, at load 4 on 15 cores. When the
  neighbor finishes, the remaining tests get the free workers.

## One run per candidate

- **Share.** A second request with the same reuse key (tree, profile, gate revision,
  toolchain, install, environment class: [local-gates.md](local-gates.md#reusing-a-result-the-key))
  follows the run already queued or running and gets its verdict. A request from a
  sandboxed shell never joins or starts an unsandboxed check. Join before starting any
  speculative work for it.
- **Stop superseded work early,** including checks still queued: a commit already replaced
  when its turn comes never starts. Cancel hosted runs of a replaced branch head too, and
  release their reservation; a check of a landed commit is not replaced by a newer
  landing. In the audited project 154 checks ran on after their branch moved, for 871
  slot-minutes, 80% of them in checks less than halfway done.
- **Follow the newer head.** A readiness check of the branch head may move to a
  descendant, keeping only the passes the new commits cannot affect and its original
  deadline. The deciding gate never moves: it checks one exact candidate. A branch that
  gets commits faster than a check finishes must still let one check finish.
- **Release waiters a sibling satisfied.** When another run delivers the result a waiting
  check protects, the waiter stops without running anything.
- **Scope early stopping to the profile.** In iterative branch checks, stop the other
  lanes on a terminal failure once each passed test file is recorded as it finishes,
  freeing shared-machine slots (before that, 54 fast checks in one week ran a median
  9.4 more minutes after their static checks had already failed). In a high-overhead
  deciding gate where queue wait and setup make another round trip costly, letting
  already-running lanes finish reports every failure at once (like `fail-fast: false` on
  hosted shards). Do not turn static checks into a serial barrier ahead of expensive
  lanes on every passing run; run them in parallel (or while queued) and scope
  cancellation instead.

## Priority

- The landing queue's verification of an approved merge goes first.
- A check someone is waiting on comes before checks the queue starts by itself. Count
  background checks as arriving late (30 minutes in the audited project) so they use idle
  time, and let one yield once to an approved landing, keeping its passed files and its
  original deadline.
- When a foreground request joins a background run of the same tree, the run takes the
  foreground arrival time. Otherwise the person inherits the background delay, as one
  audit found.

## One deadline, recorded stop reasons

- **One deadline** covers queueing, setup, hosted work and the run. Following a newer head
  keeps it. In the audited project a deadline that reset on every branch update moved
  minute 60 to minute 115, and lane limits of 120 and 90 minutes could outlast the
  promised hour. Every inner limit fits inside the outer one.
- At the deadline, stop the lanes, wait for their child processes, exit with a distinct
  code (124) and publish nothing.
- **Record why a run stopped,** keeping the first reason: superseded, yielded, caller exited,
  deadline, broken setup, killed by a signal, stopped by a person. Decide from it: a
  person's stop never restarts, a superseded or yielded run resumes for the right head,
  broken setup is a failure every follower sees. A follower never silently restarts a run
  its owner stopped.
- Tell apart a check that failed, one killed from outside (exit 128 + signal) and one that
  could not start for lack of room. Only the first is a test failure; none is a pass.
- Stop a lane that has been silent and idle (log not growing, under 1% of a core) for a
  few minutes instead of letting it hold its slot to the limit. A stopped gate starts no
  new lane.
- **Watch the install during the run.** Note each dependency's entry files at the start and
  stop with a setup failure if any disappear. Check what a package exposes, not only its
  main file: 12 of 168 dependencies there exposed only `exports`.
- Give each verification checkout a unique path and Git registration (two checkouts both
  named `source` shared one, and cleaning one deleted the other's), and keep long-lived
  snapshots out of folders the operating system sweeps (macOS cleaned its temporary
  folder under running checks).

## Static checks: answer early, never twice

- **Remember a static failure for its tree** for a few hours, with a way to force a rerun.
  In 14 days, 23 reruns of an identical tree after a static failure all failed again.
- **Run the most common failure at commit time.** Size, complexity and layering limits were
  in 64 of 104 static failures of one queue's own checks over 14 days; a commit hook
  replays that check on the staged files in about 3 s.
- **Static checks while waiting** may run when a replay of real waits shows they pay. There,
  617 fast-check runs over two weeks (counted in awake time; the wall clock included 10.4
  hours of sleep) held 73 static failures that would be answered while waiting: time to
  those answers fell from 18.9 h to 2.5 h and 7.3 slot-hours were freed. It kept one such
  run per machine, a few starts per check and none under memory pressure; a failure ends
  the wait before the check takes a slot, a pass stands in for the static lane, and a
  slot that arrives mid-run waits for it. The replay is an upper bound, and a passing
  check gets no faster.
- Running a complete gate's whole static bundle beside another running gate stayed off: it
  was not memory-bounded and nothing showed the running gate stayed healthy beside it.
  Reopen with a paired trial on the same workload.

## Overflow to rented runners

When the local forecast is long, a check's portable work can run on a rented runner.

- **Trigger on forecast completion, not raw wait:** time already waited, or typical run time
  times the queue ahead divided by slots, plus the slowdown the run will suffer on a
  loaded machine. One check waited 8.6 minutes and then ran on one worker, so a
  ten-minute wait rule would not have moved it. The rented path must beat the forecast
  including runner start and setup (about a minute there), so a two-minute fast check
  never overflows.
- **Move portable work only:** static checks, typechecks and tests that behave the same on
  the runner's platform. Platform-specific tests (native modules, the desktop runtime)
  stay on the machine that ships them, as do the deciding landing gate, release
  qualification and anything that needs private data.
- **Eligibility:** a candidate the runner can fetch (pushed) on an unchanged base, once per
  request, with the workflow and scripts taken from the default branch. Other requests
  for the same tree follow the hosted run, which releases its local queue place.
- **Evidence:** a hosted failure stays a failure. A missing, partial or uncertain hosted
  result falls back to local checks; it is never a pass. Hosted results carry their
  environment class, never enter local caches, and cover only that head and base.
- **Spend:** each dispatch reserves its worst case and passes admission before a runner
  starts; a refusal means local checks
  ([runners-budget.md](runners-budget.md#budgets-make-them-executable)).
- **Shadow before switch-on.** With the switch off, record the forecast, eligibility and
  whether it would have dispatched next to the real wait. Switch on when the hosted path
  plus the local follow-up finishes well under the threshold with the same selected tests
  and no extra skips; when forecasts over the threshold were followed by real waits over
  it at least three times in four over a week; and when the runner's platform agreed with
  the local one on the first attempt for ten consecutive landed commits, a rerun counting
  as a disagreement.
- **Reachable from the normal flow.** Test the path end to end as people use it. There,
  overflow accepted only pushed commits while the instructions said to check before
  pushing, so it could never fire.
- **Rollback** is one switch: let owned runs finish or stop them, and keep what they found.

Measured once in the audited project (2026-12-14, one commit, one burst): an 8-vCPU
rented runner started in 11 s and ran static checks, typechecks and the same 188 portable
test files in 2m 39s, against 10m 36s waiting and 5m 36s running on the 15-core laptop,
where a timing test then failed under load. With the native tests added on the laptop the
hosted path took about 4 minutes against 16. A 2-vCPU runner had run the same work 3.4
times slower than the laptop, so size the runner before judging the idea. The first two
hosted runs found two Linux-only defects in the check itself, and platform agreement stood
at five of ten, so overflow stayed off.

## Show the wait

- Show each stage and why it waits, for example "Waiting for this machine · 2m 12s · full
  test suite in another checkout". Show an estimate only with history behind it.
- Print a heartbeat during long waits and report elapsed time including the queue; "ran in
  3 minutes" after a 20-minute wait misleads.
- Agents run long gates in the background with no shorter time limit, never start a second
  one for the same tree, and never pipe one through `tail` or `grep`: buffering hides which
  gate holds the lock. Stop a gate with its own stop command, never by process name, which
  stops every checkout's gates.
