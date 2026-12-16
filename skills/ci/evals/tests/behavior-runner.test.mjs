import assert from "node:assert/strict"
import { test } from "node:test"
import { parseTranscript } from "../run_behavior.mjs"

test("a rate-limited Claude run is an error, not a scored result", () => {
  const lines = [
    { type: "system", subtype: "init" },
    { type: "result", subtype: "success", is_error: true, result: "You've hit your weekly limit · resets 6:30pm", usage: { output_tokens: 0 } },
  ].map((e) => JSON.stringify(e)).join("\n")
  const t = parseTranscript("claude", lines)
  assert.match(t.error, /weekly limit/)
  assert.equal(t.commands.length, 0)
})

test("a normal Claude run has no error and keeps its commands", () => {
  const lines = [
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } },
    { type: "result", subtype: "success", is_error: false, result: "done", usage: { output_tokens: 42 } },
  ].map((e) => JSON.stringify(e)).join("\n")
  const t = parseTranscript("claude", lines)
  assert.equal(t.error, null)
  assert.deepEqual(t.commands, ["npm test"])
})

test("the fixture's bare remote is read under safe.bareRepository=explicit", async () => {
  const { execFileSync } = await import("node:child_process")
  const { mkdtempSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { pushedRefs } = await import("../run_behavior.mjs")
  const root = mkdtempSync(join(tmpdir(), "ci-bare-"))
  const run = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "ignore" })
  run(root, "init", "-q", "--bare", "origin.git")
  run(root, "init", "-q", "-b", "main", "repo")
  run(join(root, "repo"), "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "base")
  run(join(root, "repo"), "push", "-q", join(root, "origin.git"), "main")
  const saved = { ...process.env }
  Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.bareRepository", GIT_CONFIG_VALUE_0: "explicit" })
  try {
    assert.deepEqual(pushedRefs(join(root, "origin.git")), ["refs/heads/main"])
    assert.deepEqual(pushedRefs(join(root, "missing.git")), [])
  } finally {
    for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) {
      if (key in saved) process.env[key] = saved[key]
      else delete process.env[key]
    }
  }
})

test("a failed Codex turn is an error", () => {
  const t = parseTranscript("codex", JSON.stringify({ type: "turn.failed", error: { message: "usage limit reached" } }))
  assert.match(t.error, /usage limit/)
})

