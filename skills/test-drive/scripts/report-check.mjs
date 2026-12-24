// Checks a test-drive report against its run: the sections in the reader's order,
// every statement resting on a finding, every picture captioned and beside the report,
// the compared project's column resting on a source, and no stored secret.
// report.mjs check runs it; run.mjs runs it before a run is done.
import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { evidenceFile, leakErrors, readBrief, readFindings } from "./checks.mjs"
import { readJson, refuse } from "./lib.mjs"

export const SECTIONS = ["Status", "Bottom line", "What to do", "Side by side", "Answers", "Gaps", "Appendix"]
export const TO_DO = ["Do now", "Consider", "Watch"]
const APPENDIX = ["Screens", "Prices", "Terms", "Costs"]
const WORDS_BEFORE_APPENDIX = 1200
export const STATUS_WORDS = { seen: "Seen", inferred: "Inferred", "not-reached": "Not reached" }
const HEDGES = /\b(appears? to|likely|probably|seems? to|presumably|might be)\b/i
const PICTURE = /\[([^\]]*)\]\(([^)\s]+\.(?:jpe?g|png))\)/gi
const FINDING_ID = /\bF(\d+)\b/g

/** A source a reader can open: a `path`, `spec` or `symbol` in backticks, or a link. */
export const SOURCE = /`[^`]+`|\[[^\]]+\]\([^)]+\)/

export const ids = (text) => [...text.matchAll(FINDING_ID)].map((match) => `F${match[1]}`)

export function readRun(folder) {
  const run = readJson(join(folder, "run.json"), null)
  if (!run) refuse(`${folder} holds no run.json`)
  return run
}

/** The report's `## ` sections in order, each with its lines, frontmatter left out. */
function sections(content) {
  const body = content.replace(/^---\n[\s\S]*?\n---\n/, "")
  const found = []
  let current = null
  for (const line of body.split("\n")) {
    const heading = line.match(/^## (.+?)\s*$/)
    if (heading) {
      current = { name: heading[1], lines: [] }
      found.push(current)
    } else if (current) current.lines.push(line)
  }
  return { body, found }
}

function subsections(lines) {
  const found = []
  let current = null
  for (const line of lines) {
    const heading = line.match(/^### (.+?)\s*$/)
    if (heading) {
      current = { name: heading[1], lines: [] }
      found.push(current)
    } else if (current) current.lines.push(line)
  }
  return found
}

/** List items, each with its continuation lines joined, so a wrapped item is one. */
function items(lines) {
  const found = []
  let open = false
  for (const line of lines) {
    if (/^\s*- /.test(line)) {
      found.push(line.trim())
      open = true
    } else if (open && /^\s+\S/.test(line)) found[found.length - 1] += ` ${line.trim()}`
    else open = false
  }
  return found
}
const said = (lines) => lines.some((line) => line.trim().length > 0)

/**
 * One row per question, and what the compared project does rests on a source a reader
 * can open, as the product's column rests on findings.
 */
function sideBySideErrors(lines, brief) {
  // Cells split at pipes not escaped with a backslash, as Markdown does.
  const table = lines
    .filter((line) => line.trim().startsWith("|"))
    .map((line) => line.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim()))
  const rows = table.filter((cells) => /^Q\d+$/.test(cells[0]))
  if (!rows.length) return ["Side by side is a table: one row per question"]
  // The compared project's column is the one its header names; the last one otherwise.
  const wanted = String(brief.compareWith ?? "").toLowerCase()
  const header = table[0] ?? []
  const named = header.findIndex(
    (cell, index) => index > 0 && wanted && (cell.toLowerCase().includes(wanted) || wanted.includes(cell.toLowerCase())) && cell,
  )
  const column = named > 0 ? named : -1
  const errors = brief.questions
    .filter((question) => !rows.some((cells) => cells[0] === question.id))
    .map((question) => `Side by side has no row for ${question.id}`)
  for (const cells of rows)
    if (!SOURCE.test(cells.at(column) ?? ""))
      errors.push(
        `Side by side, ${cells[0]}: say what ${brief.compareWith}'s column rests on, a \`path\` or spec in backticks or a link`,
      )
  return errors
}

/** What is wrong with a report. Errors refuse; the report is fixed, not the check. */
export function checkReport(folder, file) {
  const run = readRun(folder)
  const document = file ?? run.document
  if (!document || !existsSync(document)) return [`the report ${document ?? "(none in run.json)"} does not exist`]
  const content = readFileSync(document, "utf8")
  const brief = readBrief(folder)
  const { findings } = readFindings(folder)
  const byId = new Map(findings.map((finding) => [finding.id, finding]))
  const errors = []
  const { body, found } = sections(content)

  if (content.includes("<<")) errors.push("a <<WRITE>> mark is left; replace every one")

  // Order.
  const expected = SECTIONS.filter((name) => name !== "Side by side" || brief.compareWith)
  const names = found.map((section) => section.name)
  if (names.join("|") !== expected.join("|"))
    errors.push(`the sections must be, in order: ${expected.join(", ")}. Found: ${names.join(", ") || "none"}`)
  const section = (name) => found.find((one) => one.name === name)

  // Status says how the run ended and what the terms allow.
  const status = section("Status")
  if (status) {
    const text = status.lines.join("\n")
    if (!run.outcome) errors.push("run.json has no outcome; set it with run.mjs set --outcome complete|stopped")
    else if (run.outcome === "stopped" && !/\bstopped\b/i.test(text))
      errors.push("Status must say the run stopped, where and why")
    else if (run.outcome === "complete" && !/\bcomplete\b/i.test(text)) errors.push("Status must say the run is complete")
    if (run.terms?.automation && run.terms.automation !== "allowed" && !/^Terms:/m.test(text))
      errors.push(`Status needs a "Terms:" line: the terms are ${run.terms.automation} on automated use`)
    const handoffs = text.match(/^Hand-offs: (\d+)/m)
    if (!handoffs) errors.push(`Status needs a "Hand-offs: <n>" line; run.json records ${(run.handoffs ?? []).length}`)
    else if (Number(handoffs[1]) !== (run.handoffs ?? []).length)
      errors.push(`Status says ${handoffs[1]} hand-offs; run.json records ${(run.handoffs ?? []).length} (run.mjs set --handoff)`)
  }

  const bottom = section("Bottom line")
  if (bottom && !said(bottom.lines)) errors.push("Bottom line is empty")

  // What to do: three groups, each item cites a finding and names what it bears on.
  const todo = section("What to do")
  if (todo) {
    const groups = subsections(todo.lines)
    if (groups.map((group) => group.name).join("|") !== TO_DO.join("|"))
      errors.push(`What to do has ${TO_DO.map((name) => `### ${name}`).join(", ")}, in that order`)
    for (const group of groups) {
      const bullets = items(group.lines)
      if (!bullets.length && !group.lines.some((line) => line.trim() === "Nothing."))
        errors.push(`What to do, ${group.name}: list items, or write "Nothing."`)
      for (const bullet of bullets) {
        if (!ids(bullet).length) errors.push(`What to do, ${group.name}: "${bullet.trim().slice(0, 60)}" cites no finding`)
        if (!/Bears on /.test(bullet)) errors.push(`What to do, ${group.name}: "${bullet.trim().slice(0, 60)}" does not say what it "Bears on"`)
      }
    }
  }

  const side = section("Side by side")
  if (side) errors.push(...sideBySideErrors(side.lines, brief))

  // Answers: every question, in the brief's order, with its own findings and statuses.
  const answers = section("Answers")
  if (answers) {
    const entries = subsections(answers.lines)
    const heads = entries.map((entry) => entry.name.match(/^(Q\d+)\./)?.[1] ?? entry.name)
    const wanted = brief.questions.map((question) => question.id)
    if (heads.join("|") !== wanted.join("|"))
      errors.push(`Answers has "### Qn." for ${wanted.join(", ")}, in that order. Found: ${heads.join(", ")}`)
    for (const [index, entry] of entries.entries()) {
      const id = heads[index]
      const text = entry.lines.join("\n")
      const cited = ids(text).map((one) => byId.get(one)).filter(Boolean)
      const own = cited.filter((finding) => finding.questionId === id)
      if (!own.length) errors.push(`${id}: cites no finding made for ${id}`)
      const words = [...text.matchAll(/\*\*(Seen|Inferred|Not\s+reached)\*\*/gi)].map((match) =>
        match[1].toLowerCase().replace(/\s+/, " "),
      )
      if (!words.length) errors.push(`${id}: says no status (**Seen**, **Inferred** or **Not reached**)`)
      for (const word of new Set(words)) {
        const status = Object.keys(STATUS_WORDS).find((key) => STATUS_WORDS[key].toLowerCase() === word)
        if (!cited.some((finding) => finding.status === status))
          errors.push(`${id}: says ${STATUS_WORDS[status]} but cites no ${status} finding`)
      }
      const hedge = text.match(HEDGES)
      if (hedge) errors.push(`${id}: "${hedge[0]}" in an answer; give the status instead`)
      for (const [, , path] of text.matchAll(PICTURE)) {
        const name = basename(path)
        if (!cited.some((finding) => (finding.evidence ?? []).map(evidenceFile).includes(name)))
          errors.push(`${id}: the picture ${name} belongs to no finding this answer cites`)
      }
    }
  }

  // Gaps: every finding not reached, each with what closes it and what that costs.
  const gaps = section("Gaps")
  if (gaps) {
    const text = gaps.lines.join("\n")
    for (const finding of findings.filter((one) => one.status === "not-reached"))
      if (!ids(text).includes(finding.id)) errors.push(`Gaps does not list ${finding.id} (not reached: ${finding.feature})`)
    for (const bullet of items(gaps.lines)) {
      if (!/Closes with:/.test(bullet)) errors.push(`Gaps: "${bullet.trim().slice(0, 60)}" needs "Closes with:"`)
      if (!/Cost:/.test(bullet)) errors.push(`Gaps: "${bullet.trim().slice(0, 60)}" needs "Cost:"`)
    }
  }

  const appendix = section("Appendix")
  if (appendix) {
    const parts = subsections(appendix.lines).map((part) => part.name)
    if (parts.join("|") !== APPENDIX.join("|"))
      errors.push(`Appendix has ${APPENDIX.map((name) => `### ${name}`).join(", ")}, in that order`)
  }

  // Every finding cited exists; every picture is captioned, exists and is cited by
  // a finding named on its line or in its answer.
  for (const id of new Set(ids(body))) if (!byId.has(id)) errors.push(`${id} is cited but is not a finding`)
  for (const line of body.split("\n"))
    for (const [, caption, path] of line.matchAll(PICTURE)) {
      const name = basename(path)
      if (caption.trim().split(/\s+/).length < 3 || /^picture$/i.test(caption.trim()))
        errors.push(`the link to ${name} needs a caption saying what it shows, not "${caption}"`)
      if (!existsSync(resolve(dirname(document), path)))
        errors.push(`${path} does not exist beside the report; copy the run there with run.mjs publish --run <folder>`)
      const owners = findings.filter((finding) => (finding.evidence ?? []).map(evidenceFile).includes(name))
      if (!owners.length) errors.push(`${name} is linked but cited by no finding`)
    }

  const before = body.split(/^## Appendix\s*$/m)[0]
  const words = before.replace(PICTURE, "$1").split(/\s+/).filter((word) => /\w/.test(word)).length
  if (words > WORDS_BEFORE_APPENDIX)
    errors.push(`${words} words before the Appendix; the limit is ${WORDS_BEFORE_APPENDIX}. Move detail to the Appendix or findings.json.`)

  errors.push(...leakErrors(folder, document))
  return errors
}
