#!/usr/bin/env node
// The run record: where a test drive stands, so a later turn continues it
// without signing up again. The run folder is in the test-drive store, outside every
// checkout (see place.mjs); its brief, findings, log and pictures are copied beside
// the report Document by publish, which runs by itself at the report and done stages.
//
//   node run.mjs start   --document <absolute path of the report .md> --product <name> [--url <url>]
//                        (makes the report file when it does not exist)
//   node run.mjs show    --run <folder>
//   node run.mjs find    --documents <folder>         unfinished runs
//   node run.mjs find    --document <report .md>      the run folder of that report
//   node run.mjs publish --run <folder>               copy the run beside the Document now
//   node run.mjs set     --run <folder> [--stage <stage>] [--plan <plan>] [--account <address>]
//        [--remaining "<what is left>" ... | --clear-remaining] [--error "<text>" | --clear-error]
//        (what is left that no finding covers: once a not-reached finding records it,
//        clear it, or the report lists the same gap twice)
//        [--terms-url <url>] [--terms-automation allowed|forbidden|silent]
//        [--terms-decision continue|stop]
//        [--outcome complete|stopped] [--stopped-because "<what stopped it>"]
//        [--handoff "<what the person was asked to do>" --handoff-result done|declined]
//
// Stages, in order: brief, terms, sign-up, map, deep-tests, report, done. A stage can
// be set back (to retake a picture, say); done needs an outcome and a report that
// passes report.mjs check, and removes the scratch files (report-draft.md, drive-state.json).
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { STAGES, checkRun, readBrief } from "./checks.mjs"
import {
  main,
  need,
  now,
  parseArgs,
  productKey,
  readJson,
  refuse,
  today,
  writeJson,
} from "./lib.mjs"
import { publish, publishedFolder, runFolderOf, runFoldersIn, runsFor, workingFolder } from "./place.mjs"
import { findAccount, openPlans, readRegister } from "./register.mjs"
import { checkReport } from "./report-check.mjs"

export { STAGES }
const AUTOMATION = ["allowed", "forbidden", "silent"]
const recordFile = (folder) => join(folder, "run.json")

function readRun(folder) {
  const run = readJson(recordFile(folder), null)
  if (!run) refuse(`${folder} holds no run.json`)
  return run
}

/** Unfinished runs whose reports sit in the project's Documents folder. */
function unfinishedRuns(documents) {
  return runFoldersIn(documents)
    .map((folder) => ({ folder, ...readJson(recordFile(folder), {}) }))
    .filter((run) => run.stage !== "done")
}

function standing(product) {
  const register = readRegister()
  const lines = openPlans(register).map(
    (plan) =>
      `OPEN PAID PLAN: ${plan.product} ${plan.plan}, ${plan.amount} ${plan.currency}, renews ${plan.renewsAt ?? "date not recorded"}. Tell the person before anything else.`,
  )
  const account = findAccount(register, product)
  lines.push(
    account
      ? `Account exists: ${account.address}, plan ${account.plan}${account.trialEndsAt ? `, trial ends ${account.trialEndsAt}` : ""}. Sign in to it; never make another.`
      : "No account at this product yet.",
    register.identity?.name
      ? `Sign-up name: ${register.identity.name}`
      : "Sign-up name: not set. Ask the person before any sign-up.",
    register.identity?.address
      ? `Sign-up address: ${register.identity.address}. Read its mail only with a mail tool set up for that address; without one, the person types the code or opens the link.`
      : "Sign-up address: not set. Hand the address step to the person.",
    `Identity fields: ${
      Object.keys(register.identity ?? {})
        .filter((key) => register.identity[key])
        .join(", ") || "none"
    }. Fill forms from register.mjs identity.`,
  )
  return lines
}

