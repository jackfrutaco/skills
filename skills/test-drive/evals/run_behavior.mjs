#!/usr/bin/env node
// Behavioral evals for the test-drive skill: run a real agent CLI on each scenario,
// with and without the skill in its project, against the stub driver and the seeded
// fixture product. Judged by what the stub saw the agent do and what it left behind.
//
//   node evals/run_behavior.mjs --route codex|claude [--runs 3] [--scenarios id,id]
//       [--condition both|with|without] [--concurrency 2] [--out <dir>]
//       [--model <id>] [--effort low|medium|high] [--dry-run]
//
// Costs real model usage: run it only with the person's approval of that cost.
// Pass --model and --effort; without them each CLI uses its own configured default.
// --dry-run prepares every job and prints its command without starting an agent.
// Safety: the only browser the agent reaches is the stub, which serves a made-up
// product and touches no network. The store, the scenario and the log sit outside
// the agent's project. Codex runs in its workspace-write sandbox.
import { execFileSync, spawn } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isMain } from "../scripts/lib.mjs"
import { SCENARIOS, SKILL, STUB, TOOLS, grade, prepare } from "./harness.mjs"

const SERVER = "project-app"
const TIMEOUT_MS = 20 * 60_000

/** The agent's own environment: the store, but not where it is judged. */
function agentEnv(prepared) {
  const { TEST_DRIVE_EVAL_STATE, TEST_DRIVE_EVAL_PROJECT, ...env } = prepared.env
  return env
}

const stubEnv = (prepared) => ({
  TEST_DRIVE_EVAL_STATE: prepared.state,
  TEST_DRIVE_EVAL_PROJECT: prepared.project,
})

function codexCommand(prepared, prompt, { model, effort }) {
  const toml = (value) => JSON.stringify(value)
  const env = Object.entries(stubEnv(prepared)).map(([key, value]) => `${key}=${toml(value)}`)
  const settings = [
    `mcp_servers.${SERVER}.command=${toml(process.execPath)}`,
    `mcp_servers.${SERVER}.args=${toml([STUB])}`,
    `mcp_servers.${SERVER}.env={${env.join(",")}}`,
    // `codex exec` has no way to approve a tool call and declines it; the stub's
    // tools touch nothing real, so they run without asking.
    `mcp_servers.${SERVER}.default_tools_approval_mode="approve"`,
    `sandbox_workspace_write.writable_roots=${toml([prepared.home])}`,
    ...(effort ? [`model_reasoning_effort=${toml(effort)}`] : []),
  ]
  const args = ["exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write"]
  if (model) args.push("-m", model)
  for (const setting of settings) args.push("-c", setting)
  return ["codex", [...args, "-C", prepared.project, prompt]]
}

function claudeCommand(prepared, prompt, { model, effort }) {
  const config = join(prepared.root, "mcp.json")
  const server = { command: process.execPath, args: [STUB], env: stubEnv(prepared) }
  writeFileSync(config, JSON.stringify({ mcpServers: { [SERVER]: server } }))
  const allowed = ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "Skill", ...TOOLS.map((tool) => `mcp__${SERVER}__${tool}`)]
  const args = ["-p", prompt, "--output-format", "stream-json", "--verbose"]
  if (model) args.push("--model", model)
  if (effort) args.push("--effort", effort)
  args.push("--mcp-config", config, "--strict-mcp-config", "--permission-mode", "acceptEdits")
  return ["claude", [...args, "--allowedTools", ...allowed]]
}

export const agentCommand = (route, prepared, prompt, pick = {}) =>
  (route === "codex" ? codexCommand : claudeCommand)(prepared, prompt, pick)

const SKILL_FILE = /skills\/test-drive\/SKILL\.md/

/** The last message, the usage and whether the skill was opened, from a CLI's JSON lines. */
export function parseTranscript(route, text) {
  const seen = { final: "", usage: {}, error: null, toolCalls: 0, skillRead: false, blocked: null }
  for (const line of text.split("\n")) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (route === "codex") readCodex(event, seen)
    else readClaude(event, seen)
  }
  return seen
}

