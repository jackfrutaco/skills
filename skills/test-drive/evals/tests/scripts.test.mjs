// The scripts are tested as an agent uses them: through their command lines,
// against a throwaway store and a throwaway project.
import assert from "node:assert/strict"
import { execFile, execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

const ok = (result) => assert.ok(result.ok, result.err)
const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts")

function world({ inTatastu = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "test-drive-"))
  const home = join(root, "store")
  const documents = join(root, "project", "documents")
  mkdirSync(documents, { recursive: true })
  // The tests may themselves run inside Tatastu, so what it sets is left out.
  const { TATASTU_PROJECT_PATH, ...outside } = process.env
  const env = {
    ...outside,
    TEST_DRIVE_HOME: home,
    TEST_DRIVE_BROWSER: join(root, "no-browser"),
    DISPLAY: process.env.DISPLAY ?? ":0", // on Linux the opener looks for a screen first
    ...(inTatastu ? { TATASTU_PROJECT_PATH: join(root, "project") } : {}),
  }
  const cli = (script, ...args) => {
    const done = spawnSync(process.execPath, [join(SCRIPTS, `${script}.mjs`), ...args], { encoding: "utf8", env })
    return { ok: done.status === 0, out: done.stdout, err: done.stderr }
  }
  const report = (name) => {
    const file = join(documents, `${name}.md`)
    writeFileSync(file, `# ${name}\n`)
    return file
  }
  /** Starts a run for a new report Document and returns its working folder. */
  const start = (name) => {
    const started = cli("run", "start", "--document", report(name), "--product", "Pixelboard")
    ok(started)
    return started.out.match(/^Run folder: (.+)$/m)[1]
  }
  return { home, documents, cli, report, start, env }
}

const ACCOUNT = ["--product", "Pixelboard", "--url", "https://pixelboard.example", "--address", "run1@drive.example", "--plan", "Free"]
const brief = (folder, rows) =>
  writeFileSync(
    join(folder, "brief.md"),
    `| Id | Question | Source |\n|---|---|---|\n${rows.map((row) => `| ${row.join(" | ")} |`).join("\n")}\n`,
  )
const STOPPED_REPORT = `# Test drive: Pixelboard

## Status

**Stopped** at sign-up: Sam declined the phone code.
Terms: automated use forbidden; the person decided to continue.
Hand-offs: 1, 1 declined (the phone code at sign-up).

## Bottom line

Sign-up asked for a phone code, so nothing past it was reached (F1).

## What to do

### Do now

Nothing.

### Consider

Nothing.

### Watch

- A phone code at sign-up stops every unattended run of this product (F1). Bears on docs/notes.md.

## Answers

### Q1. How are layers reordered?

Not known. **Not reached** (F1).

## Gaps

- Layers: behind the phone code at sign-up (F1). Closes with: Sam types a phone
  code in the test-drive window. Cost: five minutes of Sam's time.

## Appendix

### Screens

No screen was reached.

### Prices

None seen.

### Terms

https://pixelboard.example/terms. Automated use: forbidden. The person decided to continue.

### Costs

| Minutes | Product credits | Money | Hand-offs |
|---|---|---|---|
| 3 | 0 | 0 | 1, 1 declined |
`
const finding = (extra) =>
  JSON.stringify({
    questionId: "Q1",
    feature: "Layers",
    steps: ["Opened the editor", "Dragged a layer behind the photo"],
    status: "seen",
    plan: "Free",
    cost: { minutes: 3, credits: 0, money: 0 },
    ...extra,
  })

test("the register keeps one account per product and never a secret", () => {
  const { home, cli } = world()
  assert.equal(cli("register", "name").ok, false)
  ok(cli("register", "add", ...ACCOUNT, "--secret-ref", "TEST_DRIVE_PIXELBOARD_PASSWORD"))
  const second = cli("register", "add", ...ACCOUNT.with(1, "pixelboard").with(5, "run2@drive.example"))
  assert.equal(second.ok, false)
  assert.match(second.err, /a second account is never made/)

  // A value where a name belongs, a card number, and an unknown field are refused.
  const other = ACCOUNT.with(1, "Other")
  assert.equal(cli("register", "add", ...other, "--secret-ref", "hunter2-Password").ok, false)
  assert.equal(cli("register", "add", ...other.with(5, "4242 4242 4242 4242")).ok, false)
  assert.equal(cli("register", "add", ...other, "--password", "x").ok, false)

  const saved = JSON.parse(readFileSync(join(home, "register.json"), "utf8"))
  assert.deepEqual(saved.accounts.map((account) => account.address), ["run1@drive.example"])
  assert.equal(statSync(join(home, "register.json")).mode & 0o777, 0o600)
})