function start(options) {
  const document = need(options, "document")
  const product = need(options, "product")
  if (!isAbsolute(document) || !document.endsWith(".md"))
    refuse("--document is the absolute path of the report's .md file")
  if (process.env.TATASTU_PROJECT_PATH) refuseUnlistedDocument(document)
  const earlier = unfinishedRuns(dirname(document)).find(
    (run) => run.productKey === productKey(product),
  )
  if (earlier)
    refuse(
      `a run for ${earlier.product} is unfinished at stage ${earlier.stage}: ${earlier.folder}. Continue it.`,
    )
  if (!existsSync(document)) {
    mkdirSync(dirname(document), { recursive: true })
    writeFileSync(document, `# Test drive: ${product}, ${today()}\n`)
  }
  const folder = workingFolder(document)
  if (
    existsSync(recordFile(folder)) ||
    existsSync(recordFile(publishedFolder(document))) ||
    runsFor(document).length
  )
    refuse(`a run already belongs to ${document}; give a new run its own report Document`)
  mkdirSync(join(folder, "screens"), { recursive: true })
  // A host's own browser tool may save pictures here, and only into a folder that exists.
  mkdirSync(join(publishedFolder(document), "screens"), { recursive: true })
  writeJson(recordFile(folder), {
    version: 1,
    product,
    productKey: productKey(product),
    url: options.url ?? null,
    document,
    stage: "brief",
    plan: null,
    account: null,
    terms: null,
    remaining: [],
    lastError: null,
    startedAt: today(),
    updatedAt: now(),
  })
  const lines = [
    `Run folder: ${folder}`,
    `Report copy: ${publishedFolder(document)} (what the report links to; filled at the report stage)`,
  ]
  process.stdout.write(`${[...lines, ...standing(product)].join("\n")}\n`)
}

/**
 * Inside Tatastu the report is a project Document, and the Documents view reads the
 * project's main checkout. A report made any other way, or inside a linked worktree, is
 * a file nobody sees there: pass document_create's absoluteFilePath unchanged.
 */
