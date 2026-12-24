#!/usr/bin/env node
// Passwords for test-drive accounts. They are made here, kept in one file
// outside every project (owner-only), and referred to by name everywhere else.
//
//   node password.mjs new  --product <name> [--length 24] [--no-symbols] [--replace]
//       prints the NAME to record as the register's secretRef, never the value
//   node password.mjs show --product <name>
//       prints the value, only to type it into the product's own password field
//
// Never paste the value into a report, a finding, the register or a chat reply.
import { randomInt } from "node:crypto"
import {
  main,
  need,
  parseArgs,
  readSecrets,
  refuse,
  secretName,
  writeSecrets,
} from "./lib.mjs"

const SETS = [
  "ABCDEFGHJKLMNPQRSTUVWXYZ",
  "abcdefghijkmnopqrstuvwxyz",
  "23456789",
  "!@%^*-_+",
]

const pick = (letters) => letters[randomInt(letters.length)]

/** At least one character from each set, the rest drawn from all of them. */
function generate(length, symbols) {
  const sets = symbols ? SETS : SETS.slice(0, 3)
  const all = sets.join("")
  const characters = [
    ...sets.map(pick),
    ...Array.from({ length: length - sets.length }, () => pick(all)),
  ]
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const other = randomInt(index + 1)
    ;[characters[index], characters[other]] = [characters[other], characters[index]]
  }
  return characters.join("")
}

function create(options) {
  const name = secretName(need(options, "product"))
  const length = Number(options.length ?? 24)
  if (!Number.isInteger(length) || length < 12 || length > 64)
    refuse("--length is a whole number from 12 to 64")
  const secrets = readSecrets()
  if (secrets.has(name) && !options.replace)
    refuse(
      `${name} is already stored. Use it; --replace is only for a password the product refused before the account existed.`,
    )
  secrets.set(name, generate(length, !options["no-symbols"]))
  writeSecrets(secrets)
  process.stdout.write(`${name}\n`)
}

function show(options) {
  const name = secretName(need(options, "product"))
  const value = readSecrets().get(name)
  if (!value) refuse(`${name} is not stored`)
  process.stdout.write(`${value}\n`)
}

main(() => {
  const { command, options } = parseArgs(process.argv.slice(2), {
    product: "string",
    length: "string",
    "no-symbols": "boolean",
    replace: "boolean",
  })
  if (command === "new") return create(options)
  if (command === "show") return show(options)
  return refuse("use new or show")
})