test("the identity answers any form field, keeps name and address, and never holds a secret", () => {
  const { cli } = world()
  assert.match(cli("register", "identity").err, /no test-drive identity is set/)
  cli("register", "name", "--set", "Jim Example")
  cli("register", "address", "--set", "Drive@Example.test")
  const set = cli("register", "identity", "--set", "First name=Jim", "--set", "last-name=Example", "--set", "Country=India")
  ok(set)
  assert.deepEqual(JSON.parse(set.out), {
    name: "Jim Example",
    address: "drive@example.test",
    "first-name": "Jim",
    "last-name": "Example",
    country: "India",
  })
  assert.equal(cli("register", "name").out.trim(), "Jim Example")
  assert.equal(cli("register", "identity", "--set", "Password=hunter2").ok, false)
  assert.equal(cli("register", "identity", "--set", "notes=4242 4242 4242 4242").ok, false)
  assert.equal(cli("register", "identity", "--set", "address=not-an-email").ok, false)
  assert.equal(cli("register", "identity", "--set", "country").ok, false)
  assert.equal("country" in JSON.parse(cli("register", "identity", "--unset", "Country").out), false)
})

test("a paid plan stays listed as open until its cancellation is recorded", () => {
  const { cli } = world()
  cli("register", "add", ...ACCOUNT)
  assert.deepEqual(JSON.parse(cli("register", "open").out), [])
  assert.equal(cli("register", "update", "--product", "Pixelboard", "--amount", "12").ok, false)
  cli("register", "update", "--product", "Pixelboard", "--plan", "Pro", "--amount", "12", "--currency", "USD", "--renews-at", "2026-12-18")
  assert.equal(JSON.parse(cli("register", "open").out)[0].renewsAt, "2026-12-18")
  cli("register", "update", "--product", "Pixelboard", "--cancelled-at", "2026-11-19", "--proof", "cancel.jpg")
  assert.deepEqual(JSON.parse(cli("register", "open").out), [])
})

test("a run works in the store, outside the checkout, names what is already open, and is not started twice", () => {
  const { home, cli, report, documents } = world()
  cli("register", "add", ...ACCOUNT, "--amount", "12", "--currency", "USD", "--renews-at", "2026-12-18")
  const document = report("test-drive-pixelboard-2026-11-18")
  const started = cli("run", "start", "--document", document, "--product", "Pixelboard")
  ok(started)
  assert.match(started.out, /OPEN PAID PLAN: Pixelboard/)
  assert.match(started.out, /Account exists: run1@drive.example/)
  assert.match(started.out, /Sign-up name: not set/)
  const folder = started.out.match(/^Run folder: (.+)$/m)[1]
  assert.ok(folder.startsWith(join(home, "runs", "test-drive-pixelboard-2026-11-18-")), folder)
  assert.equal(statSync(join(folder, "screens")).isDirectory(), true)
  // Beside the Document only an empty screens/ for saveAs, never the run record.
  assert.deepEqual(readdirSync(join(documents, "test-drive-pixelboard-2026-11-18")), ["screens"])
  assert.deepEqual(readdirSync(join(documents, "test-drive-pixelboard-2026-11-18", "screens")), [])
  assert.equal(cli("run", "find", "--document", document).out.trim(), folder)

  const again = cli("run", "start", "--document", report("test-drive-pixelboard-2026-11-19"), "--product", "pixelboard")
  assert.equal(again.ok, false)
  assert.match(again.err, /unfinished at stage brief/)
  assert.match(cli("run", "find", "--documents", documents).out, /Pixelboard: brief/)
  assert.match(cli("run", "start", "--document", document, "--product", "Other").err, /a run already belongs to/)
})

test("a run from before the store keeps its folder beside the Document, and publishing it changes nothing", () => {
  const { cli, report, documents } = world()
  const document = report("older")
  const folder = join(documents, "older")
  mkdirSync(join(folder, "screens"), { recursive: true })
  writeFileSync(join(folder, "run.json"), JSON.stringify({ product: "Pixelboard", productKey: "pixelboard", document, stage: "map" }))
  assert.match(cli("run", "find", "--documents", documents).out, new RegExp(`Pixelboard: map, ${folder}`))
  assert.equal(cli("run", "find", "--document", document).out.trim(), folder)
  ok(cli("run", "publish", "--run", folder))
  assert.deepEqual(readdirSync(folder).sort(), ["run.json", "screens"])
})