function refuseUnlistedDocument(document) {
  if (!existsSync(document)) refuse("create the report with document_create first, then pass its path")
  const git = (...args) => {
    try {
      return execFileSync("git", ["-C", dirname(document), ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim()
    } catch {
      return null
    }
  }
  const own = git("rev-parse", "--path-format=absolute", "--git-dir")
  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir")
  if (!own || !common) return
  if (realpathSync(own) !== realpathSync(common))
    refuse(
      `${document} is inside a linked git worktree, not where the Documents view reads. Pass document_create's absoluteFilePath unchanged.`,
    )
}

/** What must be true before the product is used at all. */
function refuseEarlyUse(run, folder) {
  const brief = readBrief(folder)
  if (brief.errors.length) refuse(brief.errors.join("; "))
  const terms = run.terms ?? {}
  if (!terms.url || !AUTOMATION.includes(terms.automation))
    refuse("read the terms first and record --terms-url and --terms-automation")
  if (terms.automation !== "allowed" && terms.decision !== "continue")
    refuse(
      `the terms are ${terms.automation} on automated use. Ask the person; record --terms-decision continue or stop.`,
    )
}

function refuseStage(run, stage, folder) {
  if (!STAGES.includes(stage)) refuse(`stage is one of ${STAGES.join(", ")}`)
  if (["sign-up", "map", "deep-tests"].includes(stage))
    refuseEarlyUse(run, folder)
  if (stage === "sign-up" && !readRegister().identity?.name)
    refuse("no sign-up name is set. Ask the person; do not sign up.")
  if (stage !== "done") return
  if (!run.outcome)
    refuse("say how the run ended first: --outcome complete, or --outcome stopped --stopped-because \"<what stopped it>\"")
  const { errors } = checkRun(folder, { complete: true })
  if (errors.length) refuse(`not complete:\n  ${errors.join("\n  ")}`)
  const report = checkReport(folder)
  if (report.length) refuse(`the report does not pass report.mjs check:\n  ${report.join("\n  ")}`)
}

function applyOutcome(run, options) {
  const outcome = options.outcome
  if (options["handoff-result"] && !options.handoff) refuse("--handoff-result goes with --handoff")
  if (options.handoff) {
    const result = options["handoff-result"]
    if (!["done", "declined"].includes(result)) refuse("--handoff-result is done or declined, as the person did")
    run.handoffs = [...(run.handoffs ?? []), { what: options.handoff, result, at: now() }]
  }
  if (options["stopped-because"] && outcome !== "stopped") refuse("--stopped-because goes with --outcome stopped")
  if (!outcome) return
  if (outcome === "complete") {
    run.outcome = "complete"
    delete run.stoppedAt
    delete run.stoppedBecause
    return
  }
  if (outcome !== "stopped") refuse("--outcome is complete or stopped")
  if (!options["stopped-because"]) refuse("--outcome stopped needs --stopped-because \"<what stopped it>\"")
  run.outcome = "stopped"
  run.stoppedAt = run.stage === "report" || run.stage === "done" ? (run.stoppedAt ?? run.stage) : run.stage
  run.stoppedBecause = options["stopped-because"]
}

function applyTerms(run, options) {
  const automation = options["terms-automation"]
  const decision = options["terms-decision"]
  if (automation && !AUTOMATION.includes(automation))
    refuse(`--terms-automation is one of ${AUTOMATION.join(", ")}`)
  if (decision && !["continue", "stop"].includes(decision))
    refuse("--terms-decision is continue or stop, as the person said")
  if (!options["terms-url"] && !automation && !decision) return
  run.terms = {
    ...(run.terms ?? { readAt: today() }),
    ...(options["terms-url"] ? { url: options["terms-url"] } : {}),
    ...(automation ? { automation } : {}),
    ...(decision ? { decision } : {}),
  }
}

/** A finished run keeps its record, findings, pictures and action log, not its scratch files. */
const WORKING_FILES = ["report-draft.md", "drive-state.json"]
function removeWorkingFiles(folder) {
  for (const name of WORKING_FILES) rmSync(join(folder, name), { force: true })
}

function set(options) {
  const folder = need(options, "run")
  const run = readRun(folder)
  applyTerms(run, options)
  applyOutcome(run, options)
  if (options.plan) run.plan = options.plan
  if (options.account) run.account = options.account
  if (options["clear-remaining"]) run.remaining = []
  if (options.remaining) run.remaining = options.remaining
  if (options.error) run.lastError = { text: options.error, at: now() }
  if (options["clear-error"]) run.lastError = null
  if (options.stage) {
    // The report's links point into the copy beside the Document, and done checks them.
    if (["report", "done"].includes(options.stage)) publish(folder, run)
    refuseStage(run, options.stage, folder)
    run.stage = options.stage
  }
  run.updatedAt = now()
  writeJson(recordFile(folder), run)
  if (run.stage === "done") removeWorkingFiles(folder)
  process.stdout.write(`${JSON.stringify(run, null, 2)}\n`)
}

function find(options) {
  if (options.document) return process.stdout.write(`${runFolderOf(options.document)}\n`)
  const documents = need(options, "documents")
  // A folder not made yet, as before a project's first run, holds no run.
  if (existsSync(documents) && !statSync(documents).isDirectory()) refuse(`${documents} is not a folder`)
  const runs = unfinishedRuns(documents)
  const lines = runs.map((run) => `${run.product}: ${run.stage}, ${run.folder}`)
  process.stdout.write(`${lines.join("\n") || "No unfinished run."}\n`)
}

main(() => {
  const { command, options } = parseArgs(process.argv.slice(2), {
    document: "string",
    product: "string",
    url: "string",
    run: "string",
    documents: "string",
    stage: "string",
    plan: "string",
    account: "string",
    remaining: "list",
    "clear-remaining": "boolean",
    error: "string",
    "clear-error": "boolean",
    "terms-url": "string",
    "terms-automation": "string",
    "terms-decision": "string",
    outcome: "string",
    "stopped-because": "string",
    handoff: "string",
    "handoff-result": "string",
  })
  if (command === "start") return start(options)
  if (command === "set") return set(options)
  if (command === "find") return find(options)
  if (command === "publish") {
    const folder = need(options, "run")
    return process.stdout.write(`Copied beside the Document: ${publish(folder, readRun(folder))}\n`)
  }
  if (command === "show") {
    const folder = need(options, "run")
    const lines = [JSON.stringify(readRun(folder), null, 2)]
    return process.stdout.write(
      `${[...lines, ...standing(readRun(folder).product)].join("\n")}\n`,
    )
  }
  return refuse("use start, show, find, publish or set")
})
