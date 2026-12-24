#!/usr/bin/env node
// Opens the test-drive browser: Chrome, Brave, Edge or Chromium in a window of its own,
// on a profile folder in the store. It shares no sign-in, history, extension or saved
// password with the browser the person uses every day.
//
//   node open-browser.mjs
//
// The window opens on a blank page: drive.mjs goto opens the product once the run's
// stage allows it. When the browser is already open, this says so and starts nothing.
// TEST_DRIVE_BROWSER names a browser program to use instead of the first one installed.
import { spawn } from "node:child_process"
import { mkdirSync } from "node:fs"
import { browserFile, browserProgram, openBrowserSocket, profileFolder } from "./browser.mjs"
import { main, refuse, writeJson } from "./lib.mjs"

const WAIT_SECONDS = 30

function launch(program) {
  const args = [
    `--user-data-dir=${profileFolder()}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ]
  // On a Mac `open` hands the window to the system, so it stays when the shell that
  // ran this script ends. Elsewhere a detached process does.
  const app = process.platform === "darwin" ? program.match(/^(.+?\.app)\//)?.[1] : null
  const child = app
    ? spawn("open", ["-na", app, "--args", ...args], { stdio: "ignore" })
    : spawn(program, args, { stdio: "ignore", detached: true })
  child.on("error", () => {}) // reported below as a browser that did not open
  child.unref()
}

main(async () => {
  if (process.argv.length > 2) refuse("open-browser.mjs takes no options")
  if (await openBrowserSocket()) {
    process.stdout.write("The test-drive browser is already open.\n")
    return
  }
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    refuse("there is no screen here. A test drive needs a window the person can see, for the steps only a person may do.")
  const program = browserProgram()
  mkdirSync(profileFolder(), { recursive: true, mode: 0o700 })
  launch(program)
  for (const end = Date.now() + WAIT_SECONDS * 1000; Date.now() < end; ) {
    if (await openBrowserSocket()) {
      writeJson(browserFile(), { program }, 0o600)
      process.stdout.write(`The test-drive browser is open (${program}).\nIts profile: ${profileFolder()}\n`)
      return
    }
    await new Promise((done) => setTimeout(done, 200))
  }
  refuse(
    `${program} did not open for the driver within ${WAIT_SECONDS} seconds. If a test-drive window is already open, ask the person to quit that browser, then run this again.${
      process.platform === "linux"
        ? " A browser installed as a snap cannot use a hidden folder: set TEST_DRIVE_HOME to one whose path has no dot folder."
        : ""
    }`,
  )
})