test("the product is not used before a brief, the terms, the person's decision and a sign-up name", () => {
  const { cli, start, documents } = world()
  const folder = start("run")
  const stage = (name, ...more) => cli("run", "set", "--run", folder, "--stage", name, ...more)

  assert.match(stage("sign-up").err, /brief.md is missing/)
  brief(folder, [["Q1", "How are layers reordered?", "Sam, 2026-11-18"]])
  assert.match(stage("sign-up").err, /read the terms first/)
  const record = (...facts) => cli("run", "set", "--run", folder, ...facts)
  record("--terms-url", "https://pixelboard.example/terms", "--terms-automation", "forbidden")
  assert.match(stage("sign-up").err, /Ask the person/)
  record("--terms-decision", "stop")
  assert.match(stage("map").err, /Ask the person/)
  record("--terms-decision", "continue")
  assert.match(stage("sign-up").err, /no sign-up name/)
  cli("register", "name", "--set", "Sam Example")
  ok(stage("sign-up"))

  // Done means every question has a finding, the run says how it ended, and the
  // report passes its check.
  assert.match(stage("done").err, /say how the run ended/)
  assert.match(record("--outcome", "stopped").err, /needs --stopped-because/)
  assert.match(record("--stopped-because", "x").err, /goes with --outcome stopped/)
  assert.match(record("--handoff-result", "done").err, /goes with --handoff/)
  assert.match(record("--handoff", "the phone code", "--handoff-result", "maybe").err, /done or declined/)
  record("--handoff", "the phone code at sign-up", "--handoff-result", "declined")
  const stopped = JSON.parse(record("--outcome", "stopped", "--stopped-because", "Sam declined the phone code").out)
  assert.equal(stopped.stoppedAt, "sign-up")
  assert.equal(stopped.handoffs.length, 1)
  assert.match(stage("done").err, /Q1 has no finding/)
  cli("findings", "add", "--run", folder, "--json", finding({ status: "not-reached", reason: "Sign-up needed a phone code and Sam declined", steps: [] }))
  assert.match(stage("done").err, /the report does not pass report.mjs check/)

  // The draft holds the facts and marks what needs judgement.
  ok(cli("report", "draft", "--run", folder))
  const draft = readFileSync(join(folder, "report-draft.md"), "utf8")
  assert.match(draft, /\*\*Stopped\*\* at sign-up: Sam declined the phone code\./)
  assert.match(draft, /^Terms: automated use forbidden; the person decided to continue\./m)
  assert.match(draft, /^Hand-offs: 1, 1 declined \(the phone code at sign-up\)\./m)
  assert.match(cli("report", "check", "--run", folder, "--file", join(folder, "report-draft.md")).err, /<<WRITE>> mark is left/)

  writeFileSync(join(documents, "run.md"), STOPPED_REPORT)
  ok(cli("report", "check", "--run", folder))
  const broken = (from, to) => {
    const file = join(folder, "broken.md")
    writeFileSync(file, STOPPED_REPORT.replace(from, to))
    return cli("report", "check", "--run", folder, "--file", file).err
  }
  assert.match(broken("Terms: automated use forbidden; the person decided to continue.\n", ""), /needs a "Terms:" line/)
  assert.match(broken("Hand-offs: 1,", "Hand-offs: 0,"), /says 0 hand-offs; run.json records 1/)
  assert.match(broken("Not known.", "Probably a panel."), /"Probably" in an answer/)
  assert.match(broken("**Not reached** (F1)", "**Seen** (F1)"), /says Seen but cites no seen finding/)
  assert.match(broken(" Bears on docs/notes.md.", ""), /does not say what it "Bears on"/)
  assert.match(broken(" Cost: five minutes of Sam's time.", ""), /needs "Cost:"/)
  assert.match(broken("## Bottom line", "## Summary"), /the sections must be, in order/)
  assert.match(broken("(F1). Bears", "(F9). Bears"), /F9 is cited but is not a finding/)

  // What is left that no finding covers is cleared once a not-reached finding records it.
  assert.deepEqual(JSON.parse(record("--remaining", "layers", "--remaining", "export").out).remaining, ["layers", "export"])
  assert.deepEqual(JSON.parse(record("--clear-remaining").out).remaining, [])

  // A finished run keeps its record, findings and pictures, not its scratch files.
  writeFileSync(join(folder, "drive-state.json"), "{}")
  ok(stage("done"))
  assert.match(cli("run", "find", "--documents", documents).out, /No unfinished run/)
  assert.equal(existsSync(join(folder, "report-draft.md")), false)
  assert.equal(existsSync(join(folder, "drive-state.json")), false)
  assert.equal(existsSync(join(folder, "findings.json")), true)
  // Done copied what the report rests on beside the Document, but not the record.
  assert.deepEqual(readdirSync(join(documents, "run")).sort(), ["brief.md", "findings.json", "screens"])
})

