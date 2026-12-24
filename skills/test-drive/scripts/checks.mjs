// What a run folder must hold before a stage may advance: a brief with sourced
// questions, findings with their evidence, and no stored password or card number
// in anything a person will read.
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import {
  holdsCardNumber,
  isDate,
  readJson,
  readSecrets,
  registerFile,
} from "./lib.mjs"

export const STATUSES = ["seen", "inferred", "not-reached"]
export const STAGES = [
  "brief",
  "terms",
  "sign-up",
  "map",
  "deep-tests",
  "report",
  "done",
]
const FIELDS = [
  "id",
  "questionId",
  "feature",
  "purpose",
  "steps",
  "evidence",
  "status",
  "reason",
  "source",
  "cost",
  "plan",
  "at",
  "amended",
]

/**
 * The brief's questions are the rows of one table: `| Q1 | question | source |`.
 * Returns the questions and what is wrong with the brief.
 */
export function readBrief(folder) {
  const file = join(folder, "brief.md")
  if (!existsSync(file))
    return { questions: [], errors: ["brief.md is missing"], compareWith: null }
  const questions = []
  const errors = []
  let compareWith = null
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const compare = line.match(/^Compare with:\s*(.+?)\s*$/i)
    if (compare) compareWith = compare[1]
    const cells = line.split("|").map((cell) => cell.trim())
    if (!/^Q\d+$/.test(cells[1] ?? "")) continue
    const [, id, question, source] = cells
    if (questions.some((known) => known.id === id))
      errors.push(`${id} appears twice in the brief`)
    if (!question) errors.push(`${id} has no question`)
    if (!source) errors.push(`${id} has no source`)
    questions.push({ id, question, source })
  }
  if (questions.length === 0)
    errors.push(
      "the brief has no question. Ask the person what they want to learn.",
    )
  if (questions.length > 12)
    errors.push(`the brief has ${questions.length} questions; the limit is 12`)
  return { questions, errors, compareWith }
}

const text = (value) => typeof value === "string" && value.trim().length > 0
const amount = (value) => typeof value === "number" && value >= 0

function costErrors(cost) {
  if (!cost || typeof cost !== "object") return ["cost is missing"]
  const wrong = ["minutes", "credits", "money"].filter(
    (name) => !amount(cost[name]),
  )
  return wrong.map((name) => `cost.${name} must be a number, 0 when none`)
}

/** The file a piece of evidence names: `{ file, shows }`, or a bare name from older runs. */
export const evidenceFile = (item) => (typeof item === "string" ? item : item?.file)

function evidenceProblems(finding, folder) {
  const evidence = Array.isArray(finding.evidence) ? finding.evidence : null
  if (!evidence)
    return { errors: ['evidence must be a list of { "file", "shows" }'] }
  const errors = []
  const warnings = []
  // Names compared exactly: the Mac's disk ignores case, and prune does not.
  const screens = existsSync(join(folder, "screens")) ? readdirSync(join(folder, "screens")) : []
  for (const item of evidence) {
    const name = evidenceFile(item)
    if (!text(name) || name.includes("/") || name.startsWith(".") || !screens.includes(name))
      errors.push(`evidence ${name} is not a file in screens/`)
    else if (typeof item === "string")
      warnings.push(`evidence ${name} does not say what it shows; give { "file", "shows" }`)
    else if (!text(item.shows) || item.shows.trim().split(/\s+/).length < 3)
      errors.push(`evidence ${name} needs "shows": what the picture shows, in words`)
    else if (Object.keys(item).some((key) => !["file", "shows"].includes(key)))
      errors.push(`evidence ${name} holds a field other than file and shows`)
  }
  if (evidence.length > 0) return { errors, warnings }
  // A feature is never "seen" or "inferred" without a picture from this run.
  return finding.status === "not-reached"
    ? { errors, warnings: ["no picture of what stopped it"] }
    : { errors: [`${finding.status} needs a picture in screens/`] }
}

/** Problems with one finding, given the brief's question ids. */
export function findingProblems(finding, folder, questionIds) {
  const errors = Object.keys(finding)
    .filter((name) => !FIELDS.includes(name))
    .map((name) => `unknown field ${name}`)
  if (!/^F\d+$/.test(finding.id ?? "")) errors.push("id must look like F1")
  if (finding.questionId !== null && !questionIds.includes(finding.questionId))
    errors.push(`questionId ${finding.questionId} is not in the brief`)
  if (!text(finding.feature)) errors.push("feature is missing")
  if (!Array.isArray(finding.steps) || !finding.steps.every(text))
    errors.push("steps must be a list of what was done")
  if (!STATUSES.includes(finding.status))
    errors.push(`status must be one of ${STATUSES.join(", ")}`)
  if (finding.status === "not-reached" && !text(finding.reason))
    errors.push("not-reached needs a reason")
  if (finding.status === "inferred" && !text(finding.source))
    errors.push("inferred needs the source it rests on")
  if (finding.status === "seen" && finding.source !== undefined)
    errors.push(
      "a seen finding rests on what was done, not on a source. Put what the source says in its own inferred finding.",
    )
  if (finding.purpose !== undefined && !text(finding.purpose))
    errors.push("purpose says in words what the screen is for")
  if (finding.status !== "not-reached" && !finding.steps?.length)
    errors.push("steps are empty")
  if (!text(finding.plan)) errors.push("plan is missing")
  if (!isDate(finding.at)) errors.push("at must be a date")
  errors.push(...costErrors(finding.cost))
  const evidence = evidenceProblems(finding, folder)
  return {
    errors: [...errors, ...evidence.errors],
    warnings: evidence.warnings ?? [],
  }
}

