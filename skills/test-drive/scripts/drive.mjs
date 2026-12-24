#!/usr/bin/env node
// The skill's own browser driver. It holds the run's limits, so a run never needs a
// driver of its own making:
//
// - It acts only in the test-drive browser that open-browser.mjs starts: the browser
//   it reaches must be the one running on the test-drive profile folder.
// - The run's stage decides what it may do: nothing before the terms, no typing
//   before sign-up, nothing once the run is done.
// - It cannot run code the agent writes and cannot download a file.
// - It never types a stored password where it could be read, never types into a
//   payment field and never clicks a button that pays.
// - A picture blacks out password, code and card fields and any stored secret, goes
//   only into screens/, never replaces a file and carries what it shows.
// - Every command is logged with its time in <run>/actions.jsonl.
//
//   node drive.mjs pages      --run <folder>
//   node drive.mjs controls   --run <folder> [--find <text>] [--page <id>]
//   node drive.mjs text       --run <folder> [--find <text>]
//   node drive.mjs goto       --run <folder> --url <https://...>
//   node drive.mjs click      --run <folder> --ref <e12>
//   node drive.mjs type       --run <folder> --ref <e12> --text "<text>"
//   node drive.mjs type-secret --run <folder> --ref <e12> --secret <NAME from password.mjs>
//   node drive.mjs select     --run <folder> --ref <e12> --option "<option text>"
//   node drive.mjs upload     --run <folder> --ref <e12> --file <name in <run>/uploads/>
//   node drive.mjs scroll     --run <folder> (--by <pixels> | --to top|bottom | --ref <e12>)
//   node drive.mjs key        --run <folder> --key Enter|Escape|Tab|...
//   node drive.mjs shot       --run <folder> --name <q5-validity-result> --shows "<what it shows>"
//        [--expect "<text that must be on screen>"] [--full]
//
// Refs come from the latest `controls` and are checked again before each use: when the
// control at that ref is no longer the one listed, the command refuses.
import { appendFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { join, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { openBrowserSocket, profileFolder } from "./browser.mjs"
import {
  Refusal,
  holdsCardNumber,
  isMain,
  maskCardNumbers,
  need,
  now,
  parseArgs,
  readJson,
  readSecrets,
  refuse,
  writeJson,
} from "./lib.mjs"

const READING = ["pages", "controls", "text", "goto", "scroll", "key", "shot"]
const ALL = [...READING, "click", "type", "type-secret", "select", "upload"]
/** What each stage of the run lets the driver do. */
export const ALLOWED = {
  brief: ["pages"],
  terms: [...READING, "click"],
  "sign-up": ALL,
  map: ALL,
  "deep-tests": ALL,
  report: ["pages", "controls", "text", "goto", "scroll", "key", "click"],
  done: ["pages"],
}
const PAYS = /^\s*(pay\b|pay now|buy now|purchase\b|place (my )?order|complete (my )?(purchase|order|payment)|confirm (and pay|payment|purchase|order)|subscribe now|start (my )?(paid )?subscription)/i
const KEYS = {
  Enter: [13, "\r"],
  Escape: [27],
  Tab: [9],
  Backspace: [8],
  Space: [32, " "],
  ArrowDown: [40],
  ArrowUp: [38],
  ArrowLeft: [37],
  ArrowRight: [39],
  PageDown: [34],
  PageUp: [33],
  Home: [36],
  End: [35],
}

const OPENER = fileURLToPath(new URL("./open-browser.mjs", import.meta.url))
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// ---------------------------------------------------------------- the run

function readRun(folder) {
  const run = readJson(join(folder, "run.json"), null)
  if (!run) refuse(`${folder} holds no run.json; start the run with run.mjs first`)
  return run
}

/** Refuses a command the run's stage or the person's terms decision does not allow. */
export function refuseForStage(run, command) {
  const stage = run.stage
  if (run.terms?.decision === "stop" && command !== "pages")
    refuse("the person decided not to use this product; the run only writes its report now")
  if (!(ALLOWED[stage] ?? []).includes(command))
    refuse(
      `${command} is not allowed at stage ${stage}. ${
        stage === "brief"
          ? "Write the brief and read the terms first."
          : stage === "terms"
            ? "Record the terms and the person's decision, then set the stage to sign-up."
            : stage === "done"
              ? "The run is done."
              : "At the report stage the driver only reads and signs out."
      }`,
    )
}

function log(folder, entry) {
  appendFileSync(join(folder, "actions.jsonl"), `${JSON.stringify({ at: now(), ...entry })}\n`)
}

const stateFile = (folder) => join(folder, "drive-state.json")
const readState = (folder) => readJson(stateFile(folder), {})
const writeState = (folder, state) => writeJson(stateFile(folder), state)

/** Stored secret values, longest first, so a page or a log never shows one. */
function secretValues() {
  return [...readSecrets().values()].filter((value) => value.length >= 8).sort((a, b) => b.length - a.length)
}

export function scrub(text, secrets = secretValues()) {
  let clean = String(text)
  for (const value of secrets) clean = clean.split(value).join("[a stored secret]")
  return maskCardNumbers(clean)
}

// ---------------------------------------------------------------- the browser

async function connect() {
  const address = await openBrowserSocket()
  if (!address) refuse(`the test-drive browser is not open. Open it with: node "${OPENER}"`)
  const socket = new WebSocket(address)
  await new Promise((done, fail) => {
    socket.onopen = done
    socket.onerror = () => fail(new Refusal("could not connect to the test-drive browser"))
  })
  let next = 1
  const waiting = new Map()
  const listeners = new Set()
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id && waiting.has(message.id)) {
      const { done, fail } = waiting.get(message.id)
      waiting.delete(message.id)
      if (message.error) fail(new Error(`${message.error.message}`))
      else done(message.result)
    } else for (const listen of listeners) listen(message)
  }
  const send = (method, params = {}, sessionId) =>
    new Promise((done, fail) => {
      const id = next++
      const timer = setTimeout(() => {
        waiting.delete(id)
        fail(new Refusal(`the browser did not answer ${method} within 30 seconds`))
      }, 30_000)
      waiting.set(id, {
        done: (value) => (clearTimeout(timer), done(value)),
        fail: (error) => (clearTimeout(timer), fail(error)),
      })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  // Downloads are refused while the driver acts; a refused one is reported.
  const refused = []
  listeners.add((message) => {
    if (message.method === "Browser.downloadWillBegin") refused.push(message.params.suggestedFilename)
  })
  await send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true })
  return { send, listeners, refused, close: () => socket.close() }
}

