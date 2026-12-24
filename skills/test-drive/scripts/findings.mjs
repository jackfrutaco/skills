#!/usr/bin/env node
// Findings of one run: add one as soon as its screen is done, add a screen of the
// map, or check them all against the brief and the pictures in screens/.
//
//   node findings.mjs add    --run <folder> --json '<one finding>'
//   node findings.mjs screen --run <folder> --name "<screen>" --for "<what it is for>"
//        --picture <file in screens/> [--shows "<what the picture shows>"] [--step "<what was done>" ...]
//   node findings.mjs check  --run <folder> [--complete]
//   node findings.mjs amend  --run <folder> --id F<n> --json '<fields to change; null removes one>'
//   node findings.mjs prune  --run <folder> [--remove]   pictures no finding cites
//
// A picture named in evidence that is not in the run's screens/ but was saved in the
// report's copy beside the Document by a host's own browser tool is taken in first.
// Amend and prune refuse once the run is done; set it back to deep-tests first.
//
// A finding: { "questionId": "Q1" | null, "feature", "steps": [..],
//   "evidence": [{ "file": "q1-layer-order.jpg", "shows": "Layers panel listing Photo above Text" }],
//   "status": "seen" | "inferred" | "not-reached",
//   "reason" (not-reached), "source" (inferred), "plan",
//   "cost": { "minutes": 4, "credits": 0, "money": 0 } }
// Filled in when left out: `id`, `at`, `plan` (from run.json), `cost.minutes` (the time
// since the previous finding, from the driver's log), and an evidence's `shows` (from
// the driver's log of that picture).
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import {
  checkRun,
  evidenceFile,
  findingProblems,
  lateWarnings,
  readActions,
  readBrief,
  readFindings,
} from "./checks.mjs"
import { main, need, now, parseArgs, readJson, refuse, writeJson } from "./lib.mjs"
import { publishedFolder, removePicture, takeInPicture } from "./place.mjs"

const readRun = (folder) => readJson(join(folder, "run.json"), {})

/** One line a person could follow, for an entry of the driver's log. */
function describe(entry) {
  if (entry.action === "goto") return `Opened ${entry.url}`
  if (entry.action === "click") return `Clicked the ${entry.role} "${entry.name}"`
  if (entry.action === "type") return `Typed "${entry.text}" into "${entry.name}"`
  if (entry.action === "type-secret") return `Typed the stored password into "${entry.name}"`
  if (entry.action === "select") return `Chose "${entry.option}" in "${entry.name}"`
  if (entry.action === "upload") return `Uploaded ${entry.file} into "${entry.name}"`
  if (entry.action === "key") return `Pressed ${entry.key}`
  return null
}

/** The time the previous finding was added, or the first logged action. */
function previousMoment(record, actions) {
  const times = record.findings.map((finding) => Date.parse(finding.at)).filter(Number.isFinite)
  if (times.length) return Math.max(...times)
  const first = actions.map((entry) => Date.parse(entry.at)).find(Number.isFinite)
  return first ?? null
}

/** Each picture taken in when it was saved beside the Document, and given its logged words. */
function fillEvidence(folder, run, actions, evidence) {
  if (!Array.isArray(evidence)) return evidence
  const shots = new Map(
    actions.filter((entry) => entry.action === "shot").map((entry) => [entry.file, entry]),
  )
  return evidence.map((item) => {
    const file = evidenceFile(item)
    if (takeInPicture(folder, run, file)) process.stdout.write(`note: took in ${file} from the report's copy\n`)
    const shows = typeof item === "object" ? item?.shows : undefined
    return shows || !shots.get(file)?.shows ? item : { file, shows: shots.get(file).shows }
  })
}

function fill(folder, record, finding) {
  const actions = readActions(folder)
  const run = readRun(folder)
  const filled = {
    id: `F${Math.max(0, ...record.findings.map((known) => Number(known.id.slice(1)))) + 1}`,
    questionId: null,
    evidence: [],
    at: now(),
    ...(run.plan ? { plan: run.plan } : {}),
    ...finding,
  }
  filled.evidence = fillEvidence(folder, run, actions, filled.evidence)
  if (filled.cost && typeof filled.cost === "object" && filled.cost.minutes === undefined) {
    const since = previousMoment(record, actions)
    if (since === null)
      refuse("cost.minutes is missing and there is no earlier finding or logged action to count from; give it")
    filled.cost = {
      ...filled.cost,
      minutes: Math.max(1, Math.ceil((Date.parse(filled.at) - since) / 60000)),
    }
  }
  return filled
}

function save(folder, record, finding) {
  if (record.findings.some((known) => known.id === finding.id))
    refuse(`${finding.id} exists; leave id out to get the next one`)
  const ids = readBrief(folder).questions.map((question) => question.id)
  const { errors, warnings } = findingProblems(finding, folder, ids)
  if (errors.length) refuse(`${finding.id} was not added: ${errors.join("; ")}`)
  record.findings.push(finding)
  writeJson(join(folder, "findings.json"), record)
  for (const warning of [...warnings, ...lateWarnings(folder, [finding])]) process.stdout.write(`note: ${warning}\n`)
  process.stdout.write(
    `${finding.id} added (${finding.status}, ${finding.cost.minutes} minutes)\n`,
  )
}