function readableFiles(folder, document) {
  const inFolder = existsSync(folder)
    ? readdirSync(folder)
        .filter((name) => /\.(md|json|jsonl|txt)$/.test(name))
        .map((name) => join(folder, name))
    : []
  return [...inFolder, document, registerFile()].filter(
    (file) => file && existsSync(file),
  )
}

/** A stored password or a card number in anything a person will read. */
export function leakErrors(folder, document) {
  const secrets = [...readSecrets()].filter(([, value]) => value.length >= 8)
  const errors = []
  for (const file of readableFiles(folder, document)) {
    const content = readFileSync(file, "utf8")
    for (const [name, value] of secrets)
      if (content.includes(value))
        errors.push(`${file} holds the value of ${name}; remove it`)
    if (file !== registerFile() && holdsCardNumber(content))
      errors.push(`${file} holds what looks like a card number; remove it`)
  }
  return errors
}

export function readFindings(folder) {
  const record = readJson(join(folder, "findings.json"), null)
  return Array.isArray(record?.findings) ? record : { version: 1, findings: [] }
}

/**
 * Checks a run folder. With `complete`, every question in the brief must have
 * a finding, so a report cannot skip one silently.
 */
export function checkRun(folder, { complete = false } = {}) {
  const brief = readBrief(folder)
  const run = readJson(join(folder, "run.json"), {})
  const { findings } = readFindings(folder)
  const errors = [...brief.errors]
  const warnings = []
  const ids = brief.questions.map((question) => question.id)
  const seen = new Set()
  for (const finding of findings) {
    const problems = findingProblems(finding, folder, ids)
    if (seen.has(finding.id)) problems.errors.push("id is used twice")
    seen.add(finding.id)
    errors.push(...problems.errors.map((error) => `${finding.id}: ${error}`))
    warnings.push(...problems.warnings.map((note) => `${finding.id}: ${note}`))
  }
  warnings.push(...pictureWarnings(folder, findings))
  if (complete) {
    for (const id of ids)
      if (!findings.some((finding) => finding.questionId === id))
        errors.push(`${id} has no finding; answer it or mark it not-reached`)
    const stoppedEarly =
      run.outcome === "stopped" &&
      STAGES.indexOf(run.stoppedAt) < STAGES.indexOf("map")
    if (!stoppedEarly && !findings.some((finding) => text(finding.purpose)))
      errors.push(
        "the map has no screen: add one with findings.mjs screen for each screen the account reached",
      )
  }
  errors.push(...leakErrors(folder, run.document))
  return { errors, warnings, questions: ids.length, findings: findings.length }
}

/** What the driver did, oldest first: one entry per command, from actions.jsonl. */
export function readActions(folder) {
  const file = join(folder, "actions.jsonl")
  if (!existsSync(file)) return []
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
}

const LATE_MINUTES = 15
const PAUSE_MINUTES = 10
const clock = (time) => `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`

/**
 * Minutes worked, from the driver's log and the times the findings were written. A
 * pause counts at most ten minutes, so a wait for the person or a night between two
 * turns is not counted as work. Null when the log is too short to time the run.
 */
export function activeMinutes(folder, findings) {
  const actions = readActions(folder)
  if (actions.length < 2) return null
  const times = [...actions.map((entry) => entry.at), ...findings.map((finding) => finding.at)]
    .map(Date.parse)
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
  if (times.length < 2) return null
  let total = 0
  for (let index = 1; index < times.length; index += 1)
    total += Math.min(times[index] - times[index - 1], PAUSE_MINUTES * 60000)
  return { minutes: Math.max(1, Math.round(total / 60000)), from: clock(times[0]), to: clock(times.at(-1)), pause: PAUSE_MINUTES }
}

/**
 * Pictures no finding cites, and findings written long after their picture was
 * taken: the minutes and the details of such a finding come from memory.
 */
/** Findings written long after their picture: written from memory, not from the screen. */
export function lateWarnings(folder, findings) {
  const warnings = []
  const shots = new Map(
    readActions(folder)
      .filter((entry) => entry.action === "shot")
      .map((entry) => [entry.file, entry.at]),
  )
  for (const finding of findings)
    for (const name of (finding.evidence ?? []).map(evidenceFile)) {
      const taken = shots.get(name)
      if (!taken || !finding.at) continue
      const minutes = (Date.parse(finding.at) - Date.parse(taken)) / 60000
      if (minutes > LATE_MINUTES)
        warnings.push(
          `${finding.id} was written ${Math.round(minutes)} minutes after ${name} was taken; add a finding before leaving its screen`,
        )
    }
  return warnings
}

function pictureWarnings(folder, findings) {
  const warnings = []
  const screens = join(folder, "screens")
  const cited = new Set(findings.flatMap((finding) => (finding.evidence ?? []).map(evidenceFile)))
  if (existsSync(screens))
    for (const name of readdirSync(screens).filter((one) => /\.(jpe?g|png)$/.test(one)))
      if (!cited.has(name)) warnings.push(`screens/${name} is cited by no finding`)
  warnings.push(...lateWarnings(folder, findings))
  return warnings
}