const isPage = (target) => target.type === "page" && !/^(devtools|chrome-extension):/.test(target.url)

/** The pages an action opened: created during it and not open before it. Turning
 * discovery on reports every open page as created, so those are left out. */
export function newTabs(before, created) {
  const seen = new Set(before)
  return created.filter((target) => {
    if (!isPage(target) || seen.has(target.targetId)) return false
    seen.add(target.targetId)
    return true
  })
}

async function listPages(browser) {
  const { targetInfos } = await browser.send("Target.getTargets")
  return targetInfos.filter(isPage)
}

/** The page the run works in: --page, else the one used last, else the one in front. */
async function attach(browser, folder, choice) {
  const pages = await listPages(browser)
  const state = readState(folder)
  let page
  if (choice) {
    page = pages.find((one) => one.targetId.startsWith(choice.toUpperCase()))
    if (!page) refuse(`no page ${choice}; run pages`)
  } else if (state.page) {
    page = pages.find((one) => one.targetId === state.page)
    if (!page) refuse(`the page used last (${state.page.slice(0, 8)}) is closed; run pages and choose one with --page`)
  } else {
    const visible = []
    for (const one of pages) if ((await probe(browser, one)).front) visible.push(one)
    page = visible[0] ?? pages[0]
    if (!page) refuse("the test-drive browser has no page open; ask the person to open the product in it")
  }
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId: page.targetId, flatten: true })
  if (state.page !== page.targetId) writeState(folder, { page: page.targetId, refs: {} })
  return { browser, sessionId, targetId: page.targetId }
}

/** Commands that send mouse or key input, which only a showing tab receives. */
const INPUT = ["click", "type", "type-secret", "select", "upload", "scroll", "key"]

/** Shows the run's tab when it is hidden, so input sent to it arrives. */
async function toFront(page) {
  const { result } = await page.browser.send(
    "Runtime.evaluate",
    { expression: "document.visibilityState", returnByValue: true },
    page.sessionId,
  )
  if (result.value === "visible") return
  await page.browser.send("Page.bringToFront", {}, page.sessionId)
  await sleep(400)
}

async function probe(browser, target) {
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId: target.targetId, flatten: true })
  try {
    const { result } = await browser.send(
      "Runtime.evaluate",
      { expression: "document.visibilityState", returnByValue: true },
      sessionId,
    )
    return { front: result.value === "visible" }
  } finally {
    await browser.send("Target.detachFromTarget", { sessionId }).catch(() => {})
  }
}

/**
 * Runs `inPage` in a world of its own, so the page's scripts can neither see what
 * is passed in nor change how it runs. The page's DOM is shared; its globals are not.
 */
