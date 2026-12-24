#!/usr/bin/env node
// The report, in the order a reader needs it: where the run stands, the bottom line,
// what to do, the comparison, the answers, the gaps, then the appendix.
//
//   node report.mjs draft --run <folder>     writes <folder>/report-draft.md
//   node report.mjs check --run <folder> [--file <report .md>]
//
// `draft` fills in everything that follows from the run's records: the status, the
// question headings with their findings and pictures, the gaps, the screens, the
// terms and the costs. What needs judgement is marked <<WRITE: ...>>. Replace every
// mark, then put the text in the report.
// `check` reads the report Document (run.json's `document`) unless --file names
// another file, and refuses a report out of order or unsupported by its findings.
import { writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { activeMinutes, evidenceFile, readBrief, readFindings } from "./checks.mjs"
import { isMain, main, need, parseArgs, refuse } from "./lib.mjs"
import { publishedFolder } from "./place.mjs"
import { openPlans, readRegister } from "./register.mjs"
import { SOURCE, STATUS_WORDS, TO_DO, checkReport, readRun } from "./report-check.mjs"

export { SECTIONS, checkReport } from "./report-check.mjs"

const list = (items) =>
  items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`

// ---------------------------------------------------------------- draft

/** A link into the report's copy beside the Document, the folder named after it. */
function pictureLink(copy, finding) {
  const item = (finding.evidence ?? [])[0]
  if (!item) return null
  const caption = typeof item === "object" && item.shows ? item.shows : `<<WRITE: what ${evidenceFile(item)} shows>>`
  return `[${caption}](${copy}/screens/${evidenceFile(item)})`
}

const sourceIn = (text) => text?.match(new RegExp(SOURCE.source, "g"))?.join(", ") ?? null

function statusLines(run, findings, register) {
  const lines = []
  for (const plan of openPlans(register).filter((one) => one.key === run.productKey))
    lines.push(`**OPEN PAID PLAN:** ${plan.product} ${plan.plan}, ${plan.amount} ${plan.currency}, renews ${plan.renewsAt ?? "date not recorded"}.`)
  lines.push(
    run.outcome === "stopped"
      ? `**Stopped** at ${run.stoppedAt ?? run.stage}: ${run.stoppedBecause ?? "<<WRITE: what stopped it>>"}.`
      : run.outcome === "complete"
        ? "**Complete.** Every question in the brief has a finding."
        : "<<WRITE: run run.mjs set --outcome complete|stopped first, then draft again>>",
  )
  lines.push(
    `Product: ${run.product}${run.url ? `, ${run.url}` : ""}. Plan used: ${run.plan ?? "none"}. Account: ${run.account ?? "none"}.`,
  )
  const counts = Object.entries(STATUS_WORDS)
    .map(([status, word]) => [findings.filter((finding) => finding.status === status).length, word.toLowerCase()])
    .filter(([count]) => count > 0)
    .map(([count, word]) => `${count} ${word}`)
  lines.push(`Findings: ${list(counts) || "none"}.`)
  const terms = run.terms ?? {}
  if (terms.automation)
    lines.push(
      `Terms: automated use ${terms.automation === "silent" ? "not mentioned" : terms.automation}${
        terms.decision ? `; the person decided to ${terms.decision}` : ""
      }.${terms.automation === "forbidden" ? " The product may close the account if it notices." : ""}`,
    )
  const handoffs = run.handoffs ?? []
  const declined = handoffs.filter((one) => one.result === "declined")
  lines.push(
    `Hand-offs: ${handoffs.length}${declined.length ? `, ${declined.length} declined (${declined.map((one) => one.what).join("; ")})` : ""}.`,
  )
  return lines
}

export function draft(folder) {
  const run = readRun(folder)
  const brief = readBrief(folder)
  if (brief.errors.length) refuse(brief.errors.join("; "))
  const { findings } = readFindings(folder)
  const of = (questionId) => findings.filter((finding) => finding.questionId === questionId)
  const copy = basename(publishedFolder(run.document ?? `${folder}.md`))
  const out = [`# Test drive: ${run.product}, ${run.startedAt}`, "", "## Status", "", statusLines(run, findings, readRegister()).join("\n"), ""]
  out.push(
    "## Bottom line",
    "",
    `<<WRITE: at most three sentences: what ${run.product} is, the answer that matters most, and what it means for ${brief.compareWith ?? "the project"}. Cite finding ids.>>`,
    "",
    "## What to do",
    "",
  )
  for (const heading of TO_DO)
    out.push(
      `### ${heading}`,
      "",
      `- <<WRITE: ${heading === "Do now" ? "a change to make" : heading === "Consider" ? "an option worth weighing" : "something to keep an eye on"}, because of what was seen (F<n>)>>. Bears on <<WRITE: path of the proposal, spec or document>>.`,
      "",
    )
  if (brief.compareWith) {
    out.push("## Side by side", "", `| Question | ${run.product} | ${brief.compareWith} |`, "|---|---|---|")
    for (const question of brief.questions) {
      const source = sourceIn(question.source) ?? "<<WRITE: `path` or spec it rests on>>"
      out.push(
        `| ${question.id} | <<WRITE: in a few words>> (${of(question.id).map((finding) => finding.id).join(", ") || "F<n>"}) | <<WRITE: in a few words, from the project>> (${source}) |`,
      )
    }
    out.push("")
  }
  out.push("## Answers", "")
  for (const question of brief.questions) {
    const own = of(question.id)
    const statuses = own.map((finding) => `**${STATUS_WORDS[finding.status]}** (${finding.id})`).join("; ")
    out.push(`### ${question.id}. ${question.question}`, "", `<<WRITE: the answer in one or two sentences>> ${statuses}.`)
    const links = [...new Set(own.map((finding) => pictureLink(copy, finding)).filter(Boolean))]
    if (links.length) out.push(links.join(" · "))
    out.push("")
  }
  out.push("## Gaps", "")
  const gaps = findings.filter((finding) => finding.status === "not-reached")
  for (const finding of gaps)
    out.push(`- ${finding.feature}: ${finding.reason} (${finding.id}). Closes with: <<WRITE: what would close it>>. Cost: <<WRITE: time or money>>.`)
  for (const remaining of run.remaining ?? [])
    out.push(`- <<WRITE: from "${remaining}", with its finding id>>. Closes with: <<WRITE>>. Cost: <<WRITE>>.`)
  if (!gaps.length && !(run.remaining ?? []).length) out.push("Nothing.")
  out.push("", "## Appendix", "", "### Screens", "", "| Screen | What it is for | Finding | Picture |", "|---|---|---|---|")
  for (const finding of findings.filter((one) => one.purpose))
    out.push(`| ${finding.feature} | ${finding.purpose} | ${finding.id} | ${pictureLink(copy, finding) ?? ""} |`)
  out.push(
    "",
    "### Prices",
    "",
    "| Plan | Price | Renews | Reached by |",
    "|---|---|---|---|",
    "| <<WRITE: plan>> | <<WRITE: amount and currency>> | <<WRITE: monthly, yearly or never>> | <<WRITE: seen at checkout or inferred from the pricing page>> (F<n>) |",
    "",
    "### Terms",
    "",
  )
  const terms = run.terms ?? {}
  out.push(
    terms.url
      ? `${terms.url}, read ${terms.readAt}. Automated use: ${terms.automation === "silent" ? "not mentioned" : terms.automation}.${
          terms.decision ? ` The person decided to ${terms.decision}.` : ""
        }`
      : "The terms were not read.",
    "",
    "### Costs",
    "",
  )
  const sum = (name) => findings.reduce((total, finding) => total + (finding.cost?.[name] ?? 0), 0)
  const handoffs = run.handoffs ?? []
  const declined = handoffs.filter((one) => one.result === "declined")
  const minutes = activeMinutes(folder, findings)
  out.push(
    "| Minutes | Product credits | Money | Hand-offs |",
    "|---|---|---|---|",
    `| ${minutes?.minutes ?? sum("minutes")} | ${sum("credits")} | ${sum("money")} | ${handoffs.length}, ${declined.length} declined${declined.length ? `: ${declined.map((one) => one.what).join("; ")}` : ""} |`,
    "",
    minutes
      ? `Minutes: time worked, from the driver's log and the findings, ${minutes.from} to ${minutes.to}; a pause counts at most ${minutes.pause} minutes.`
      : "Minutes: the sum of the findings' minutes; the driver's log is too short to time the run.",
    "",
  )
  if (handoffs.length) out.push(`Hand-offs: ${handoffs.map((one) => `${one.what} (${one.result})`).join("; ")}.`, "")
  const file = join(folder, "report-draft.md")
  writeFileSync(file, out.join("\n"))
  return file
}

if (isMain(import.meta.url))
  main(() => {
    const { command, options } = parseArgs(process.argv.slice(2), { run: "string", file: "string" })
    const folder = need(options, "run")
    if (command === "draft") {
      const file = draft(folder)
      process.stdout.write(`Wrote ${file}. Replace every <<WRITE>> mark, then put the text in the report and run report.mjs check.\n`)
      return
    }
    if (command === "check") {
      const errors = checkReport(folder, options.file)
      if (errors.length) refuse(`\n  ${errors.join("\n  ")}`)
      process.stdout.write("ok: the report is in order and every statement has its finding\n")
      return
    }
    refuse("use draft or check")
  })