function parseObject(json, what) {
  let value
  try {
    value = JSON.parse(json)
  } catch {
    refuse("--json is not valid JSON")
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) refuse(`--json is ${what}, an object`)
  return value
}

function add(folder, json) {
  const record = readFindings(folder)
  save(folder, record, fill(folder, record, parseObject(json, "one finding")))
}

function refuseDone(folder) {
  if (readRun(folder).stage === "done")
    refuse("the run is done. Set it back with run.mjs set --stage deep-tests first.")
}

/** Changes fields of a finding, checks it again and records when and what changed. */
function amend(folder, id, json) {
  refuseDone(folder)
  const changes = parseObject(json, "the fields to change")
  const kept = ["id", "at", "amended", "__proto__", "constructor", "prototype"].filter((name) =>
    Object.hasOwn(changes, name),
  )
  if (kept.length) refuse(`${kept.join(", ")} cannot be changed`)
  const record = readFindings(folder)
  const index = record.findings.findIndex((finding) => finding.id === id)
  if (index < 0) refuse(`${id} is not a finding`)
  const amended = { ...record.findings[index] }
  // null removes a field; for questionId it means the finding answers no question.
  for (const [name, value] of Object.entries(changes))
    if (value === null && name !== "questionId") delete amended[name]
    else amended[name] = value
  amended.evidence = fillEvidence(folder, readRun(folder), readActions(folder), amended.evidence)
  const ids = readBrief(folder).questions.map((question) => question.id)
  const { errors, warnings } = findingProblems(amended, folder, ids)
  if (errors.length) refuse(`${id} was not changed: ${errors.join("; ")}`)
  amended.amended = [...(amended.amended ?? []), { at: now(), fields: Object.keys(changes) }]
  record.findings[index] = amended
  writeJson(join(folder, "findings.json"), record)
  for (const warning of warnings) process.stdout.write(`note: ${warning}\n`)
  process.stdout.write(`${id} changed: ${Object.keys(changes).join(", ")}\n`)
}

const pictures = (folder) =>
  existsSync(folder) ? readdirSync(folder).filter((name) => /\.(jpe?g|png)$/i.test(name)) : []

/** Pictures no finding cites, in the run and in the report's copy; --remove deletes them from both. */
function prune(folder, remove) {
  if (remove) refuseDone(folder)
  const run = readRun(folder)
  const cited = new Set(
    readFindings(folder).findings.flatMap((finding) =>
      Array.isArray(finding.evidence) ? finding.evidence.map(evidenceFile) : [],
    ),
  )
  const copy = run.document ? join(publishedFolder(run.document), "screens") : null
  const names = new Set([...pictures(join(folder, "screens")), ...(copy ? pictures(copy) : [])])
  const loose = [...names].filter((name) => !cited.has(name)).sort()
  if (!loose.length) return process.stdout.write("Every picture is cited by a finding.\n")
  if (remove) for (const name of loose) removePicture(folder, run, name)
  const verb = remove ? "Removed" : "Cited by no finding (remove with --remove)"
  return process.stdout.write(`${verb}:\n${loose.map((name) => `  screens/${name}`).join("\n")}\n`)
}

/** A screen of the map: what it is, what it is for, its picture and how it was reached. */
function screen(folder, options) {
  const record = readFindings(folder)
  const picture = need(options, "picture")
  const actions = readActions(folder)
  let steps = options.step ?? []
  if (steps.length === 0) {
    const shotAt = actions.findLastIndex((entry) => entry.action === "shot" && entry.file === picture)
    if (shotAt < 0)
      refuse(`${picture} is not in the driver's log; say how the screen was reached with --step`)
    const since = previousMoment(record, actions) ?? 0
    steps = actions
      .slice(0, shotAt)
      .filter((entry) => Date.parse(entry.at) >= since)
      .map(describe)
      .filter(Boolean)
    if (steps.length === 0) steps = ["Looked at the screen as it was"]
  }
  const finding = fill(folder, record, {
    questionId: null,
    feature: need(options, "name"),
    purpose: need(options, "for"),
    steps,
    evidence: [options.shows ? { file: picture, shows: options.shows } : picture],
    status: "seen",
    cost: { credits: 0, money: 0 },
  })
  if (typeof finding.evidence[0] === "string")
    refuse(`say what ${picture} shows with --shows`)
  save(folder, record, finding)
}

function check(folder, complete) {
  const result = checkRun(folder, { complete })
  for (const warning of result.warnings)
    process.stdout.write(`note: ${warning}\n`)
  if (result.errors.length) refuse(`\n  ${result.errors.join("\n  ")}`)
  process.stdout.write(
    `ok: ${result.findings} findings for ${result.questions} questions\n`,
  )
}

main(() => {
  const { command, options } = parseArgs(process.argv.slice(2), {
    run: "string",
    json: "string",
    complete: "boolean",
    name: "string",
    for: "string",
    picture: "string",
    shows: "string",
    step: "list",
    id: "string",
    remove: "boolean",
  })
  const folder = need(options, "run")
  if (command === "add") return add(folder, need(options, "json"))
  if (command === "screen") return screen(folder, options)
  if (command === "check") return check(folder, options.complete === true)
  if (command === "amend") return amend(folder, need(options, "id"), need(options, "json"))
  if (command === "prune") return prune(folder, options.remove === true)
  return refuse("use add, screen, check, amend or prune")
})