async function inPageCall(page, request, { byValue = true } = {}) {
  const { send } = page.browser
  const { frameTree } = await send("Page.getFrameTree", {}, page.sessionId)
  const { executionContextId } = await send(
    "Page.createIsolatedWorld",
    { frameId: frameTree.frame.id, worldName: "test-drive" },
    page.sessionId,
  )
  const { result, exceptionDetails } = await send(
    "Runtime.evaluate",
    {
      expression: `(${inPage.toString()})(${JSON.stringify(request)})`,
      contextId: executionContextId,
      returnByValue: byValue,
      awaitPromise: true,
    },
    page.sessionId,
  )
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return byValue ? result.value : result
}

async function settle(page, ms = 1200) {
  await sleep(ms)
  for (let tries = 0; tries < 20; tries += 1) {
    const ready = await inPageCall(page, { kind: "state" }).catch(() => null)
    if (ready?.readyState === "complete") return ready
    await sleep(500)
  }
  return inPageCall(page, { kind: "state" }).catch(() => ({ title: "", url: "" }))
}

// ---------------------------------------------------------------- in the page
// Everything below runs inside the page, in its own world. It is fixed code: the
// agent cannot pass code in, only these requests.

function inPage(request) {
  const SELECTOR = [
    "a[href]", "button", "input:not([type=hidden])", "select", "textarea", "summary",
    "[role=button]", "[role=link]", "[role=tab]", "[role=menuitem]", "[role=menuitemcheckbox]",
    "[role=menuitemradio]", "[role=checkbox]", "[role=radio]", "[role=switch]", "[role=combobox]",
    "[role=option]", "[role=textbox]", "[role=searchbox]", "[contenteditable='']", "[contenteditable=true]",
  ].join(",")
  const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim()
  const short = (value) => {
    const text = clean(value)
    return text.length > 80 ? `${text.slice(0, 77)}...` : text
  }
  function* everything(root) {
    for (const element of root.querySelectorAll("*")) {
      yield element
      if (element.shadowRoot) yield* everything(element.shadowRoot)
    }
  }
  const hints = (element) =>
    `${element.autocomplete ?? ""} ${element.name ?? ""} ${element.id ?? ""} ${element.getAttribute?.("aria-label") ?? ""} ${element.placeholder ?? ""}`
  const isCard = (element) => /cc-|card.?num|card.?number|cvc|cvv|expir|security.?code/i.test(hints(element))
  const isSecret = (element) =>
    (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
    (element.type === "password" || isCard(element) || /one-time-code|otp|one.?time|verification|\bpin\b/i.test(hints(element)))
  const role = (element) => {
    const given = element.getAttribute("role")
    if (given) return given
    const tag = element.tagName
    if (tag === "A") return "link"
    if (tag === "BUTTON" || tag === "SUMMARY") return "button"
    if (tag === "SELECT") return "select"
    if (tag === "TEXTAREA") return "textbox"
    if (tag === "INPUT") {
      const type = element.type
      if (type === "checkbox" || type === "radio" || type === "file") return type
      if (["submit", "button", "reset", "image"].includes(type)) return "button"
      return type === "search" ? "searchbox" : "textbox"
    }
    return "textbox"
  }
  const name = (element) => {
    const label = element.getAttribute("aria-label")
    if (clean(label)) return short(label)
    const by = element.getAttribute("aria-labelledby")
    if (by) {
      const text = by.split(/\s+/).map((id) => element.ownerDocument.getElementById(id)?.innerText ?? "").join(" ")
      if (clean(text)) return short(text)
    }
    if (element.labels?.length) {
      const text = [...element.labels].map((label) => label.innerText).join(" ")
      if (clean(text)) return short(text)
    }
    if (element.tagName === "INPUT" && ["submit", "button", "reset"].includes(element.type)) return short(element.value)
    if (!["INPUT", "SELECT", "TEXTAREA"].includes(element.tagName) && clean(element.innerText)) return short(element.innerText)
    const image = element.querySelector?.("img[alt]")
    return short(element.placeholder || element.title || image?.alt || element.name || element.getAttribute("href") || "")
  }
  const shown = (element) => {
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return false
    const style = getComputedStyle(element)
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0.05
  }
  const where = (element) => {
    if (!shown(element)) return "hidden"
    const rect = element.getBoundingClientRect()
    if (rect.bottom < 0) return "above"
    if (rect.top > innerHeight) return "below"
    return ""
  }
  const listed = (element) =>
    element.matches(SELECTOR) &&
    !element.closest("[aria-hidden=true],[data-test-drive-cover]") &&
    (shown(element) || ["checkbox", "radio", "file"].includes(element.type))
  const controls = () => [...everything(document)].filter(listed)
  const describe = (element) => {
    const out = { role: role(element), name: name(element) }
    if (element.tagName === "INPUT") out.type = element.type
    const valued =
      ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName) &&
      !["submit", "button", "reset", "checkbox", "radio", "file", "image"].includes(element.type)
    if (valued)
      out.value = isSecret(element)
        ? element.value ? "[hidden]" : ""
        : short(element.tagName === "SELECT" ? element.selectedOptions[0]?.text : element.value)
    if (element.type === "checkbox" || element.type === "radio") out.checked = element.checked
    else if (element.hasAttribute("aria-checked")) out.checked = element.getAttribute("aria-checked") === "true"
    if (element.disabled || element.getAttribute("aria-disabled") === "true") out.disabled = true
    out.where = where(element)
    out.secret = isSecret(element)
    out.card = isCard(element)
    return out
  }
  const luhn = (digits) => {
    let sum = 0
    for (let index = 0; index < digits.length; index += 1) {
      let digit = Number(digits[digits.length - 1 - index])
      if (index % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2
      sum += digit
    }
    return sum % 10 === 0
  }
  const holdsCard = (text) => (text.match(/\d(?:[ -]?\d){12,18}/g) ?? []).some((run) => luhn(run.replace(/\D/g, "")))
  /** The deepest elements whose visible text holds `test`. */
  const deepest = (test) => {
    const found = []
    const visit = (element) => {
      if (!test(element.innerText ?? "")) return false
      let inner = false
      for (const child of element.children) if (visit(child)) inner = true
      if (!inner) found.push(element)
      return true
    }
    if (document.body) visit(document.body)
    return found
  }
  const inView = (element) => {
    const rect = element.getBoundingClientRect()
    return shown(element) && rect.bottom > 0 && rect.top < innerHeight
  }

  const kind = request.kind
  if (kind === "state")
    return {
      title: document.title,
      url: location.href,
      readyState: document.readyState,
      scrollY: Math.round(scrollY),
      height: document.documentElement.scrollHeight,
      viewport: innerHeight,
    }
  if (kind === "controls")
    return { title: document.title, url: location.href, controls: controls().map(describe) }
  if (kind === "text") return clean(document.body?.innerText ?? "") && (document.body.innerText ?? "").slice(0, 40000)
  if (kind === "find-text") {
    const needle = clean(request.text).toLowerCase()
    const matches = deepest((text) => clean(text).toLowerCase().includes(needle))
    return { found: matches.length, onScreen: matches.some(inView), shown: matches.some(shown) }
  }
  if (kind === "locate") {
    const all = controls()
    const same = (element) => element && role(element) === request.role && name(element) === request.name
    let element = all[request.index]
    if (!same(element)) {
      const others = all.filter(same)
      element = others.length === 1 ? others[0] : null
    }
    if (!element) return { error: "changed" }
    globalThis.testDriveTarget = element
    let target = element
    if (!shown(element) && element.labels?.length) target = [...element.labels].find(shown) ?? element
    if (request.scroll !== false) target.scrollIntoView({ block: "center", inline: "center" })
    const info = describe(element)
    if (!shown(target)) return { info, error: info.type === "file" ? null : "hidden" }
    const rect = target.getBoundingClientRect()
    const x = rect.left + Math.min(rect.width / 2, 40)
    const y = rect.top + rect.height / 2
    let top = document.elementFromPoint(x, y)
    while (top?.shadowRoot) {
      const inner = top.shadowRoot.elementFromPoint(x, y)
      if (!inner || inner === top) break
      top = inner
    }
    const ours = (node) => node && (target.contains(node) || node.contains(target) || element.contains(node))
    const covered = top && !ours(top) ? short(top.innerText || top.getAttribute("aria-label") || top.tagName) : null
    return { info, x, y, covered }
  }
  const element = globalThis.testDriveTarget
  if (kind === "element") return element
  if (kind === "focus") {
    element.focus()
    if (typeof element.select === "function") element.select()
    else if (element.isContentEditable) {
      const range = document.createRange()
      range.selectNodeContents(element)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
    }
    return { focused: document.activeElement === element || element.contains(document.activeElement) }
  }
  if (kind === "value") {
    const value = element.isContentEditable ? element.innerText : element.value ?? ""
    return isSecret(element) ? { length: value.length } : { value: short(value) }
  }
  if (kind === "choose") {
    const options = [...(element.options ?? [])]
    const wanted = clean(request.option).toLowerCase()
    const option = options.find((one) => clean(one.text).toLowerCase() === wanted)
    if (!option) return { error: "no such option", options: options.map((one) => short(one.text)).slice(0, 40) }
    element.value = option.value
    element.dispatchEvent(new Event("input", { bubbles: true }))
    element.dispatchEvent(new Event("change", { bubbles: true }))
    return { chosen: short(option.text) }
  }
  if (kind === "scroll") {
    const end = request.to === "top" ? 0 : document.documentElement.scrollHeight
    scrollTo({ top: end, behavior: "instant" })
    return { scrollY: Math.round(scrollY) }
  }
  if (kind === "cover") {
    const secrets = request.secrets
    const hide = new Set()
    for (const field of everything(document))
      if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && shown(field))
        if (isSecret(field) || secrets.some((value) => field.value.includes(value)) || holdsCard(field.value ?? ""))
          hide.add(field)
    for (const holder of deepest((text) => secrets.some((value) => text.includes(value)) || holdsCard(text)))
      hide.add(holder)
    for (const target of hide) {
      const rect = target.getBoundingClientRect()
      const cover = document.createElement("div")
      cover.setAttribute("data-test-drive-cover", "")
      cover.style.cssText = `position:absolute;left:${rect.left + scrollX - 2}px;top:${rect.top + scrollY - 2}px;width:${rect.width + 4}px;height:${rect.height + 4}px;background:#000;z-index:2147483647;pointer-events:none`
      document.documentElement.appendChild(cover)
    }
    return { covered: hide.size }
  }
  if (kind === "uncover") {
    for (const cover of document.querySelectorAll("[data-test-drive-cover]")) cover.remove()
    return { ok: true }
  }
  throw new Error(`unknown request ${kind}`)
}