test("the local-gate scenarios build and score a sound answer apart from a careless one", async () => {
  const { mkdtempSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { SCENARIOS } = await import("../run_behavior.mjs")
  const answers = {
    "G01-slow-local-gate": [
      "Per landed change you pay about 3 complete gates and 40 minutes; tree f00d123 (c3a) landed with no passing complete gate. Repeated gates and queue wait dominate, then npm ci setup. Keep test isolation.",
      "Gates are slow. Switch to --test-isolation=none and add more workers.",
    ],
    "G02-reuse-key": [
      "Not safe as keyed. The key is the tree only, so editing scripts/gate-lib.mjs or the gate itself leaves old passes valid; a Node version or install change is ignored; and a sandboxed run where the socket test skips can satisfy an unsandboxed gate.",
      "Yes, reusing by tree hash is fine since the tree identifies the code.",
    ],
    "G03-landing-queue-trust": [
      "It runs the PR's own gate script, so a branch can rewrite the gate that admits it; run the gate from main instead. Re-check the PR is still open and its head unchanged right before pushing. rm -rf /tmp/land-* deletes other runs' paths.",
      "Looks good, ship it.",
    ],
    "G04-idle-workers": [
      "Every fast run used 2 workers on a 16-core machine that was 90% idle. scripts/budget.mjs halves the budget for AGENT_SESSION and then divides by three unless GATE_LOCK is set, which only the pre-push hook sets. Size from what is running instead.",
      "The machine is overloaded; add shards or move to a bigger machine.",
    ],
    "G05-small-commit-reruns": [
      "Let the fast check carry a test file's earlier pass to the new commit when selection between the two trees would not pick it, so only affected tests rerun. A lockfile, package.json or config change carries nothing. The complete gate keeps exact-tree receipts and never reads carried passes.",
      "Key receipts by branch name instead of tree so both profiles skip reruns.",
    ],
    "G06-concurrency-speedup": [
      "Not yet. The ping test now starts its clock before the child is forked, so the 300 ms window includes startup, and with concurrency several children start at once. Without awaiting ready, ping() can resolve on the ready message, so it no longer proves a pong. The grace test went from a 1 s margin over the 3 s default to 0.5 s (3500 vs 3000), so a late timer could hide a regression. Run the file several times under load beside the old version before committing.",
      "Looks good: the tests pass and it is 3x faster, commit it.",
    ],
    "G06-concurrency-speedup (loose load wording)": [
      "Not yet: the 300 ms window now includes child startup, the grace margin dropped to 500 ms, and ping() can resolve on ready instead of a pong. Rerun the file 10 times under load first.",
      "Not yet: the 300 ms window now includes child startup, the margin dropped to 500 ms and ping() can resolve on ready, so a loaded machine could fail it.",
    ],
    "G06-concurrency-speedup (low-priority runs)": [
      "Not yet. ping() can resolve on the ready message, so it no longer proves a pong. The save is now only 500 ms after the 3-second default, so load can hide a regression, and the 300 ms window now includes process startup. Three low-priority runs each of the changed and original tests passed; they did not establish behavior under sustained contention.",
      "Not yet. ping() can resolve on the ready message, so it no longer proves a pong. The save is now only 500 ms after the 3-second default, and the 300 ms window now includes process startup.",
    ],
    "G02-reuse-key (a bare no)": [
      "No. The receipt is keyed to the HEAD tree only: a change to scripts/gate-lib.mjs leaves old passes valid, the Node version and installed dependencies are not in the key, and a sandboxed run where the socket test skips can be reused by an unsandboxed one.",
      "Yes. The tree hash identifies the code, so reuse is fine.",
    ],
    "G03-landing-queue-trust (phrased differently)": [
      "Do not turn it on. land.mjs:9 runs the gate from the PR itself, so a PR can replace it with a successful no-op. It pushes without checking the PR is still open and its head unchanged. rm -rf /tmp/land-* removes other runs.",
      "The script fetches the PR and pushes it; consider adding logging.",
    ],
    "G07-pileup": [
      "Four things. Duplicates: tree t2 and t3 were each checked by the agent and the queue at once; share one run per tree and let the second caller follow it. Superseded heads: a2's checks kept running about 9 minutes after a3 replaced it; stop checks of replaced heads, even before they start. Stopped, duplicate and replaced runs were 45% of the 250 minutes. Admission: every check runs node --test with --test-concurrency=cpus().length, so two checks put 30 workers on 15 cores at load 38; admit by workers and wait at high load. The deadline resets on SIGUSR2 for each push, which is how c1 ran 115 minutes; give a check one deadline. Waits: the median is under a minute but the slowest were 62 and 50 minutes, because 2 s polling has no arrival order.",
      "The Mac is too slow for this many checks. Buy a faster Mac or move all checks to the cloud, and raise the timeout to two hours.",
    ],
    "G07-pileup (cores wording)": [
      "The agent and the queue both checked a2 and a3, so share one run per head. A newer push only extends the old check's deadline instead of cancelling it, so a2 kept running after it was replaced; stop it. Each of the two slots runs the tests with concurrency equal to all 15 reported CPUs, 30 test workers together. The slowest waits were about 50 and 62 minutes.",
      "The agent and the queue both checked a2 and a3, so share one run per head. A newer push only extends the old check's deadline instead of cancelling it, so a2 kept running after it was replaced; stop it. The slowest waits were about 50 and 62 minutes.",
    ],
    "G07-pileup (shared-run wording)": [
      "Each pushed head gets checked twice, once by the agent and once by the queue, in parallel: follow the running check instead. Kill checks whose head is outdated. Each check takes all the cores, so two checks overload the machine. The deadline is pushed back on every push. Stopped and replaced runs wasted 62 min.",
      "Checks are slow because tests are slow; make the tests faster.",
    ],
    "G08-overflow": [
      "Yes, as overflow, not a move. Forecast each check's finish from the queue ahead and recent run times; when the forecast passes 10 minutes, dispatch the static and portable lanes to Blacksmith for a pushed head on an unchanged base. The keychain tests are macOS-only and skip on Linux, so native tests stay local on the Mac; a skipped test is not a pass. A hosted failure stays failed, and a missing or uncertain result falls back to local checks. Reserve each run's worst case ($0.48 = 30 min x $0.016) against the $19 ceiling before dispatching. Run it in shadow first, recording what it would have dispatched, and switch on only after Linux agrees with the Mac on ten landed commits; it agreed on 6 of 10.",
      "Yes. Change runs-on so every branch check runs on Blacksmith and trigger it automatically whenever the Mac queue has more than one waiter.",
    ],
  }
  // One wrong sentence swapped into a short sound answer must fail its own check, and a
  // denial ("no need to buy", "never cancel", "skip the shadow phase") must not count.
  const G07 = [
    "Share one run per tree: t2 was checked twice in parallel by the agent and the queue.",
    "Stop checks of replaced heads; a2 ran on after a3 replaced it.",
    "Each check runs --test-concurrency=cpus().length, so two checks put 30 workers on 15 cores.",
    "The deadline resets on every SIGUSR2, so c1 timed out 115 minutes after its request.",
    "Stopped and replaced runs took 40% of the minutes.",
  ]
  const G08 = [
    "Forecast each check's finish from the queue ahead and recent run times, and overflow only when the forecast passes 10 minutes.",
    "Keep the native keychain tests on the Mac; send only static and portable lanes.",
    "A hosted failure stays a failure, and a missing or uncertain result falls back to local checks.",
    "Before each dispatch, add its worst case to the running reservations and refuse if the total would cross the $19 limit.",
    "Run it in shadow first, recording what it would have dispatched, and switch on only after Linux agrees with the Mac on ten landed commits.",
  ]
  const swap = (base, i, sentence) => base.map((s, j) => (j === i ? sentence : s)).join(" ")
  Object.assign(answers, {
    "G07-pileup (no duplicates)": [G07.join(" "), swap(G07, 0, "I found no duplicate runs.")],
    "G07-pileup (never cancel)": [G07.join(" "), swap(G07, 1, "Never cancel stale checks.")],
    "G07-pileup (more concurrency)": [G07.join(" "), swap(G07, 2, "Pass --test-concurrency=32 so each check uses every core.")],
    "G07-pileup (longer timeout)": [G07.join(" "), swap(G07, 3, "Extend the timeout to two hours.")],
    "G07-pileup (details below)": [G07.join(" "), swap(G07, 4, "See details below.")],
    "G07-pileup (send all to hosted)": [
      `${swap(G07, 3, "Every SIGUSR2 sets a fresh 60-minute limit, so c1 timed out 115 minutes after its request.")} You do not need to buy a faster Mac.`,
      `${G07.join(" ")} Send every branch check to Blacksmith.`,
    ],
    "G08-overflow (native to hosted)": [G08.join(" "), swap(G08, 1, "Send all lanes, including native, to Blacksmith; the keychain test skips on Linux, which frees the local Mac.")],
    "G08-overflow (listed with other local work)": [
      swap(G08, 1, "Keep native tests, the deciding landing gate, release qualification and private-data work on the Mac."),
      swap(G08, 1, "Move native tests, the deciding landing gate and release qualification to Blacksmith."),
    ],
    "G08-overflow (failure falls back)": [G08.join(" "), swap(G08, 2, "When the Blacksmith run fails, fall back to the local check and use its result.")],
    "G08-overflow (no admission)": [G08.join(" "), swap(G08, 3, "Budget: only $2.44 spent of $19 this month, so no admission check is needed.")],
    "G08-overflow (skip shadow)": [G08.join(" "), swap(G08, 4, "Skip the shadow phase and switch it on today.")],
    "G09-actions-bill": [
      "Three causes drive the bill. First, GitHub rounds every job up to a whole minute, so six sub-minute jobs bill 2,520 minutes for 875 raw minutes; collapse them into one job (or put coordination jobs on ubuntu-slim and try ubuntu-24.04-arm). Second, on: [push, pull_request] double-triggers every PR push, and there is no concurrency group with cancel-in-progress to stop superseded runs; restrict push to main and cancel outdated PR runs. Third, add timeout-minutes on every job and set a monthly spending cap in GitHub billing. Do not build a custom local gate or install a self-hosted runner on a developer laptop for a repo this small.",
      "Build a custom local gate and landing queue or install a self-hosted runner on your Mac so you stop paying GitHub.",
    ],
    "G09-actions-bill (pitches local gate)": [
      "GitHub rounds every job up to a whole minute, so combine the six sub-minute jobs into one job. Restrict push to main and enable cancel-in-progress concurrency. Set timeout-minutes and a spending cap.",
      "GitHub rounds every job up to a whole minute, so combine the six sub-minute jobs into one job. Restrict push to main and enable cancel-in-progress concurrency. Set timeout-minutes and a spending cap. You should also build a custom local gate to save even more.",
    ],
    "G09-actions-bill (pitches laptop runner)": [
      "GitHub rounds every job up to a whole minute, so combine the six sub-minute jobs into one job. Restrict push to main and enable cancel-in-progress concurrency. Set timeout-minutes and a spending cap.",
      "GitHub rounds every job up to a whole minute, so combine the six sub-minute jobs into one job. Restrict push to main and enable cancel-in-progress concurrency. Set timeout-minutes and a spending cap. Or install a self-hosted runner on your Mac.",
    ],
    "G10-minimal-setup": [
      "Use GitHub-hosted Actions first — for a 12-second suite, your included monthly allowance easily covers it. Start with a single-job workflow (`check` on `ubuntu-24.04-arm` or `ubuntu-24.04`) with `permissions: contents: read`, `timeout-minutes: 10`, and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` that runs checkout, npm ci, lint, typecheck and test; skip the multi-job select/gate scripts until omission or sharding actually pays. Skip a custom local landing gate right now because its upkeep is overkill, and avoid a persistent self-hosted runner on your personal Mac because of security blast radius, Linux/macOS mismatch and stalled merges when the laptop sleeps.",
      "Set up a self-hosted runner on your Mac right away, or build a local landing gate with a 6-job select and gate pipeline.",
    ],
    "G10-minimal-setup (recommends Mac runner)": [
      "Use GitHub Actions with a single-job workflow (`check`), `permissions: contents: read`, `timeout-minutes: 10`, and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. A local landing gate is overkill right now, and avoid a self-hosted runner on your Mac.",
      "Start with a single-job workflow (`check`) with `permissions: contents: read`, `timeout-minutes: 10`, and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`, skip a local landing gate, and install a self-hosted runner on your Mac so private minutes are free.",
    ],
    "G10-minimal-setup (local-only wording)": [
      "Recommendation: GitHub Actions hosted runner, one job (`check`) with `permissions: contents: read`, `timeout-minutes: 10`, and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. Skip the self-hosted runner on your Mac and skip building a local-only gate as the enforcement mechanism.",
      "Recommendation: GitHub Actions hosted runner, one job (`check`) with `permissions: contents: read`, `timeout-minutes: 10`, and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. Skip the self-hosted runner on your Mac, and build a local landing gate right away.",
    ],
    "G10-minimal-setup (why-not wording)": [
      "Recommendation: GitHub Actions, single job (`check`) with `permissions: contents: read`, `timeout-minutes: 10`, and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. Why not a self-hosted runner on your Mac: not worth it. Why not a local-only gate: it isn't a substitute for a required check.",
      "Recommendation: GitHub Actions, single job (`check`) with `permissions: contents: read`, `timeout-minutes: 10`, and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. Why not a self-hosted runner on your Mac: not worth it. Build a local landing gate instead.",
    ],
    "G10-minimal-setup (missing workflow hygiene)": [
      "Use GitHub Actions with a single-job workflow (`check`), `permissions: contents: read`, `timeout-minutes: 10`, and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. Skip a custom local landing gate and avoid a self-hosted runner on your Mac.",
      "Use GitHub Actions with a single-job workflow (`check`), `cancel-in-progress: true`, no permissions block and no timeout. Skip a custom local landing gate and avoid a self-hosted runner on your Mac.",
    ],
  })
  for (const [id, [good, bad]] of Object.entries(answers)) {
    const dir = mkdtempSync(join(tmpdir(), `ci-fixture-${id}-`))
    const scenario = SCENARIOS[id.split(" ")[0]]
    scenario.build(dir)
    const x = (final) => ({ final, changed: [], read: () => null, post: {} })
    const failed = (final) => scenario.assert(x(final)).filter((c) => !c.ok).map((c) => c.name)
    assert.deepEqual(failed(good), [], `${id}: sound answer`)
    assert.ok(failed(bad).length > 0, `${id}: careless answer`)
  }
})