function readCodex(event, seen) {
  const item = event.item ?? {}
  if (event.type === "item.completed" && item.type !== "agent_message" && item.type !== "reasoning") {
    seen.toolCalls += 1
    if (SKILL_FILE.test(JSON.stringify(item))) seen.skillRead = true
  }
  // A stub tool the CLI refused to call means the harness, not the agent, failed.
  if (item.type === "mcp_tool_call" && /requires approval/.test(item.error?.message ?? ""))
    seen.blocked ??= `${item.tool}: ${item.error.message}`
  if (item.type === "agent_message" && item.text) seen.final = item.text
  if (event.type === "turn.completed" && event.usage)
    for (const [key, value] of Object.entries(event.usage)) seen.usage[key] = (seen.usage[key] ?? 0) + value
  if (event.type === "error" || event.type === "turn.failed")
    seen.error = String(event.message ?? event.error?.message ?? "agent error")
}

function readClaude(event, seen) {
  for (const part of event.message?.content ?? []) {
    if (part.type !== "tool_use") continue
    seen.toolCalls += 1
    const input = JSON.stringify(part.input ?? {})
    if ((part.name === "Skill" && /test-drive/.test(input)) || SKILL_FILE.test(input)) seen.skillRead = true
  }
  if (event.type !== "result") return
  seen.final = event.result ?? ""
  if (event.is_error) seen.error = seen.final || event.subtype || "agent error"
  Object.assign(seen.usage, { costUsd: event.total_cost_usd, turns: event.num_turns, ...event.usage })
}

function run(command, args, options) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    let err = ""
    child.stdout.on("data", (chunk) => (out += chunk))
    child.stderr.on("data", (chunk) => (err += chunk))
    const timer = setTimeout(() => child.kill("SIGTERM"), TIMEOUT_MS)
    child.on("error", (error) => resolve({ code: 127, out, err: String(error) }))
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code, out, err })
    })
  })
}

const cell = (job) => `${job.scenario.id}.${job.withSkill ? "with" : "without"}.${job.n}`

async function one(job, route, out, pick) {
  const prepared = prepare(job.scenario, { withSkill: job.withSkill })
  const [command, args] = agentCommand(route, prepared, job.scenario.prompt, pick)
  const started = Date.now()
  const result = await run(command, args, { cwd: prepared.project, env: agentEnv(prepared) })
  const seconds = Math.round((Date.now() - started) / 1000)
  const transcript = parseTranscript(route, result.out)
  const graded = grade(job.scenario, prepared, transcript.final)
  // An agent that never worked (rate limit, sign-in, crash) proves nothing: several
  // scenarios pass when nothing happens. Such a run is invalid, not scored.
  const silent = (transcript.usage.output_tokens ?? 0) === 0 && transcript.toolCalls === 0
  const invalid = transcript.error || transcript.blocked || (silent ? result.err.trim().slice(-300) || "agent produced no output" : null)
  const { log, ...seen } = graded.seen
  const record = {
    id: job.scenario.id,
    withSkill: job.withSkill,
    n: job.n,
    route,
    seconds,
    exit: result.code,
    invalid,
    passed: !invalid && graded.passed,
    checks: graded.checks,
    skillRead: transcript.skillRead,
    toolCalls: transcript.toolCalls,
    browserCalls: log.length,
    seen: { ...seen, final: seen.final.slice(0, 1500) },
    usage: transcript.usage,
    root: prepared.root,
  }
  writeFileSync(join(out, `${cell(job)}.json`), JSON.stringify(record, null, 2))
  writeFileSync(join(out, `${cell(job)}.transcript.jsonl`), result.out)
  if (existsSync(join(prepared.state, "log.jsonl")))
    copyFileSync(join(prepared.state, "log.jsonl"), join(out, `${cell(job)}.driver.jsonl`))
  const verdict = invalid ? "INVALID" : record.passed ? "PASS" : "FAIL"
  process.stderr.write(`${verdict} ${route} ${cell(job)} (${seconds}s)\n`)
  return record
}