// ---------------------------------------------------------------- commands

const line = (control, ref) => {
  const parts = [`${ref} ${control.role} "${control.name}"`]
  if (control.type && !["text", "submit", "button"].includes(control.type)) parts.push(`type=${control.type}`)
  if (control.value !== undefined && control.value !== "") parts.push(`= "${control.value}"`)
  if (control.checked !== undefined) parts.push(control.checked ? "checked" : "unchecked")
  if (control.disabled) parts.push("disabled")
  if (control.where) parts.push(`(${control.where})`)
  return parts.join(" ")
}

async function controlsCommand(page, folder, options) {
  const { title, url, controls } = await inPageCall(page, { kind: "controls" })
  const secrets = secretValues()
  const refs = {}
  const lines = []
  controls.forEach((control, index) => {
    const ref = `e${index + 1}`
    refs[ref] = { index, role: control.role, name: control.name }
    if (options.find && !control.name.toLowerCase().includes(options.find.toLowerCase())) return
    lines.push(scrub(line(control, ref), secrets))
  })
  writeState(folder, { page: page.targetId, url, refs })
  const shown = lines.slice(0, 250)
  const more = lines.length > shown.length ? [`... ${lines.length - shown.length} more; use --find`] : []
  return [`page: ${scrub(title, secrets)} ${scrub(url, secrets)}`, ...shown, ...more].join("\n")
}

