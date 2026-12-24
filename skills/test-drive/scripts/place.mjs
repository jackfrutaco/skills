// Where a run's files live. The working folder sits in the test-drive store, outside
// every checkout, so nothing done to a checkout (a merge, a reset, a clean) removes a
// run in progress. The report's copy sits beside the Document, where its picture
// links point: publish refreshes it from the working folder.
//
// Runs started before the store held them keep their folder beside the Document;
// for those the working folder and the copy are one folder.
import { createHash } from "node:crypto"
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { leakErrors } from "./checks.mjs"
import { readJson, refuse, storeFolder } from "./lib.mjs"

export const runsFolder = () => join(storeFolder(), "runs")

/** The folder beside the report Document that its links point into. */
export function publishedFolder(document) {
  if (typeof document !== "string" || !document.endsWith(".md")) refuse(`${document} is not a Markdown Document (.md)`)
  return document.slice(0, -".md".length)
}

const real = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

const named = (path) =>
  join(runsFolder(), `${basename(publishedFolder(path))}-${createHash("sha256").update(path).digest("hex").slice(0, 8)}`)

/**
 * The working folder of the run whose report is `document`, named from its real path,
 * so `/tmp/x.md` and `/private/tmp/x.md` name one run.
 */
export const workingFolder = (document) => named(real(document))

const isRun = (folder) => existsSync(join(folder, "run.json"))
const listed = (folder) => (existsSync(folder) ? readdirSync(folder).map((name) => join(folder, name)) : [])

/** Stored runs whose report is `document`, however its path is spelled. */
export function runsFor(document) {
  const wanted = real(document)
  return listed(runsFolder()).filter((folder) => {
    if (!isRun(folder)) return false
    const recorded = readJson(join(folder, "run.json"), {}).document
    return typeof recorded === "string" && real(recorded) === wanted
  })
}

/**
 * The run folder for a report Document: the working folder, one named from the path
 * as given, an older run's folder beside it, or any
 * stored run recording the same Document.
 */
export function runFolderOf(document) {
  for (const folder of [workingFolder(document), named(resolve(document)), publishedFolder(document)])
    if (isRun(folder)) return folder
  return runsFor(document)[0] ?? refuse(`no run belongs to ${document}`)
}

/** Every run folder whose report sits in `documents`, in the store or beside the Documents. */
export function runFoldersIn(documents) {
  const wanted = real(documents)
  return [...listed(runsFolder()), ...listed(documents)].filter((folder) => {
    if (!isRun(folder)) return false
    const document = readJson(join(folder, "run.json"), {}).document
    return typeof document === "string" && real(dirname(document)) === wanted
  })
}

/** What the report rests on. The record and the scratch files stay in the working folder. */
const PUBLISHED = ["brief.md", "findings.json", "actions.jsonl"]

/**
 * Copies the brief, the findings, the log and the pictures beside the Document. It
 * refuses, copying nothing, while the run folder holds a stored password or a card number.
 */
export function publish(folder, run) {
  const target = publishedFolder(run.document)
  if (real(folder) === real(target)) return target
  const leaks = leakErrors(folder, null)
  if (leaks.length) refuse(`nothing was copied beside the Document:\n- ${leaks.join("\n- ")}`)
  mkdirSync(join(target, "screens"), { recursive: true })
  for (const name of PUBLISHED)
    if (existsSync(join(folder, name))) copyFileSync(join(folder, name), join(target, name))
  if (existsSync(join(folder, "screens"))) cpSync(join(folder, "screens"), join(target, "screens"), { recursive: true })
  return target
}

/**
 * A picture saved beside the Document (Tatastu's browser tool saves only there)
 * is copied into the working folder, so a finding can cite it.
 */
export function takeInPicture(folder, run, name) {
  if (typeof name !== "string" || !name || name.includes("/") || name.startsWith(".")) return false
  const own = join(folder, "screens", name)
  const saved = run?.document ? join(publishedFolder(run.document), "screens", name) : null
  if (!saved || !existsSync(saved)) return false
  // Only a plain file: a link could point at the secrets file.
  if (!lstatSync(saved).isFile()) refuse(`${saved} is not a plain file; save the picture again`)
  if (existsSync(own)) {
    if (readFileSync(own).equals(readFileSync(saved))) return false
    refuse(
      `${name} is in the run folder and beside the Document with different pictures; give the new one its own name`,
    )
  }
  mkdirSync(dirname(own), { recursive: true })
  copyFileSync(saved, own)
  return true
}

/** Removes a picture from the working folder and from the report's copy. */
export function removePicture(folder, run, name) {
  rmSync(join(folder, "screens", name), { force: true })
  if (run?.document) rmSync(join(publishedFolder(run.document), "screens", name), { force: true })
}