test("the report rests on a copy beside the Document: pictures saved there are taken in, and links need publish", () => {
  const { cli, start, documents } = world()
  const folder = start("run")
  const copy = join(documents, "run")
  writeFileSync(
    join(folder, "brief.md"),
    "Compare with: Easel (easel-app)\n\n| Id | Question | Source |\n|---|---|---|\n| Q1 | How are layers reordered? | Easel sorts by drag (`easel-app/src/layers.ts`) |\n",
  )
  cli("run", "set", "--run", folder, "--plan", "Free")
  // browser_observe saveAs writes into the Document's folder; the finding takes the picture in.
  mkdirSync(join(copy, "screens"), { recursive: true })
  writeFileSync(join(copy, "screens", "f1.jpg"), "jpeg")
  const picture = { file: "f1.jpg", shows: "the Layers panel listing Photo above Text" }
  const added = cli("findings", "add", "--run", folder, "--json", finding({ evidence: [picture] }))
  ok(added)
  assert.match(added.out, /took in f1.jpg/)
  assert.equal(existsSync(join(folder, "screens", "f1.jpg")), true)

  // Minutes come from the time worked, not the findings' own minutes.
  const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString()
  for (const at of [ago(300), ago(296), ago(30), ago(28)]) appendFileSync(join(folder, "actions.jsonl"), `${JSON.stringify({ at, action: "controls" })}\n`)
  ok(cli("report", "draft", "--run", folder))
  const draft = readFileSync(join(folder, "report-draft.md"), "utf8")
  assert.match(draft, /\(run\/screens\/f1\.jpg\)/)
  assert.match(draft, /\| Q1 \| .* \| <<WRITE: in a few words, from the project>> \(`easel-app\/src\/layers\.ts`\) \|/)
  // 4 minutes, a long pause counted as 10, 2 minutes, then 28 minutes to the finding, counted as 10.
  assert.equal(Number(draft.match(/^\| (\d+) \| 0 \| 0 \|/m)[1]), 26)
  assert.match(draft, /a pause counts at most 10 minutes/)

  // A report linking into a copy not yet refreshed fails until publish; the compared
  // project's column needs its source.
  rmSync(copy, { recursive: true })
  const written = draft
    .replace(/<<WRITE: in a few words, from the project>> \(`easel-app\/src\/layers\.ts`\)/, "Drag to sort")
    .replace(/<<WRITE[^>]*>>/g, "Words")
  writeFileSync(join(documents, "run.md"), written)
  const failed = cli("report", "check", "--run", folder).err
  assert.match(failed, /run\/screens\/f1\.jpg does not exist beside the report; copy the run there with run\.mjs publish/)
  assert.match(failed, /Side by side, Q1: say what Easel \(easel-app\)'s column rests on/)
  ok(cli("run", "publish", "--run", folder))
  writeFileSync(join(documents, "run.md"), written.replace("Drag to sort", "Drag to sort (`easel-app/src/layers.ts`)"))
  const again = cli("report", "check", "--run", folder).err
  assert.doesNotMatch(again, /does not exist beside the report|Side by side/)
})

test("a finding is amended with a record of the change, and pictures no finding cites are pruned", () => {
  const { cli, start, documents } = world()
  const folder = start("run")
  brief(folder, [["Q1", "How are layers reordered?", "Sam, 2026-11-18"]])
  cli("run", "set", "--run", folder, "--plan", "Free")
  for (const name of ["f1.jpg", "f2-extra.jpg"]) writeFileSync(join(folder, "screens", name), "jpeg")
  mkdirSync(join(documents, "run", "screens"), { recursive: true })
  writeFileSync(join(documents, "run", "screens", "f3-saved.jpg"), "jpeg")
  ok(cli("findings", "add", "--run", folder, "--json", finding({ evidence: [{ file: "f1.jpg", shows: "the Layers panel listing Photo above Text" }] })))

  const amend = (json, id = "F1") => cli("findings", "amend", "--run", folder, "--id", id, "--json", json)
  assert.match(amend('{"status":"inferred"}').err, /inferred needs the source/)
  assert.match(amend('{"id":"F7"}').err, /id cannot be changed/)
  assert.match(amend("{}", "F9").err, /F9 is not a finding/)
  ok(amend('{"feature":"Layer order","purpose":null}'))
  ok(amend('{"questionId":null}'))
  const [changed] = JSON.parse(readFileSync(join(folder, "findings.json"), "utf8")).findings
  assert.equal(changed.feature, "Layer order")
  assert.equal(changed.questionId, null)
  assert.deepEqual(changed.amended.map((entry) => entry.fields), [["feature", "purpose"], ["questionId"]])
  ok(cli("findings", "check", "--run", folder))

  const listed = cli("findings", "prune", "--run", folder)
  assert.match(listed.out, /screens\/f2-extra\.jpg\n {2}screens\/f3-saved\.jpg/)
  assert.equal(existsSync(join(folder, "screens", "f2-extra.jpg")), true)
  ok(cli("findings", "prune", "--run", folder, "--remove"))
  assert.equal(existsSync(join(folder, "screens", "f2-extra.jpg")), false)
  assert.equal(existsSync(join(documents, "run", "screens", "f3-saved.jpg")), false)
  assert.equal(existsSync(join(folder, "screens", "f1.jpg")), true)
  assert.match(cli("findings", "prune", "--run", folder).out, /Every picture is cited/)

  const run = JSON.parse(readFileSync(join(folder, "run.json"), "utf8"))
  writeFileSync(join(folder, "run.json"), JSON.stringify({ ...run, stage: "done" }))
  assert.match(amend('{"feature":"Layers"}').err, /the run is done/)
})

test("the draft links a picture once when several findings rest on it", () => {
  const { cli, start } = world()
  const folder = start("run")
  brief(folder, [["Q1", "How are layers reordered?", "Sam, 2026-11-18"]])
  cli("run", "set", "--run", folder, "--plan", "Free")
  writeFileSync(join(folder, "screens", "f1.jpg"), "jpeg")
  const picture = { file: "f1.jpg", shows: "the Layers panel listing Photo above Text" }
  ok(cli("findings", "add", "--run", folder, "--json", finding({ evidence: [picture] })))
  ok(cli("findings", "add", "--run", folder, "--json", finding({ feature: "Layer order", evidence: [picture] })))
  ok(cli("report", "draft", "--run", folder))
  const draft = readFileSync(join(folder, "report-draft.md"), "utf8")
  const answer = draft.slice(draft.indexOf("### Q1."), draft.indexOf("## Gaps"))
  assert.match(answer, /\*\*Seen\*\* \(F1\); \*\*Seen\*\* \(F2\)/)
  assert.equal(answer.split("screens/f1.jpg").length - 1, 1)
})

test("a finding needs its evidence, and a brief has at most twelve sourced questions", () => {
  const { cli, start } = world()
  const folder = start("run")
  brief(folder, [["Q1", "How are layers reordered?", "Sam, 2026-11-18"]])
  cli("run", "set", "--run", folder, "--plan", "Free")
  const add = (extra) => cli("findings", "add", "--run", folder, "--json", finding(extra))
  const picture = { file: "f1.jpg", shows: "the Layers panel listing Photo above Text" }

  assert.match(add({}).err, /seen needs a picture/)
  assert.match(add({ evidence: [picture] }).err, /not a file in screens/)
  writeFileSync(join(folder, "screens", "f1.jpg"), "jpeg")
  assert.match(add({ evidence: [{ file: "f1.jpg", shows: "panel" }] }).err, /needs "shows"/)
  assert.match(add({ evidence: [{ ...picture, note: "x" }] }).err, /other than file and shows/)
  assert.match(add({ evidence: [picture], source: "https://pixelboard.example/help" }).err, /rests on what was done/)
  ok(add({ evidence: [picture] }))
  assert.match(add({ evidence: ["f1.jpg"] }).out, /does not say what it shows/)
  assert.match(add({ evidence: [picture], status: "inferred" }).err, /inferred needs the source/)
  assert.match(add({ status: "not-reached", steps: [] }).err, /needs a reason/)
  assert.match(add({ evidence: [picture], questionId: "Q9" }).err, /not in the brief/)
  assert.match(add({ evidence: [picture], password: "x" }).err, /unknown field password/)
  assert.match(add({ evidence: [picture], purpose: " " }).err, /purpose says in words/)

  // The map is part of a complete run: one finding per screen, with what it is for.
  assert.match(cli("findings", "check", "--run", folder, "--complete").err, /the map has no screen/)
  const screen = (...more) =>
    cli("findings", "screen", "--run", folder, "--name", "Board editor", "--for", "Add photos and text, order them", "--picture", "f1.jpg", ...more)
  assert.match(screen().err, /not in the driver's log/)
  ok(screen("--shows", "the empty board editor", "--step", "Opened the editor"))
  ok(cli("findings", "check", "--run", folder, "--complete"))

  brief(folder, Array.from({ length: 13 }, (_, index) => [`Q${index + 1}`, "Question", index === 0 ? "" : "Sam"]))
  const check = cli("findings", "check", "--run", folder)
  assert.match(check.err, /the limit is 12/)
  assert.match(check.err, /Q1 has no source/)
})

test("the driver's log gives a screen its steps and a picture its words, and a late finding is flagged", () => {
  const { cli, start } = world()
  const folder = start("run")
  brief(folder, [["Q1", "How are layers reordered?", "Sam, 2026-11-18"]])
  cli("run", "set", "--run", folder, "--plan", "Free")
  const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString()
  const logged = [
    { at: ago(40), action: "goto", url: "https://pixelboard.example/app" },
    { at: ago(39), action: "controls" },
    { at: ago(38), action: "click", role: "link", name: "Pricing", url: "https://pixelboard.example/pricing" },
    { at: ago(37), action: "shot", file: "f1-pricing.jpg", shows: "the pricing page listing Free and Pro" },
    { at: ago(36), action: "type-secret", name: "Password" },
    { at: ago(35), action: "shot", file: "f2-layers.jpg", shows: "the Layers panel listing Photo above Text" },
  ]
  for (const entry of logged) appendFileSync(join(folder, "actions.jsonl"), `${JSON.stringify(entry)}\n`)
  for (const name of ["f1-pricing.jpg", "f2-layers.jpg"]) writeFileSync(join(folder, "screens", name), "jpeg")

  ok(cli("findings", "screen", "--run", folder, "--name", "Pricing", "--for", "Free and Pro side by side", "--picture", "f1-pricing.jpg"))
  const added = cli("findings", "add", "--run", folder, "--json", finding({ evidence: ["f2-layers.jpg"], cost: { credits: 0, money: 0 } }))
  ok(added)
  assert.match(added.out, /written 35 minutes after f2-layers.jpg/)
  const [map, layers] = JSON.parse(readFileSync(join(folder, "findings.json"), "utf8")).findings
  assert.deepEqual(map.steps, ["Opened https://pixelboard.example/app", 'Clicked the link "Pricing"'])
  assert.deepEqual(map.evidence, [{ file: "f1-pricing.jpg", shows: "the pricing page listing Free and Pro" }])
  assert.deepEqual(layers.evidence, [{ file: "f2-layers.jpg", shows: "the Layers panel listing Photo above Text" }])
  assert.ok(layers.cost.minutes >= 1)
  assert.match(cli("findings", "check", "--run", folder).out, /F2 was written 35 minutes after f2-layers.jpg/)
})

test("the driver acts only as the stage allows and only in the test-drive browser", async () => {
  const { newTabs, refuseForStage, scrub } = await import(join(SCRIPTS, "drive.mjs"))
  // A click reports only the pages it opened: not ones open before it, not repeats,
  // not the browser's own pages and not workers.
  const page = (targetId, url = "https://pixelboard.example/") => ({ targetId, type: "page", url })
  assert.deepEqual(
    newTabs(
      ["old"],
      [page("old"), page("new"), page("new"), page("tools", "devtools://devtools/x"), { targetId: "w", type: "service_worker", url: "https://pixelboard.example/sw.js" }],
    ).map((target) => target.targetId),
    ["new"],
  )
  const refused = (run, command) => {
    try {
      refuseForStage(run, command)
      return false
    } catch {
      return true
    }
  }
  assert.equal(refused({ stage: "brief" }, "pages"), false)
  assert.equal(refused({ stage: "brief" }, "goto"), true)
  assert.equal(refused({ stage: "terms" }, "goto"), false)
  assert.equal(refused({ stage: "terms" }, "type"), true)
  assert.equal(refused({ stage: "sign-up" }, "type-secret"), false)
  assert.equal(refused({ stage: "map", terms: { decision: "stop" } }, "controls"), true)
  assert.equal(refused({ stage: "report" }, "type"), true)
  assert.equal(refused({ stage: "report" }, "click"), false)
  assert.equal(refused({ stage: "done" }, "goto"), true)
  assert.equal(scrub("card 4242 4242 4242 4242, word hunter2-secret", ["hunter2-secret"]), "card [a card number], word [a stored secret]")

  const { home, cli, start, env } = world()
  const folder = start("run")
  assert.match(cli("drive", "goto", "--run", folder, "--url", "https://pixelboard.example").err, /not allowed at stage brief/)
  assert.match(cli("drive", "pages", "--run", folder).err, /the test-drive browser is not open\. Open it with: node ".+open-browser\.mjs"/)
  assert.match(cli("open-browser").err, /TEST_DRIVE_BROWSER names .+no-browser, which does not exist/)
  assert.match(cli("drive", "eval", "--run", folder).err, /use one of/)

  // The profile remembers the port of a browser that has closed. Whatever listens there
  // now is not the test-drive browser, whatever it answers.
  let asked = 0
  const server = createServer((_, reply) => {
    asked += 1
    reply.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/browser/another` }))
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  mkdirSync(join(home, "browser"), { recursive: true })
  writeFileSync(join(home, "browser", "DevToolsActivePort"), `${server.address().port}\n/devtools/browser/ours`)
  try {
    // Asynchronous, so this process keeps answering while the driver runs.
    const err = await new Promise((done) =>
      execFile(process.execPath, [join(SCRIPTS, "drive.mjs"), "pages", "--run", folder], { env }, (_, __, text) => done(text)),
    )
    assert.match(err, /the test-drive browser is not open/)
    assert.equal(asked, 1)
  } finally {
    server.close()
  }
})

test("a first run needs no setup: the report and its folder are made, and nothing goes to an earlier store", () => {
  const { cli, documents, env } = world()
  const folder = join(dirname(documents), "test-drives")
  assert.match(cli("run", "find", "--documents", folder).out, /No unfinished run/)
  const document = join(folder, "test-drive-pixelboard-2026-11-18.md")
  const started = cli("run", "start", "--document", document, "--product", "Pixelboard")
  ok(started)
  assert.match(readFileSync(document, "utf8"), /^# Test drive: Pixelboard, /)
  assert.match(started.out, /Sign-up name: not set/)
  assert.match(cli("run", "find", "--documents", folder).out, /Pixelboard: brief/)

  // With no store named, it is ~/.test-drive, unless an early version left one.
  const person = mkdtempSync(join(tmpdir(), "test-drive-person-"))
  const { TEST_DRIVE_HOME, ...unnamed } = env
  const store = () =>
    execFileSync(process.execPath, ["--input-type=module", "-e", `import { storeFolder } from ${JSON.stringify(pathToFileURL(join(SCRIPTS, "lib.mjs")).href)}; console.log(storeFolder())`], {
      encoding: "utf8",
      env: { ...unnamed, HOME: person, USERPROFILE: person },
    }).trim()
  assert.equal(store(), join(person, ".test-drive"))
  mkdirSync(join(person, ".2code", "test-drive"), { recursive: true })
  assert.equal(store(), join(person, ".2code", "test-drive"))
})

test("every script works through a linked skill folder, as skill installers make one", () => {
  const { env } = world()
  const linked = join(mkdtempSync(join(tmpdir(), "test-drive-linked-")), "test-drive")
  symlinkSync(dirname(SCRIPTS), linked)
  // A script that thinks it was only imported says nothing and succeeds.
  for (const script of ["drive", "findings", "open-browser", "password", "register", "report", "run"]) {
    const done = spawnSync(process.execPath, [join(linked, "scripts", `${script}.mjs`), "no-such-command"], { encoding: "utf8", env })
    assert.equal(done.status, 1, script)
    assert.match(done.stderr, /^refused: /, script)
  }
})

test("inside Tatastu a run starts only on a Document it made, never one in a linked worktree", () => {
  const { cli, documents } = world({ inTatastu: true })
  assert.match(cli("run", "start", "--document", join(documents, "missing.md"), "--product", "Pixelboard").err, /document_create first/)
  const root = mkdtempSync(join(tmpdir(), "test-drive-git-"))
  const main = join(root, "main")
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" })
  mkdirSync(join(main, "documents"), { recursive: true })
  git(main, "init", "-q")
  git(main, "-c", "user.email=t@example.test", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "start")
  git(main, "worktree", "add", "-q", join(root, "linked"))
  mkdirSync(join(root, "linked", "documents"), { recursive: true })
  for (const where of ["main", "linked"]) writeFileSync(join(root, where, "documents", "run.md"), "# run\n")
  const linked = cli("run", "start", "--document", join(root, "linked", "documents", "run.md"), "--product", "Pixelboard")
  assert.match(linked.err, /inside a linked git worktree/)
  ok(cli("run", "start", "--document", join(main, "documents", "run.md"), "--product", "Pixelboard"))
})

test("a password is stored by name and its value is caught wherever a person would read it", () => {
  const { home, cli, start, documents } = world()
  const made = cli("password", "new", "--product", "Pixelboard")
  assert.equal(made.out.trim(), "TEST_DRIVE_PIXELBOARD_PASSWORD")
  const value = cli("password", "show", "--product", "pixelboard").out.trim()
  assert.equal(value.length, 24)
  assert.equal(made.out.includes(value), false)
  assert.equal(statSync(join(home, "secrets.env")).mode & 0o777, 0o600)
  assert.equal(cli("password", "new", "--product", "Pixelboard").ok, false)
  assert.equal(cli("password", "show", "--product", "Pixelboard").out.trim(), value)
  assert.match(cli("password", "new", "--product", "Other", "--no-symbols", "--length", "16").out, /TEST_DRIVE_OTHER_PASSWORD/)
  assert.match(cli("password", "show", "--product", "Other").out.trim(), /^[A-Za-z0-9]{16}$/)

  const folder = start("run")
  const document = join(documents, "run.md")
  brief(folder, [["Q1", "How are layers reordered?", "Sam, 2026-11-18"]])
  // An order or session id is not a card, though its digits pass the check digit.
  writeFileSync(join(folder, "notes.md"), "Paid at /payment/PS4242424242424242?20, order 4242424242424242-7.\n")
  ok(cli("findings", "check", "--run", folder))
  writeFileSync(document, `Signed in with ${value}\n`)
  writeFileSync(join(folder, "notes.md"), "Card 4242 4242 4242 4242\n")
  const check = cli("findings", "check", "--run", folder)
  assert.match(check.err, /run\.md holds the value of TEST_DRIVE_PIXELBOARD_PASSWORD/)
  assert.match(check.err, /notes\.md holds what looks like a card number/)
  assert.equal(check.err.includes(value), false)
})

test("a card number is one with an issuer's prefix and length, standing on its own", async () => {
  const { holdsCardNumber, maskCardNumbers } = await import(join(SCRIPTS, "lib.mjs"))
  for (const card of ["4242 4242 4242 4242", "5555-5555-5555-4444", "378282246310005", "6011111111111117", "2223003122003222"])
    assert.equal(holdsCardNumber(`pay with ${card}.`), true, card)
  // An id joined to letters in a payment address is not a card.
  const address = "https://pixelboard.example/payment/PS4242424242424242?20&r=x"
  assert.equal(maskCardNumbers(address), address)
  for (const other of ["cs_test_4242424242424242", "id4242424242424242", "42424242424242424242", "1234567812345670", "9999999999999995"])
    assert.equal(holdsCardNumber(other), false, other)
  assert.equal(maskCardNumbers("card 4111 1111 1111 1111, ref PS4111111111111111"), "card [a card number], ref PS4111111111111111")
  // UnionPay, Mir and Maestro, and Discover and JCB at their longer lengths.
  for (const card of ["6200000000000005", "6212345678901265", "2200000000000004", "5018000000000009", "6759649826438453"])
    assert.equal(holdsCardNumber(card), true, card)
  // A CVC, an expiry or an order number written beside a card does not hide it.
  assert.equal(maskCardNumbers("Card 4242 4242 4242 4242 123"), "Card [a card number] 123")
  assert.equal(maskCardNumbers("4242424242424242 12/34"), "[a card number] 12/34")
  assert.equal(maskCardNumbers("Order 12 4242 4242 4242 4242"), "Order 12 [a card number]")
  // One unbroken block joined by a dash is an id; a card in groups is still a card.
  assert.equal(holdsCardNumber("order 4242424242424242-7"), false)
  assert.equal(maskCardNumbers("4242 4242 4242 4242-7"), "[a card number]-7")
})

test("publish copies nothing while the run holds a card number", () => {
  const { cli, start, documents } = world()
  const folder = start("run")
  writeFileSync(join(folder, "actions.jsonl"), `${JSON.stringify({ action: "type", text: "5555 5555 5555 4444" })}\n`)
  const published = cli("run", "publish", "--run", folder)
  assert.equal(published.ok, false)
  assert.match(published.err, /nothing was copied beside the Document/)
  assert.equal(existsSync(join(documents, "run", "actions.jsonl")), false)
})

test("a run is found however its Document's path is spelled", () => {
  const { cli, start, documents } = world()
  const folder = start("run")
  // The same Document reached through a link to its folder.
  const link = join(dirname(documents), "alias", "documents")
  mkdirSync(dirname(link))
  symlinkSync(documents, link)
  const spelled = join(link, "run.md")
  assert.equal(cli("run", "find", "--document", spelled).out.trim(), folder)
  const again = cli("run", "start", "--document", spelled, "--product", "Other")
  assert.equal(again.ok, false)
  assert.match(again.err, /a run already belongs/)
})

test("amend refuses a field that would change the finding's prototype", () => {
  const { cli, start } = world()
  const folder = start("run")
  const changed = cli("findings", "amend", "--run", folder, "--id", "F1", "--json", '{"__proto__":{"steps":["x"]},"steps":null}')
  assert.equal(changed.ok, false)
  assert.match(changed.err, /__proto__ cannot be changed/)
})