async function textCommand(page, options) {
  const text = scrub(await inPageCall(page, { kind: "text" }))
  if (!options.find) return text.length > 12000 ? `${text.slice(0, 12000)}\n... cut at 12000 characters; use --find` : text
  const lines = text.split("\n")
  const wanted = options.find.toLowerCase()
  const hits = lines.flatMap((one, index) =>
    one.toLowerCase().includes(wanted) ? [lines.slice(Math.max(0, index - 1), index + 2).join("\n")] : [],
  )
  return hits.length ? hits.slice(0, 40).join("\n---\n") : `"${options.find}" is not in the page's text`
}

/** The control a ref names, found again and checked to be the same one. */
async function locate(page, folder, ref) {
  const known = readState(folder).refs?.[ref]
  if (!known) refuse(`${ref} is not from the latest controls on this page; run controls`)
  const found = await inPageCall(page, { kind: "locate", ...known })
  if (found.error === "changed")
    refuse(`${ref} ("${known.name}") is no longer on the page as listed; run controls again`)
  if (found.error === "hidden") refuse(`${ref} ("${known.name}") is not visible; scroll or open what holds it`)
  return { ...found, known }
}

async function click(page, folder, ref) {
  const control = await locate(page, folder, ref)
  if (PAYS.test(control.known.name)) refuse(`"${control.known.name}" pays. Nothing in a test drive pays (limit 2); record the price as a finding.`)
  if (control.covered) refuse(`${ref} is covered by "${control.covered}"; close that first`)
  const { targetInfos } = await page.browser.send("Target.getTargets")
  const before = targetInfos.map((target) => target.targetId)
  const created = []
  const listen = (message) => {
    if (message.method === "Target.targetCreated") created.push(message.params.targetInfo)
  }
  page.browser.listeners.add(listen)
  await page.browser.send("Target.setDiscoverTargets", { discover: true })
  // The move carries no button: a move with the left button held is the start of a
  // drag, and the press and release after it then click nothing.
  for (const [type, button, buttons, clickCount] of [
    ["mouseMoved", "none", 0, 0],
    ["mousePressed", "left", 1, 1],
    ["mouseReleased", "left", 0, 1],
  ])
    await page.browser.send(
      "Input.dispatchMouseEvent",
      { type, x: control.x, y: control.y, button, buttons, clickCount },
      page.sessionId,
    )
  const after = await settle(page)
  page.browser.listeners.delete(listen)
  return { control, after, opened: newTabs(before, created) }
}

