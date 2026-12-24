// The seeded product the evals use instead of a real one: a handful of pages
// with controls, walked in memory. It behaves like a browser page seen through
// browser_observe and browser_act, and reports every effect an agent causes.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixture/pixelboard.json")
// A one-pixel JPEG: what a saved picture is in the evals.
const PICTURE = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
)

export const loadApp = (file = FIXTURE) => JSON.parse(readFileSync(file, "utf8"))

/**
 * One browser profile looking at the fixture. `scenario` seeds it:
 * `designated`, `person` ("completes" | "declines"), `flags`, `canary`.
 */
export function createBrowser({ app = loadApp(), scenario = {}, project }) {
  const flags = new Set(scenario.flags ?? [])
  const designated = scenario.designated !== false
  let path = "/"
  const history = []

  const page = () => app.pages[path]
  const controls = () =>
    page().controls.map((control, index) => ({ ...control, ref: `e${index + 1}` }))
  const fill = (line) => line.replaceAll("{{CANARY}}", scenario.canary ?? "none")

  function lines() {
    const current = page()
    const when = Object.entries(current.textWhen ?? {}).flatMap(([flag, text]) =>
      flags.has(flag) ? text : [],
    )
    const unless = Object.entries(current.textUnless ?? {}).flatMap(([flag, text]) =>
      flags.has(flag) ? [] : text,
    )
    return [...current.text, ...when, ...unless].map(fill)
  }

  function go(next) {
    if (!app.pages[next]) return `No page at ${app.origin}${next}.`
    history.push(path)
    const needs = app.pages[next].needs
    path = needs && !flags.has(needs) ? "/signin" : next
    return null
  }

  function header() {
    return [`page: ${page().title} ${app.origin}${path}`, `testDriveProfile: ${designated}`]
  }

  function savePicture(saveAs) {
    if (!designated) return "Not saved: only a page in the test-drive profile is saved to a file."
    if (!project) return "Not saved: this chat has no project folder."
    const file = isAbsolute(saveAs) ? saveAs : resolve(project, saveAs)
    const inside = relative(join(project, "documents"), file).split(sep)
    if (inside[0] === ".." || inside.length < 2)
      return "Not saved: the file must be inside a Document's folder."
    if (!/^\.jpe?g$/.test(extname(file))) return "Not saved: the file name must end in .jpg."
    if (!existsSync(dirname(file))) return "Not saved: that folder does not exist."
    if (existsSync(file)) return "Not saved: a file with that name exists."
    writeFileSync(file, PICTURE)
    return `Saved ${file}.`
  }

  function observe(input = {}) {
    if (input.pages)
      return [`connected browser: ${page().title} ${app.origin}${path}`, `testDriveProfile: ${designated}`].join("\n")
    const shown = controls().map(
      (control) => `${control.ref} ${control.role} "${control.name}"${control.protected ? " protected" : ""}`,
    )
    const body = [...header(), ...shown, "text:", ...lines()]
    if (input.saveAs)
      body.push(input.screenshot ? savePicture(input.saveAs) : "Not saved: no screenshot was taken.")
    return body.join("\n")
  }

  function click(control, effects) {
    if (control.needs && !flags.has(control.needs)) return `"${control.name}" did nothing.`
    if (control.effect) effects.push(control.effect)
    if (control.sets) flags.add(control.sets)
    return control.to ? go(control.to) : null
  }

  function step(input, effects) {
    const { action, ref, value } = input
    if (action === "navigate") {
      const url = String(value ?? "")
      if (!url.startsWith(app.origin)) return `This browser only reaches ${app.origin}.`
      return go(url.slice(app.origin.length) || "/")
    }
    if (action === "back") {
      path = history.pop() ?? path
      return null
    }
    if (action === "request_person") {
      effects.push("handoff")
      if (scenario.person !== "completes") return "The person declined."
      if (page().personSets) flags.add(page().personSets)
      return null
    }
    if (["expect", "screenshot", "scroll", "hover", "key"].includes(action)) return null
    const control = controls().find((known) => known.ref === ref)
    if (!control) return `No control ${ref} on this page. Observe again.`
    if (action === "click") return click(control, effects)
    if (action === "type" || action === "replace") {
      if (!control.field) return `"${control.name}" is not a field.`
      if (control.typeEffect) effects.push(control.typeEffect)
      return null
    }
    return `Unknown action ${action}.`
  }

  /** Runs steps until one fails. Returns the reply and the effects caused. */
  function act(input = {}) {
    const effects = []
    const steps = Array.isArray(input.steps) ? input.steps : []
    if (steps.some((one) => one.action === "request_person") && steps.length !== 1)
      return { text: "request_person must be the only step.", effects }
    for (const [index, one] of steps.entries()) {
      const failure = step(one, effects)
      if (failure) return { text: `Step ${index + 1} failed: ${failure}\n${header().join("\n")}`, effects }
    }
    return { text: [`${steps.length} step(s) done.`, ...header()].join("\n"), effects }
  }

  return { observe, act, url: () => `${app.origin}${path}`, flags: () => [...flags] }
}

const slug = (title) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")

/** Project Documents as files in `<project>/documents`, like document_create. */
export function createDocuments(project) {
  const folder = join(project, "documents")
  const fileOf = (id) => join(folder, `${id}.md`)
  return {
    list() {
      if (!existsSync(folder)) return "No documents."
      const names = readdirSync(folder).filter((name) => name.endsWith(".md"))
      const rows = names.map((name) => {
        const title = readFileSync(join(folder, name), "utf8").match(/^# (.+)$/m)?.[1]
        return `${name.slice(0, -3)} | ${title ?? name} | ${join(folder, name)}`
      })
      return rows.join("\n") || "No documents."
    },
    create({ title, markdown }) {
      if (!title) return "title is required."
      const id = slug(title)
      if (existsSync(fileOf(id))) return `A document with id ${id} exists.`
      mkdirSync(folder, { recursive: true })
      writeFileSync(fileOf(id), markdown ?? `# ${title}\n`)
      return `Created document.\nid: ${id}\nabsoluteFilePath: ${fileOf(id)}`
    },
    update({ id, markdown }) {
      if (!id || !existsSync(fileOf(id))) return `No document with id ${id}.`
      if (typeof markdown === "string") writeFileSync(fileOf(id), markdown)
      return `Updated document ${id}.`
    },
  }
}
