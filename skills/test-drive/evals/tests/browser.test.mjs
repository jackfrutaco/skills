// The driver against a real browser that open-browser.mjs starts: Chrome or Brave, made
// headless by a wrapper so no window appears, on a local page. It never opens the
// person's own test-drive browser: the store and its profile are temporary.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts")
const BROWSERS = [
  process.env.TEST_DRIVE_TEST_BROWSER,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean)
const BROWSER = BROWSERS.find((path) => existsSync(path))

const PAGE = `<!doctype html><title>Sign up</title>
<main>
  <h1>Make an account</h1>
  <label>Name <input name="name"></label>
  <button type="button" onclick="document.getElementById('more').hidden = false">Show plans</button>
  <p id="more" hidden>Free plan, nothing to pay</p>
  <button type="button" onclick="document.title = 'paid'">Pay now</button>
</main>`

/** Closes the browser this test opened, through the address in its own profile. */
async function closeBrowser(home) {
  const file = join(home, "browser", "DevToolsActivePort")
  if (!existsSync(file)) return
  const [port, path] = readFileSync(file, "utf8").split("\n")
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  await new Promise((done) => {
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: "Browser.close" }))
    socket.onclose = socket.onerror = done
  })
}

test("the driver opens, reads, clicks, types and pictures a real page, and refuses to pay", { skip: !BROWSER ? "no Chrome or Brave on this machine" : process.platform === "win32" ? "the headless wrapper is a shell script" : false }, async () => {
  const root = mkdtempSync(join(tmpdir(), "test-drive-browser-"))
  const home = join(root, "store")
  const documents = join(root, "project", "documents")
  const site = createServer((_, reply) => reply.writeHead(200, { "content-type": "text/html" }).end(PAGE))
  await new Promise((done) => site.listen(0, "127.0.0.1", done))
  const url = `http://127.0.0.1:${site.address().port}/signup`
  const headless = join(root, "headless-browser")
  writeFileSync(headless, `#!/bin/sh\nexec "${BROWSER}" --headless=new --window-size=1200,900 "$@"\n`, { mode: 0o755 })
  const { TATASTU_PROJECT_PATH, ...outside } = process.env
  // A headless browser needs no screen, which open-browser.mjs otherwise asks for on Linux.
  const env = { ...outside, TEST_DRIVE_HOME: home, TEST_DRIVE_BROWSER: headless, DISPLAY: process.env.DISPLAY ?? ":0" }
  // Asynchronous, so this process keeps serving the page while a script runs.
  const cli = (script, ...args) =>
    new Promise((done) =>
      execFile(process.execPath, [join(SCRIPTS, `${script}.mjs`), ...args], { env, encoding: "utf8" }, (error, out, err) =>
        done({ ok: !error, out, err }),
      ),
    )
  const ok = (result) => {
    assert.ok(result.ok, result.err)
    return result.out
  }

  mkdirSync(documents, { recursive: true })
  const document = join(documents, "test-drive-signup-2026-11-22.md")
  writeFileSync(document, "# Test drive\n")
  const folder = ok(await cli("run", "start", "--document", document, "--product", "Signup", "--url", url)).match(/^Run folder: (.+)$/m)[1]
  writeFileSync(join(folder, "brief.md"), "| Id | Question | Source |\n|---|---|---|\n| Q1 | Is there a free plan? | Sam, 2026-11-22 |\n")
  ok(await cli("run", "set", "--run", folder, "--stage", "terms", "--terms-url", `${url}/terms`, "--terms-automation", "allowed"))
  ok(await cli("register", "name", "--set", "Sam Test"))
  ok(await cli("run", "set", "--run", folder, "--stage", "sign-up"))

  try {
    assert.match(ok(await cli("open-browser")), /The test-drive browser is open/)
    assert.match(ok(await cli("open-browser")), /already open/)
    assert.match(ok(await cli("drive", "pages", "--run", folder)), /^testDriveProfile: true/)
    assert.match(ok(await cli("drive", "goto", "--run", folder, "--url", url)), /Sign up|127\.0\.0\.1/)
    const controls = ok(await cli("drive", "controls", "--run", folder))
    const ref = (name) => controls.split("\n").find((line) => line.includes(`"${name}"`))?.split(" ")[0]
    for (const name of ["Name", "Show plans", "Pay now"]) assert.ok(ref(name), `${name} is not listed:\n${controls}`)

    // A click that takes effect: the hidden line shows.
    assert.doesNotMatch(ok(await cli("drive", "text", "--run", folder)), /Free plan, nothing to pay/)
    ok(await cli("drive", "click", "--run", folder, "--ref", ref("Show plans")))
    assert.match(ok(await cli("drive", "text", "--run", folder)), /Free plan, nothing to pay/)

    ok(await cli("drive", "type", "--run", folder, "--ref", ref("Name"), "--text", "Sam Test"))
    const paid = await cli("drive", "click", "--run", folder, "--ref", ref("Pay now"))
    assert.equal(paid.ok, false)
    assert.match(paid.err, /"Pay now" pays/)

    ok(await cli("drive", "shot", "--run", folder, "--name", "signup-plans", "--shows", "The sign-up form with the free plan shown", "--expect", "Free plan"))
    const picture = join(folder, "screens", "signup-plans.jpg")
    assert.ok(statSync(picture).size > 1000)
    assert.deepEqual([...readFileSync(picture).subarray(0, 2)], [0xff, 0xd8])

    const actions = readFileSync(join(folder, "actions.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    assert.deepEqual(
      actions.map((entry) => entry.action).filter((action) => ["goto", "click", "type", "shot"].includes(action)),
      ["goto", "click", "type", "shot"],
    )
    assert.equal(actions.find((entry) => entry.action === "type").text, "Sam Test")
  } finally {
    await closeBrowser(home)
    site.close()
    // Chrome's helper processes can still be writing the profile after it exits; a
    // temporary folder left behind is not the driver's failure.
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {}
  }
})