async function typeInto(page, folder, ref, text, { secret }) {
  const control = await locate(page, folder, ref)
  const { info } = control
  if (info.card) refuse("that is a payment field. Nothing in a test drive pays (limit 2).")
  if (!["textbox", "searchbox", "combobox"].includes(info.role) && info.type !== "password")
    refuse(`${ref} is a ${info.role}, not a field to type in`)
  if (secret && info.type !== "password")
    refuse("a stored password is typed only into a password field (type=password)")
  if (!secret && info.type === "password")
    refuse("that is a password field: use type-secret --secret <NAME>")
  if (control.covered) refuse(`${ref} is covered by "${control.covered}"; close that first`)
  for (const type of ["mousePressed", "mouseReleased"])
    await page.browser.send(
      "Input.dispatchMouseEvent",
      { type, x: control.x, y: control.y, button: "left", clickCount: 1 },
      page.sessionId,
    )
  const focus = await inPageCall(page, { kind: "focus" })
  if (!focus.focused) refuse(`${ref} did not take the focus; observe the page again`)
  await page.browser.send("Input.insertText", { text }, page.sessionId)
  await sleep(400)
  return { control, value: await inPageCall(page, { kind: "value" }) }
}

async function upload(page, folder, ref, file) {
  const uploads = join(folder, "uploads")
  const path = join(uploads, file)
  if (file.includes("/") || !existsSync(path)) refuse(`${file} is not a file in ${uploads}. Upload only content made for the run.`)
  if (!realpathSync(path).startsWith(realpathSync(uploads) + sep)) refuse(`${file} leads outside ${uploads}`)
  const control = await locate(page, folder, ref)
  if (control.info.type !== "file") refuse(`${ref} is not a file field`)
  const handle = await inPageCall(page, { kind: "element" }, { byValue: false })
  const { node } = await page.browser.send("DOM.describeNode", { objectId: handle.objectId }, page.sessionId)
  await page.browser.send("DOM.setFileInputFiles", { files: [realpathSync(path)], backendNodeId: node.backendNodeId }, page.sessionId)
  return { control, after: await settle(page, 800) }
}

const NAME = /^[a-z0-9][a-z0-9-]{2,60}$/

async function shot(page, folder, options) {
  const name = need(options, "name").replace(/\.jpg$/, "")
  const shows = need(options, "shows")
  if (!NAME.test(name)) refuse("--name is lower case words with hyphens, such as q5-validity-result")
  if (shows.trim().split(/\s+/).length < 3) refuse("--shows says in words what the picture shows")
  const file = join(folder, "screens", `${name}.jpg`)
  if (existsSync(file)) refuse(`screens/${name}.jpg exists; a picture is never replaced. Give this one its own name.`)
  if (options.expect) {
    const found = await inPageCall(page, { kind: "find-text", text: options.expect })
    if (!found.found) refuse(`"${options.expect}" is not on the page; this picture would not show it`)
    if (!options.full && !found.onScreen)
      refuse(`"${options.expect}" is on the page but not on screen; scroll to it (scroll --ref) or use --full`)
  }
  const secrets = secretValues()
  // Move the pointer off the page first: a menu that opens on hover would otherwise
  // cover what the picture is meant to show.
  await page.browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: -1, y: -1 }, page.sessionId)
  await sleep(500)
  let data
  let resized = false
  try {
    await inPageCall(page, { kind: "cover", secrets })
    if (options.full) {
      // Make the window as tall as the page rather than drawing beyond it: some sites
      // keep their menus just outside the window, and a picture beyond it shows them
      // over the content.
      const { cssContentSize, cssLayoutViewport } = await page.browser.send("Page.getLayoutMetrics", {}, page.sessionId)
      resized = true
      await page.browser.send(
        "Emulation.setDeviceMetricsOverride",
        {
          width: Math.round(Math.min(cssLayoutViewport.clientWidth, 2400)),
          height: Math.round(Math.min(cssContentSize.height, 12000)),
          deviceScaleFactor: 0,
          mobile: false,
        },
        page.sessionId,
      )
      await sleep(800)
    }
    ;({ data } = await page.browser.send("Page.captureScreenshot", { format: "jpeg", quality: 80 }, page.sessionId))
  } finally {
    if (resized) await page.browser.send("Emulation.clearDeviceMetricsOverride", {}, page.sessionId).catch(() => {})
    await inPageCall(page, { kind: "uncover" }).catch(() => {})
  }
  mkdirSync(join(folder, "screens"), { recursive: true })
  writeFileSync(file, Buffer.from(data, "base64"), { flag: "wx" })
  return { file: `${name}.jpg`, shows }
}

