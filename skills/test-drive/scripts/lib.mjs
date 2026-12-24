// Shared helpers for the test-drive scripts. Node 22+, no dependencies.
import { randomBytes } from "node:crypto"
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** A refusal is an expected answer, not a crash: one line on stderr, exit 1. */
export class Refusal extends Error {}
export const refuse = (message) => {
  throw new Refusal(message)
}

/**
 * True when the module at `url` is the script that was run. Skill installers link a
 * skill's folder into each agent's, so the path run is resolved before it is compared.
 */
export const isMain = (url) =>
  Boolean(process.argv[1]) && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url))

export async function main(run) {
  try {
    await run()
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    process.stderr.write(`refused: ${error.message}\n`)
    process.exitCode = 1
  }
}

/**
 * `spec` maps a flag name to "string", "boolean" or "list" (a flag given more
 * than once). Unknown flags are refused so a typo never drops a value silently.
 */
export function parseArgs(argv, spec) {
  const [command, ...rest] = argv
  const options = {}
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index]
    const name = flag.startsWith("--") ? flag.slice(2) : ""
    const kind = spec[name]
    if (!kind) refuse(`unknown option ${flag}`)
    if (kind === "boolean") {
      options[name] = true
      continue
    }
    const value = rest[(index += 1)]
    if (value === undefined) refuse(`${flag} needs a value`)
    if (kind === "list") options[name] = [...(options[name] ?? []), value]
    else options[name] = value
  }
  return { command, options }
}

export function need(options, name) {
  const value = options[name]
  if (value === undefined || value === "") refuse(`--${name} is required`)
  return value
}

/**
 * Where the register, the passwords and the browser profile live: outside every project.
 * A store made by an early version of this skill stays where it is.
 */
export function storeFolder() {
  if (process.env.TEST_DRIVE_HOME) return process.env.TEST_DRIVE_HOME
  const early = join(homedir(), ".2code", "test-drive")
  return existsSync(early) ? early : join(homedir(), ".test-drive")
}
export const registerFile = () => join(storeFolder(), "register.json")
export const secretsFile = () => join(storeFolder(), "secrets.env")

export function productKey(product) {
  const key = String(product ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!key) refuse("the product needs a name")
  return key
}

export const secretName = (product) =>
  `TEST_DRIVE_${productKey(product).toUpperCase().replace(/-/g, "_")}_PASSWORD`

export const today = () => new Date().toISOString().slice(0, 10)
export const now = () => new Date().toISOString()

export function isDate(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  )
}

function luhn(digits) {
  let sum = 0
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index])
    if (index % 2 === 1) {
      digit *= 2
      if (digit > 9) digit -= 9
    }
    sum += digit
  }
  return sum % 10 === 0
}

/**
 * Groups of digits joined by single spaces or dashes, standing on their own: not
 * joined to letters or underscores, as an order or session id is ("PS1234..." in a
 * payment address is not a card). A card is looked for in every run of whole groups,
 * so a CVC, expiry or order number written beside it does not hide it.
 */
const DIGIT_GROUPS = /(?<![\p{L}\p{N}_])\d+(?:[ -]\d+)*(?![\p{L}\p{N}_])/gu

/** Issuer prefixes and the lengths each issues. Wide on purpose: a miss shows a card. */
const ISSUERS = [
  { prefix: /^4/, lengths: [13, 16, 19] }, // Visa
  { prefix: /^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d\d|27[01]\d|2720)/, lengths: [16] }, // Mastercard
  { prefix: /^220[0-4]/, lengths: [16, 17, 18, 19] }, // Mir
  { prefix: /^3[47]/, lengths: [15] }, // American Express
  { prefix: /^3(0[0-5]|09|[68])/, lengths: [14, 15, 16, 17, 18, 19] }, // Diners
  { prefix: /^35(2[89]|[3-8]\d)/, lengths: [16, 17, 18, 19] }, // JCB
  { prefix: /^(5[06-9]|6\d)/, lengths: [13, 14, 15, 16, 17, 18, 19] }, // Maestro, Discover, UnionPay, RuPay
  { prefix: /^(8[12])/, lengths: [16] }, // RuPay
]

/** True when the digits have a card issuer's prefix and length and pass the check digit. */
export function isCardNumber(run) {
  const digits = String(run).replace(/\D/g, "")
  return (
    ISSUERS.some((issuer) => issuer.prefix.test(digits) && issuer.lengths.includes(digits.length)) &&
    luhn(digits)
  )
}

/** The [start, end) offsets in `text` of each card number, longest first from each group. */
function cardSpans(value) {
  const text = String(value)
  const spans = []
  for (const match of text.matchAll(DIGIT_GROUPS)) {
    const groups = [...match[0].matchAll(/\d+/g)].map((group) => ({
      start: match.index + group.index,
      end: match.index + group.index + group[0].length,
      digits: group[0],
    }))
    for (let first = 0; first < groups.length; first += 1) {
      let found = -1
      let digits = ""
      for (let last = first; last < groups.length && digits.length < 19; last += 1) {
        digits += groups[last].digits
        if (digits.length >= 13 && digits.length <= 19 && isCardNumber(digits)) found = last
      }
      if (found < 0) continue
      // One unbroken block joined by a dash to more digits is an id ("4242...4242-7"),
      // as one joined to letters is; a card written in groups is still a card.
      const joined = (from, to) => from && to && /^-$/.test(text.slice(from.end, to.start))
      if (first === found && (joined(groups[first - 1], groups[first]) || joined(groups[found], groups[found + 1]))) continue
      spans.push([groups[first].start, groups[found].end])
      first = found
    }
  }
  return spans
}

export const holdsCardNumber = (text) => cardSpans(text).length > 0

export function maskCardNumbers(text) {
  let masked = String(text)
  for (const [start, end] of cardSpans(masked).reverse())
    masked = `${masked.slice(0, start)}[a card number]${masked.slice(end)}`
  return masked
}

export function readJson(file, fallback) {
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return refuse(`${file} is not valid JSON; repair it before continuing`)
  }
}

/** Whole-file replace through a temporary file, so a crash leaves the old one. */
export function writeFileSafely(file, text, mode) {
  mkdirSync(dirname(file), { recursive: true })
  if (existsSync(file) && lstatSync(file).isSymbolicLink())
    refuse(`${file} is a link; refusing to write through it`)
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  writeFileSync(temporary, text, mode ? { mode } : undefined)
  renameSync(temporary, file)
  if (mode) chmodSync(file, mode)
}

export const writeJson = (file, value, mode) =>
  writeFileSafely(file, `${JSON.stringify(value, null, 2)}\n`, mode)

/** Passwords by name. Values hold no spaces, quotes, `#` or `=`. */
export function readSecrets() {
  const secrets = new Map()
  if (!existsSync(secretsFile())) return secrets
  for (const line of readFileSync(secretsFile(), "utf8").split("\n")) {
    const at = line.indexOf("=")
    if (at > 0 && !line.startsWith("#"))
      secrets.set(line.slice(0, at), line.slice(at + 1))
  }
  return secrets
}

export function writeSecrets(secrets) {
  mkdirSync(storeFolder(), { recursive: true, mode: 0o700 })
  const lines = [...secrets].map(([name, value]) => `${name}=${value}`)
  writeFileSafely(secretsFile(), `${lines.join("\n")}\n`, 0o600)
}
