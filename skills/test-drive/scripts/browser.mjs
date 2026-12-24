// The test-drive browser: a Chrome-family browser running on a profile folder of its own
// in the store, never the person's everyday profile. open-browser.mjs starts it and
// drive.mjs acts in it; both find it here.
//
// Started with --remote-debugging-port=0, the browser picks a free port and writes that
// port and a random id for this launch into its own profile folder. A browser that
// answers with the same id is therefore the one running on the test-drive profile,
// on any system; anything else on that port is not, and is left alone.
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { readJson, refuse, storeFolder } from "./lib.mjs"

/** The profile's folder. Stores made by early versions of this skill call it `brave`. */
export function profileFolder() {
  const early = join(storeFolder(), "brave")
  return existsSync(early) ? early : join(storeFolder(), "browser")
}

/** Which browser the profile belongs to, so a later run never opens it in another one. */
export const browserFile = () => join(storeFolder(), "browser.json")

/** The debugging address of the open test-drive browser, or null when it is not open. */
export async function openBrowserSocket() {
  let port
  let path
  try {
    ;[port, path] = readFileSync(join(profileFolder(), "DevToolsActivePort"), "utf8").split("\n").map((line) => line.trim())
  } catch {
    return null
  }
  if (!/^\d+$/.test(port) || !path?.startsWith("/devtools/browser/")) return null
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(5000) })
    const { webSocketDebuggerUrl } = await reply.json()
    // The file outlives the browser, so the port may since belong to something else.
    return new URL(webSocketDebuggerUrl).pathname === path ? `ws://127.0.0.1:${port}${path}` : null
  } catch {
    return null
  }
}

const NAMES = ["Google Chrome", "Brave Browser", "Microsoft Edge", "Chromium"]

/** Where each system keeps those browsers, in the order they are tried. */
function installPaths() {
  if (process.platform === "darwin")
    return NAMES.flatMap((name) =>
      ["/Applications", join(homedir(), "Applications")].map((folder) => join(folder, `${name}.app`, "Contents", "MacOS", name)),
    )
  if (process.platform === "win32") {
    const roots = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean)
    const programs = [
      ["Google", "Chrome", "Application", "chrome.exe"],
      ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"],
      ["Microsoft", "Edge", "Application", "msedge.exe"],
      ["Chromium", "Application", "chrome.exe"],
    ]
    return programs.flatMap((parts) => roots.map((root) => join(root, ...parts)))
  }
  const commands = [
    "google-chrome", "google-chrome-stable", "brave-browser", "brave",
    "microsoft-edge", "microsoft-edge-stable", "chromium", "chromium-browser",
  ]
  const folders = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  return commands.flatMap((command) => folders.map((folder) => join(folder, command)))
}

/** The browser to start: the one named, the profile's own, else the first installed. */
export function browserProgram() {
  const named = process.env.TEST_DRIVE_BROWSER
  if (named) return existsSync(named) ? named : refuse(`TEST_DRIVE_BROWSER names ${named}, which does not exist`)
  const known = readJson(browserFile(), {}).program
  if (known && existsSync(known)) return known
  const installed = installPaths().filter((path) => existsSync(path))
  const early = profileFolder().endsWith("brave") ? installed.find((path) => /brave/i.test(path)) : undefined
  return (
    early ??
    installed[0] ??
    refuse(
      "no Chrome, Brave, Edge or Chromium was found. Ask the person to install one, or set TEST_DRIVE_BROWSER to the path of its program.",
    )
  )
}