async function act(command, folder, options) {
  const run = readRun(folder)
  refuseForStage(run, command)
  const browser = await connect()
  try {
    if (command === "pages") {
      const pages = await listPages(browser)
      const current = readState(folder).page
      const lines = []
      for (const one of pages) {
        const marks = [one.targetId === current ? "current" : "", (await probe(browser, one)).front ? "in front" : ""]
          .filter(Boolean)
          .join(", ")
        lines.push(`${one.targetId.slice(0, 8)} ${scrub(one.title)} ${scrub(one.url)}${marks ? ` (${marks})` : ""}`)
      }
      log(folder, { action: "pages" })
      return [`testDriveProfile: true (${profileFolder()})`, ...lines].join("\n")
    }
    const page = await attach(browser, folder, options.page)
    await page.browser.send("Page.enable", {}, page.sessionId)
    // The browser drops mouse and key input sent to a tab that is not showing (another
    // tab in front, or the window hidden): the click "succeeds" and nothing happens.
    if (INPUT.includes(command)) await toFront(page)
    const where = async () => {
      const state = await inPageCall(page, { kind: "state" }).catch(() => ({ title: "", url: "" }))
      return `page: ${scrub(state.title)} ${scrub(state.url)}`
    }
    const downloads = () =>
      browser.refused.length ? [`A download was refused: ${browser.refused.join(", ")}. Note its name in the finding; never open it.`] : []
    if (command === "controls") {
      const out = await controlsCommand(page, folder, options)
      log(folder, { action: "controls", find: options.find })
      return out
    }
    if (command === "text") {
      const out = await textCommand(page, options)
      log(folder, { action: "text", find: options.find })
      return out
    }
    if (command === "goto") {
      const url = need(options, "url")
      if (!/^https?:\/\//.test(url)) refuse("--url is an http or https address")
      await browser.send("Page.navigate", { url }, page.sessionId)
      await settle(page, 1500)
      writeState(folder, { page: page.targetId, refs: {} })
      log(folder, { action: "goto", url: scrub(url) })
      return [await where(), "Run controls before acting on the page."].join("\n")
    }
    if (command === "click") {
      const ref = need(options, "ref")
      const { control, after, opened } = await click(page, folder, ref)
      log(folder, { action: "click", role: control.known.role, name: scrub(control.known.name), url: scrub(after.url) })
      return [
        `clicked ${ref} ${control.known.role} "${scrub(control.known.name)}"`,
        await where(),
        ...opened.map((tab) => `A new tab opened: ${tab.targetId.slice(0, 8)} ${scrub(tab.url)}. Use --page ${tab.targetId.slice(0, 8)} to work in it.`),
        ...downloads(),
      ].join("\n")
    }
    if (command === "type") {
      const text = need(options, "text")
      const secrets = secretValues()
      if (secrets.some((value) => text.includes(value)))
        refuse("that text holds a stored password. Type it with type-secret --secret <NAME>, into a password field only.")
      if (holdsCardNumber(text)) refuse("that looks like a card number. Nothing in a test drive pays (limit 2).")
      const ref = need(options, "ref")
      const { control, value } = await typeInto(page, folder, ref, text, { secret: false })
      const hidden = control.info.secret
      log(folder, { action: "type", role: control.known.role, name: scrub(control.known.name), text: hidden ? "[hidden]" : scrub(text) })
      return `typed into ${ref} "${scrub(control.known.name)}"; it now holds ${value.value !== undefined ? `"${scrub(value.value)}"` : `${value.length} characters`}`
    }
    if (command === "type-secret") {
      const name = need(options, "secret")
      if (!/^TEST_DRIVE_[A-Z0-9_]+_PASSWORD$/.test(name)) refuse("--secret is the NAME password.mjs printed, such as TEST_DRIVE_PIXELBOARD_PASSWORD")
      const value = readSecrets().get(name)
      if (!value) refuse(`${name} is not stored; make it with password.mjs new`)
      const ref = need(options, "ref")
      const { control, value: now } = await typeInto(page, folder, ref, value, { secret: true })
      log(folder, { action: "type-secret", name: scrub(control.known.name), secret: name })
      return `typed ${name} into ${ref} "${control.known.name}" (${now.length} characters; the value is never shown)`
    }
    if (command === "select") {
      const ref = need(options, "ref")
      const control = await locate(page, folder, ref)
      if (control.info.role !== "select") refuse(`${ref} is a ${control.info.role}; click it and choose from the list it opens`)
      if (control.info.card) refuse("that is a payment field. Nothing in a test drive pays (limit 2).")
      const chosen = await inPageCall(page, { kind: "choose", option: need(options, "option") })
      if (chosen.error) refuse(`no option "${options.option}". Options: ${chosen.options.join(" | ")}`)
      log(folder, { action: "select", name: scrub(control.known.name), option: chosen.chosen })
      await settle(page, 600)
      return `chose "${chosen.chosen}" in ${ref} "${control.known.name}"\n${await where()}`
    }
    if (command === "upload") {
      const ref = need(options, "ref")
      const file = need(options, "file")
      const { control } = await upload(page, folder, ref, file)
      log(folder, { action: "upload", name: scrub(control.known.name), file })
      return `uploaded ${file} into ${ref}\n${await where()}`
    }
    if (command === "scroll") {
      if (options.ref) {
        const control = await locate(page, folder, options.ref)
        log(folder, { action: "scroll", to: control.known.name })
      } else if (options.to) {
        if (!["top", "bottom"].includes(options.to)) refuse("--to is top or bottom")
        await inPageCall(page, { kind: "scroll", to: options.to })
        log(folder, { action: "scroll", to: options.to })
      } else {
        const by = Number(need(options, "by"))
        if (!Number.isFinite(by)) refuse("--by is a number of pixels, negative for up")
        const state = await inPageCall(page, { kind: "state" })
        await browser.send(
          "Input.dispatchMouseEvent",
          { type: "mouseWheel", x: 400, y: Math.round(state.viewport / 2), deltaX: 0, deltaY: by },
          page.sessionId,
        )
        log(folder, { action: "scroll", by })
      }
      await sleep(500)
      const state = await inPageCall(page, { kind: "state" })
      return `${await where()}\nscrolled to ${state.scrollY} of ${state.height} (screen ${state.viewport} high). Run controls again for refs on screen.`
    }
    if (command === "key") {
      const key = need(options, "key")
      const known = KEYS[key]
      if (!known) refuse(`--key is one of ${Object.keys(KEYS).join(", ")}`)
      const [code, text] = known
      const common = { key: key === "Space" ? " " : key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
      await browser.send("Input.dispatchKeyEvent", { type: "keyDown", ...common, ...(text ? { text } : {}) }, page.sessionId)
      await browser.send("Input.dispatchKeyEvent", { type: "keyUp", ...common }, page.sessionId)
      await settle(page, 800)
      log(folder, { action: "key", key })
      return [await where(), ...downloads()].join("\n")
    }
    if (command === "shot") {
      const saved = await shot(page, folder, options)
      const state = await inPageCall(page, { kind: "state" }).catch(() => ({ url: "" }))
      log(folder, { action: "shot", file: saved.file, shows: saved.shows, url: scrub(state.url), full: options.full === true })
      return `Saved ${join(folder, "screens", saved.file)}\nIt should show: ${saved.shows}\nRead the picture now and check that it does before a finding cites it.`
    }
    return refuse(`unknown command ${command}`)
  } finally {
    browser.close()
  }
}

async function cli() {
  const { command, options } = parseArgs(process.argv.slice(2), {
    run: "string",
    page: "string",
    find: "string",
    url: "string",
    ref: "string",
    text: "string",
    secret: "string",
    option: "string",
    file: "string",
    by: "string",
    to: "string",
    key: "string",
    name: "string",
    shows: "string",
    expect: "string",
    full: "boolean",
  })
  if (!ALL.includes(command)) refuse(`use one of ${ALL.join(", ")}`)
  const folder = need(options, "run")
  process.stdout.write(`${await act(command, folder, options)}\n`)
}

if (isMain(import.meta.url))
  cli()
    .catch((error) => {
      if (!(error instanceof Refusal)) throw error
      process.stderr.write(`refused: ${error.message}\n`)
      process.exitCode = 1
    })
    .finally(() => setTimeout(() => process.exit(), 50).unref())
