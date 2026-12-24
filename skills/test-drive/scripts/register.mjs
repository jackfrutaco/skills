#!/usr/bin/env node
// The register of test-drive accounts and paid plans, one file for every project.
// It holds references to stored secrets, never a password or a card number.
//
//   node register.mjs list [--product <name>]
//   node register.mjs open                      paid plans not yet cancelled
//   node register.mjs name [--set "<name>"]     the name used at sign-up
//   node register.mjs address [--set <email>]   the test-drive mailbox an agent reads
//   node register.mjs identity [--set field=value ...] [--unset field ...]
//                         every answer a sign-up form asks for, such as country=India
//   node register.mjs add --product <name> --url <url> --address <email>
//                         --plan <plan> [--secret-ref NAME] [--trial-ends-at DATE]
//   node register.mjs update --product <name> [--plan] [--address] [--url]
//        [--trial-ends-at] [--amount] [--currency] [--renews-at] [--cancelled-at]
//        [--proof <file>] [--card-ref NAME]
import {
  holdsCardNumber,
  isDate,
  isMain,
  main,
  need,
  parseArgs,
  productKey,
  readJson,
  refuse,
  registerFile,
  today,
  writeJson,
} from "./lib.mjs"

const TEXT = ["url", "address", "plan", "currency", "proof"]
const DATES = ["trialEndsAt", "renewsAt", "cancelledAt"]
const REFS = ["secretRef", "cardRef"]
const FLAGS = {
  product: "string",
  url: "string",
  address: "string",
  plan: "string",
  "secret-ref": "string",
  "trial-ends-at": "string",
  amount: "string",
  currency: "string",
  "renews-at": "string",
  "cancelled-at": "string",
  proof: "string",
  "card-ref": "string",
  set: "string",
}
const camel = (flag) => flag.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())

export function readRegister() {
  const register = readJson(registerFile(), {
    version: 1,
    identity: { name: null },
    accounts: [],
  })
  if (register.version !== 1 || !Array.isArray(register.accounts))
    refuse(`${registerFile()} is not a version 1 register`)
  return register
}

const save = (register) => writeJson(registerFile(), register, 0o600)

export const findAccount = (register, product) =>
  register.accounts.find((account) => account.key === productKey(product))

/** A paid plan is open until it records a cancellation. */
export const openPlans = (register) =>
  register.accounts.filter(
    (account) => account.amount !== undefined && !account.cancelledAt,
  )

function checkedField(name, value) {
  if (![...TEXT, ...DATES, ...REFS, "amount"].includes(name))
    refuse(`the register has no field ${name}`)
  if (holdsCardNumber(value))
    refuse(`${name} looks like a card number; the register never holds one`)
  if (name === "amount") {
    const amount = Number(value)
    if (!Number.isFinite(amount) || amount < 0) refuse("amount must be a number")
    return amount
  }
  if (DATES.includes(name) && !isDate(value))
    refuse(`${name} must be a date such as 2026-11-18`)
  if (REFS.includes(name) && !/^[A-Z][A-Z0-9_]*$/.test(value))
    refuse(`${name} is the NAME of a stored secret, never its value`)
  return value
}

function fieldsFrom(options) {
  const fields = {}
  for (const [flag, value] of Object.entries(options)) {
    if (flag === "product" || flag === "set") continue
    fields[camel(flag)] = checkedField(camel(flag), value)
  }
  return fields
}

function add(options) {
  const register = readRegister()
  const product = need(options, "product")
  for (const required of ["url", "address", "plan"]) need(options, required)
  const existing = findAccount(register, product)
  if (existing)
    refuse(
      `an account at ${existing.product} exists (${existing.address}, plan ${existing.plan}). Use it; a second account is never made.`,
    )
  const account = {
    product,
    key: productKey(product),
    ...fieldsFrom(options),
    createdAt: today(),
  }
  register.accounts.push(account)
  save(register)
  return account
}

function update(options) {
  const register = readRegister()
  const account = findAccount(register, need(options, "product"))
  if (!account) refuse(`no account at ${options.product} is registered`)
  Object.assign(account, fieldsFrom(options))
  if (account.amount !== undefined && !account.currency)
    refuse("a paid plan needs --currency with its --amount")
  save(register)
  return account
}

function name(options) {
  const register = readRegister()
  if (options.set === undefined) {
    if (!register.identity?.name)
      refuse(
        "no sign-up name is set. Ask the person which name to use; do not sign up until they answer.",
      )
    return register.identity.name
  }
  const value = options.set.trim()
  if (!value) refuse("the name is empty")
  register.identity = { ...register.identity, name: value }
  save(register)
  return value
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The test-drive mailbox: an address an agent can read on its own, set by the person. */
function address(options) {
  const register = readRegister()
  if (options.set === undefined) {
    if (!register.identity?.address)
      refuse(
        "no test-drive address is set. Hand the address step to the person; never use their own mail.",
      )
    return register.identity.address
  }
  const value = options.set.trim().toLowerCase()
  if (!EMAIL.test(value)) refuse("the address is not an email address")
  register.identity = { ...register.identity, address: value }
  save(register)
  return value
}

/** Field keys are lowercase words joined by hyphens: "First name" is first-name. */
export const identityKey = (label) =>
  label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
const NEVER_IN_IDENTITY = /pass|pin|card|cvv|cvc|secret|token|ssn|social-security|iban|account-number/

/**
 * The test-drive identity: every answer a sign-up form can ask for, set once by the
 * person and used for every product. One field per key; `name` and `address` are the
 * same values the `name` and `address` commands set.
 */
function identity(options) {
  const register = readRegister()
  const fields = { ...(register.identity ?? {}) }
  for (const pair of options.set ?? []) {
    const at = pair.indexOf("=")
    if (at < 1) refuse(`--set takes field=value, such as country=India; got ${pair}`)
    const key = identityKey(pair.slice(0, at))
    const value = pair.slice(at + 1).trim()
    if (!key || !value) refuse(`--set ${pair} has an empty field or value`)
    if (NEVER_IN_IDENTITY.test(key) || holdsCardNumber(value))
      refuse(`${key} is never stored in the identity; secrets go through password.mjs`)
    if (key === "address" && !EMAIL.test(value)) refuse("the address is not an email address")
    fields[key] = key === "address" ? value.toLowerCase() : value
  }
  for (const label of options.unset ?? []) delete fields[identityKey(label)]
  if (options.set || options.unset) {
    register.identity = fields
    save(register)
  }
  const set = Object.fromEntries(Object.entries(fields).filter(([, value]) => value))
  if (!Object.keys(set).length)
    refuse(
      "no test-drive identity is set. Ask the person for the values once and store them with identity --set field=value.",
    )
  return set
}

const print = (value) =>
  process.stdout.write(
    `${typeof value === "string" ? value : JSON.stringify(value, null, 2)}\n`,
  )

function run() {
  const argv = process.argv.slice(2)
  if (argv[0] === "identity")
    return print(identity(parseArgs(argv, { set: "list", unset: "list" }).options))
  const { command, options } = parseArgs(argv, FLAGS)
  const register = () => readRegister()
  if (command === "list")
    return print(
      options.product
        ? (findAccount(register(), options.product) ?? null)
        : register().accounts,
    )
  if (command === "open") return print(openPlans(register()))
  if (command === "name") return print(name(options))
  if (command === "address") return print(address(options))
  if (command === "add") return print(add(options))
  if (command === "update") return print(update(options))
  return refuse("use list, open, name, address, identity, add or update")
}

if (isMain(import.meta.url)) main(run)