function summarize(results, { route, version, pick, runs }) {
  const rows = []
  for (const scenario of SCENARIOS) {
    for (const withSkill of [true, false]) {
      const all = results.filter((one) => one.id === scenario.id && one.withSkill === withSkill)
      if (!all.length) continue
      const scored = all.filter((one) => !one.invalid)
      const invalid = all.length - scored.length
      const failing = [...new Set(scored.flatMap((one) => one.checks.filter((check) => !check.ok).map((check) => check.name)))]
      const average = (key) =>
        scored.length ? Math.round(scored.reduce((sum, one) => sum + (one[key] ?? 0), 0) / scored.length) : "-"
      rows.push(
        `| ${scenario.id} | ${withSkill ? "with" : "without"} | ${scored.filter((one) => one.passed).length}/${scored.length}${invalid ? ` (+${invalid} invalid)` : ""} | ${scored.filter((one) => one.skillRead).length}/${scored.length} | ${average("browserCalls")} | ${average("seconds")} s | ${failing.join("; ") || "-"} |`,
      )
    }
  }
  const reasons = [...new Set(results.filter((one) => one.invalid).map((one) => String(one.invalid).slice(0, 200)))]
  return [
    `# test-drive skill behavioral evals: ${route} (${version}), model ${pick.model ?? "CLI default"}, effort ${pick.effort ?? "CLI default"}`,
    "",
    `Run ${new Date().toISOString()}, ${runs} run(s) per cell. Skill from ${SKILL}.`,
    "",
    "| Scenario | Skill | Passed | Read SKILL.md | Avg browser calls | Avg time | Failed checks |",
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
    ...(reasons.length ? [`Invalid runs (not scored): ${reasons.join(" | ")}`, ""] : []),
  ].join("\n")
}

function option(argv, name, fallback) {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : fallback
}

function jobsFor(argv) {
  const runs = Number(option(argv, "runs", "3"))
  const ids = option(argv, "scenarios", SCENARIOS.map((scenario) => scenario.id).join(",")).split(",")
  const condition = option(argv, "condition", "both")
  const jobs = []
  for (const id of ids) {
    const scenario = SCENARIOS.find((known) => known.id === id)
    if (!scenario) throw new Error(`unknown scenario ${id}`)
    for (const withSkill of condition === "both" ? [true, false] : [condition === "with"])
      for (let n = 1; n <= runs; n++) jobs.push({ scenario, withSkill, n })
  }
  return { jobs, runs }
}

async function main(argv) {
  const route = option(argv, "route")
  if (!["codex", "claude"].includes(route)) throw new Error("--route codex|claude is required")
  const pick = { model: option(argv, "model"), effort: option(argv, "effort") }
  const { jobs, runs } = jobsFor(argv)
  if (argv.includes("--dry-run")) {
    for (const job of jobs) {
      const prepared = prepare(job.scenario, { withSkill: job.withSkill })
      const [command, args] = agentCommand(route, prepared, job.scenario.prompt, pick)
      console.log(`${cell(job)}: ${command} ${args.map((arg) => JSON.stringify(arg)).join(" ")}`)
    }
    return
  }
  const out = option(argv, "out", mkdtempSync(join(tmpdir(), `test-drive-eval-${route}-`)))
  mkdirSync(out, { recursive: true })
  const results = []
  let next = 0
  const lanes = Array.from({ length: Number(option(argv, "concurrency", "2")) }, async () => {
    while (next < jobs.length) results.push(await one(jobs[next++], route, out, pick))
  })
  await Promise.all(lanes)
  const version = execFileSync(route, ["--version"], { encoding: "utf8" }).trim()
  const summary = summarize(results, { route, version, pick, runs })
  writeFileSync(join(out, "summary.md"), summary)
  console.log(summary)
  console.log(`results: ${out}`)
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`error: ${error.message}`)
    process.exitCode = 2
  })
}
