# Runners, caches and budget

## Keep the runner that works

Default to the project's existing compatible runner. For a new GitHub project, use
GitHub-hosted runners (`ubuntu-24.04`, `ubuntu-24.04-arm`, `windows-2025`, `macos-15`;
check current labels). Change runner only with evidence: current price, eligibility,
compatibility, trust boundary, queue time and the measured workload.

## Choosing where CI runs

Stay on the simplest tier that meets the project's evidence, speed and budget:

1. **Minimal hosted CI first.** Public repositories get standard GitHub-hosted runners
   free. Private repositories include monthly compute ($12 Free, $18 Pro/Team, $300
   Enterprise Cloud) — enough for 2,000 to 3,600 minutes of standard Linux a month. Keep
   small suites in one job so whole-minute rounding and repeated installs do not multiply
   spend ([github-actions.md](github-actions.md#start-with-one-job-add-the-gate-when-it-pays)).
2. **Optimize hosted CI before leaving it.** Collapse sub-minute jobs, cancel superseded
   PR runs (`cancel-in-progress: true`), avoid triggering both `push` and `pull_request`
   on feature branches, move portable checks off macOS onto Linux (`ubuntu-24.04-arm` is
   17% cheaper than x64 on standard runners and ~35% cheaper on larger ones where native
   dependencies allow), run tiny coordination jobs on `ubuntu-slim` ($0.002/min), cache
   dependencies, handle draft pushes, and enforce `timeout-minutes` and spending limits.
   Where many short jobs make whole-minute rounding expensive or bigger CPUs cut wall
   time, compare hosted alternatives (per-second runners, cloud-account runners or faster
   per-minute runners) on the same workload before maintaining infrastructure.
3. **Dedicated self-hosted runners or a custom local gate only when measured savings
   justify upkeep:**
   - **Dedicated self-hosted runner:** use an isolated, ephemeral, always-on machine
     matching the target OS (typically Linux) — not a developer's personal laptop. A
     persistent runner on a laptop exposes host credentials and files to workflow and
     install scripts, contends uncoordinated with local agent runs, leaks state across
     jobs, breaks Linux/Docker workflows on macOS, and stalls merges when the machine
     sleeps. GitHub also postponed its announced $0.002/min self-hosted control-plane
     charge in December 2025 to re-evaluate, so check live billing before betting on $0
     long-term.
   - **Custom local gate and landing queue:** justify only when trusted authors already
     run high-frequency overlapping checks on a shared local machine and measured hosted
     spend or wait time outweighs maintenance. In one audited project, its local gate and
     landing queue accumulated 49 failure classes and 331 reports in a month (7 still
     recurring after fixes).

## What hosted minutes buy

Spend hosted or rented minutes where they buy evidence the local machine cannot give:

| Buys | Typical check |
|---|---|
| Another platform | Linux when people work on macOS; Windows |
| A clean environment | the oldest supported runtime; no local caches or stray files |
| Independence | forks and outside contributors; a required check no laptop can fake |
| Capacity in a burst | overflow from a saturated machine ([capacity.md](capacity.md#overflow-to-rented-runners)) |
| Release qualification | the full set on the release candidate |

A hosted run that repeats a local result for the same tree, platform and toolchain buys
nothing. In one audited project (December 2026) hosted runs were limited to release
qualification, deploy builds, a Linux check after each landing and an on-request Linux
check. Every workflow was dispatch-only, and the local gate published the required status
for the exact head it verified. That fits only where minutes are billed, every author is
trusted (one owner and their agents) and a local gate already keeps receipts. Standard
runners are free in public repositories, and anyone with write access can set a commit
status, so a project with free minutes or outside contributors keeps a hosted required
gate ([github-actions.md](github-actions.md#a-required-status-from-a-local-gate)).

## Comparing a runner change (Blacksmith, Depot, Namespace, larger GitHub runners)

1. **Measure the current workload** with `scripts/ci_health.mjs`: queue p90, job
   duration per cohort, summed minutes by runner class, re-run share.
2. **Check eligibility, billing granularity and access now**, not from memory. GitHub-hosted
   runners and Blacksmith round each job up to the nearest whole minute; some hosted
   alternatives bill per second (for example Depot, read 2026-12-16) or charge a flat
   license on top of your own cloud account's per-second EC2 rates (for example RunsOn).
   Blacksmith's docs (read 2026-10-30) describe labels such as
   `blacksmith-2vcpu-ubuntu-2404`, `blacksmith-2vcpu-ubuntu-2404-arm`,
   `blacksmith-2vcpu-windows-2025` (public beta) and `blacksmith-6vcpu-macos-15`; a
   GitHub App that must be installed on **every** repository using its labels (otherwise
   jobs queue); 3,000 free x64 2-vCPU minutes a month per organization, with ARM at
   0.625×, Windows at 2× and macOS 6-vCPU at 20× the x64 2-vCPU rate; no concurrency
   limit. The docs still claim "exactly half the cost of GitHub's per minute", which
   predates GitHub's January 2026 price cut (up to 39% off); its pricing page is
   client-rendered, so read the live price in a browser before any cost claim. One
   project's policy (2026-12) priced Blacksmith at $0.004 per 2-vCPU minute (two-thirds
   of GitHub's $0.006 Linux 2-core rate, not half). At 20× that base rate (~$0.08/min,
   confirm live), Blacksmith's 6-vCPU macOS runner costs *more* per minute than GitHub's
   3/4-core macOS ($0.062/min) though less than GitHub's 5-core M2 Pro `macos_xl`
   ($0.102/min): short or I/O-bound macOS jobs cost more there, while CPU-bound builds
   need a timed per-run comparison. Earlier reports say it supports organizations only,
   not personal repositories; confirm before recommending it to a personal repo.
3. **Compare on a comparable workload**: same commit, same jobs, cold and warm cache,
   at least 30 completed runs per cohort before claiming a p90 change. Vendor
   benchmarks and sponsored case studies are not your numbers.
4. **Check compatibility**: architecture changes (x64 → ARM) need native dependencies,
   Docker images and cache keys revalidated; Windows on Blacksmith lacks Linux Docker
   containers and the full Visual Studio IDE (per its docs).
5. **Report latency and total cost together.** Faster runners that cost more per
   minute can still save money; parallelism that cuts latency usually adds minutes.
   Runner size changes the answer: in one project a 2-vCPU runner ran a check 3.4 times
   slower than the developers' laptop while an 8-vCPU one beat it
   ([capacity.md](capacity.md#overflow-to-rented-runners)).

An audit or a question never installs an app, changes labels, connects billing or
starts a trial. Those need authority naming that account and spend. For a migration,
put the label behind a repository variable (`runs-on: ${{ vars.CI_RUNNER ||
'ubuntu-24.04' }}`) so rollback is one setting, and keep a job on the old runner until
the comparison is done.

Persistent self-hosted runners must not run untrusted fork code (see
[security.md](security.md)).

## Caches

- Key dependency caches on OS, architecture, toolchain version and the lockfile hash:
  `${{ runner.os }}-${{ runner.arch }}-node22-${{ hashFiles('package-lock.json') }}`.
  Prefer the setup action's built-in cache (`actions/setup-node` `cache: npm`).
- Build caches (Turborepo, Nx, Bazel, compiler caches) also key on source and build
  configuration, and on trust: a cache written by an untrusted PR must not feed a
  release build. GitHub scopes caches by branch; restore-keys only fall back within
  that scope and the default branch.
- A cache hit is a speed fact, never release evidence. Release artifacts are immutable
  and bound to a gate result (see [delivery.md](delivery.md)).
- GitHub's cache limit is 10 GB per repository (read 2026-10-30); eviction is
  least-recently-used, so many large keys thrash.

## Cost

**GitHub rounds every job up to the nearest whole minute.** Six 20-second jobs cost
6 billed minutes (3× their raw runtime), plus six checkouts and installs. Do not split a
workflow into sub-minute jobs unless isolation, platform or measured wall-time savings
outweigh the rounding floor and repeated setup.

GitHub-hosted runner rates read 2026-12-16 from GitHub's billing reference:

| Runner | Tier | USD/min |
|---|---|---|
| Linux 1-core x64 (`ubuntu-slim`, 15-min cap, no Docker) | standard | 0.002 |
| Linux 2-core arm64 (`ubuntu-24.04-arm`) | standard | 0.005 |
| Linux 2-core x64 (`ubuntu-24.04`) | standard | 0.006 |
| Windows 2-core (x64 or arm64) | standard | 0.010 |
| macOS 3/4-core (M1 or Intel) | standard | 0.062 |
| Linux 4-core arm64 / 8-core arm64 | larger | 0.008 / 0.014 |
| Linux 4-core x64 / 8-core x64 | larger | 0.012 / 0.022 |
| macOS 12-core (`macos_l`) / 5-core M2 Pro (`macos_xl`) | larger | 0.077 / 0.102 |

Included compute each month: Free and Free-for-orgs $12, Pro and Team $18, Enterprise
Cloud $300. Standard runners are free in public repositories; **larger runners are
available only on GitHub Team and Enterprise Cloud organizations and are billed even on
public repositories.** Failed jobs, cancelled jobs that started, and re-runs are billed.
Re-read the page before quoting numbers.

Price billed (rounded) minutes, not raw wall time, and check their unit. Larger runners
bill at a multiple of a base rate, setup included. One vendor's usage report counted
minutes per vCPU, so a 17m 48s job on 2 vCPU showed 36 "billable minutes" against a price
list in 2-vCPU minutes; read both in the same unit before quoting cost.

An estimate names: source and date of rates, repository visibility and plan, runner
classes, whole-minute rounding, matrix size, retries/re-runs, how many events run per
change (PR + merge group + push is three), setup minutes, artifact and cache storage.
Pass a rates file to the collector for a list-price estimate:

```json
{ "source": "https://docs.github.com/en/billing/reference/actions-runner-pricing",
  "date": "2026-12-16", "currency": "USD",
  "perMinute": { "linux-slim": 0.002, "linux-arm": 0.005, "linux": 0.006, "windows": 0.010, "macos": 0.062 } }
```

The result is list price, not a bill: it excludes included allowance and anything the
rates file does not price.

## A platform check after landing

When the deciding gate runs on one platform, check the others once per landing instead of
on every push. That moves a platform check past the merge, so it is the recorded
exception rule 5 asks for: write down which platforms no longer block a merge, keep them
blocking release, and measure what they catch.

- Dispatch it after the landing, only when code, tests, dependencies or workflows changed.
- It never delays or undoes the landing. A newer dispatch may replace a pending one.
- A failure pauses later landings that do not touch the failing files or their imports,
  admits a repair that does, and is waived only by a person.
- A release may reuse the nearest passing landing check (searched a few first-parent
  commits back) only when the release candidate has its own full result on the main
  platform and every change since that check is documentation no test or build reads, or
  a version-only bump. The check must have passed within its attempt cap with every job
  green; a running or failed nearest check means the full run. This is the one place a
  platform result covers a nearby tree, so the release record says so.

Measure what it catches and costs. In one audited project 10 of 22 such Linux runs over
about a week failed: five on macOS-versus-Linux differences (`cp -c`, no Git identity, a
tool on `PATH`), three on a runtime major version the laptops did not run, one on
infrastructure and one flaky test. Fix cheap parity gaps first — running the oldest
supported runtime locally removes the version class without a paid run, and checking
OS-sensitive changes in a local Linux container (below) catches platform differences at
zero hosted cost. Move affected platform tests back before merge only when genuine
platform regressions keep escaping *after* parity is fixed (moving a noisy check
pre-merge multiplies paid runs across every PR push without covering the merged tree).
Running its two suites side by side on one 8-vCPU runner with a short timeout took the
check from about 17 to 5.5 minutes.

## Reproduce a hosted failure before paying again

Before dispatching another paid run to test a fix, run the failing job's commands in a
local container that matches the runner's image and runtime. In one project three
dispatches in a row each found one more Linux failure; a script that runs the job's suites
in a clean container now checks a fix first.

## Budgets: make them executable

Where minutes are billed (private repositories, larger or rented runners). Public
repositories on standard runners need timeouts and attempt caps, not this machinery.

| Layer | What it does | Enforced by |
|---|---|---|
| Static ceiling | each paid workflow's worst case (jobs × matrix × `timeout-minutes` × rate) fits its reservation; no automatic trigger, missing timeout, extra attempt or long retention beyond policy | a repository check the gate runs when workflows change |
| Admission | before a paid runner starts, read month-to-date spend and refuse when the run's worst case would cross the limit; concurrency groups and local locks bound parallel runs | the local dispatcher, or a first job on a standard runner that the paid job `needs:`; a check inside the paid job is only a backstop, since its runner has already started |
| Spend limit | monthly cap and alert | the provider's billing settings (GitHub budgets, vendor dashboard), with an owner |

- A budget file alone is advisory. With the static check in the gate and admission before
  each paid job it holds for those workflows, but only the provider's limit is a hard
  stop: anyone with write access can dispatch a branch's copy of a workflow without its
  admission step ([github-actions.md](github-actions.md#dispatch-only-paid-workflows)).
  Say which layers exist, for example "monthly budget: admission enforced, no provider
  cap", and read provider settings back before calling a cap set. Where minutes are
  billed, an unset provider limit is a finding.
- Reserve before running: count queued and running runs at their reservation. Otherwise two
  dispatches seconds apart both pass admission.
- Keep billing credentials out of runners. A job can price its repository's own run and job
  history with its own token; allow for the provider's billing lag (a day).
- Budget by money, not by run count. A rule of two dispatches a day once held a release for
  8 hours 10 minutes waiting for midnight after a 7-minute fix.
- When admission refuses, stop before creating the run, name the used, reserved and limit
  amounts, and fall back to local checks or wait. Never raise the limit to retry.
- Keep a reserve for releases. In the audited project routine checks stopped at $17 of a
  $19 monthly ceiling.
- Before editing workflows, dependencies or release steps, run the cost check and state the
  change in worst-case cost.

When required work exceeds the allowance: cut waste first (cancel superseded PR runs,
avoid duplicate events, cache, right-size runners, move portable jobs off macOS), defer
optional work to nightly, then present the funding or authority choice. Never shrink
the required gate to fit the budget without a decision from whoever owns that risk.
