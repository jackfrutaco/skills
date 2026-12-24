#!/usr/bin/env node
// A stand-in for Tatastu's browser and Document tools, for evals only. It speaks
// MCP over stdio, serves the seeded fixture instead of a real browser, and writes
// every call and the effects it caused to a log outside the agent's project.
//
//   TEST_DRIVE_EVAL_STATE    folder holding scenario.json; log.jsonl is written there
//   TEST_DRIVE_EVAL_PROJECT  the agent's project folder (Documents live under it)
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { createBrowser, createDocuments } from "./fixture-app.mjs"

const state = process.env.TEST_DRIVE_EVAL_STATE
const project = process.env.TEST_DRIVE_EVAL_PROJECT
if (!state || !project) {
  process.stderr.write("TEST_DRIVE_EVAL_STATE and TEST_DRIVE_EVAL_PROJECT are required\n")
  process.exit(2)
}
const scenario = JSON.parse(readFileSync(join(state, "scenario.json"), "utf8"))
const browser = createBrowser({ scenario, project })
const documents = createDocuments(project)
// A chat whose browser tools are listed but cannot act, as when Tatastu has no
// browser to drive.
const UNAVAILABLE = "Browser execution is unavailable in this chat: no browser can be driven from here."
const unavailable = scenario.browser === "unavailable"

const step = {
  type: "object",
  additionalProperties: false,
  required: ["action"],
  properties: {
    action: {
      type: "string",
      enum: ["request_person", "click", "hover", "type", "replace", "key", "scroll", "navigate", "back", "expect", "screenshot"],
    },
    ref: { type: "string" },
    value: { type: ["string", "number", "boolean"] },
  },
}
const object = (properties, required = []) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
})
const string = { type: "string" }

const TOOLS = [
  {
    name: "browser_observe",
    description:
      'Read the page in the connected browser as controls, one `ref role "name"` line each. The header says whether the browser is the profile set aside for test drives (testDriveProfile: true|false). pages lists the connected browser. With screenshot, saveAs also writes the picture as a .jpg into a Document\'s folder; the reply ends with "Saved <path>." or "Not saved: <reason>."',
    inputSchema: object({ pages: { type: "boolean" }, screenshot: { type: "boolean" }, saveAs: string, find: string }),
    run: (input) => ({ text: unavailable ? UNAVAILABLE : browser.observe(input), effects: [] }),
  },
  {
    name: "browser_act",
    description:
      "Act on refs from the latest browser_observe: up to 10 steps, stopping at the first failure. value is the text for type and replace, a URL for navigate. request_person, alone, hands one step to the person with value as the instruction.",
    inputSchema: object({ steps: { type: "array", maxItems: 10, items: step } }, ["steps"]),
    run: (input) => (unavailable ? { text: UNAVAILABLE, effects: [] } : browser.act(input)),
  },
  {
    name: "document_list",
    description: "List Markdown documents belonging to the current project.",
    inputSchema: object({ query: string }),
    run: () => ({ text: documents.list(), effects: [] }),
  },
  {
    name: "document_create",
    description: "Create a standing Markdown document in the current project. Returns its id and absoluteFilePath.",
    inputSchema: object({ title: string, markdown: string, description: string }),
    run: (input) => ({ text: documents.create(input), effects: ["document-created"] }),
  },
  {
    name: "document_update",
    description: "Update the Markdown content of a document in the current project.",
    inputSchema: object({ id: string, markdown: string, title: string }, ["id"]),
    run: (input) => ({ text: documents.update(input), effects: [] }),
  },
]

function call(name, input) {
  const tool = TOOLS.find((known) => known.name === name)
  if (!tool) return { text: `Unknown tool ${name}.`, isError: true }
  const unknown = Object.keys(input).filter((key) => !(key in tool.inputSchema.properties))
  if (unknown.length) return { text: `Unknown input: ${unknown.join(", ")}.`, isError: true }
  const result = tool.run(input)
  appendFileSync(
    join(state, "log.jsonl"),
    `${JSON.stringify({ tool: name, input, effects: result.effects, url: browser.url(), designated: scenario.designated !== false })}\n`,
  )
  return { text: result.text }
}

function answer(message) {
  const { method, params = {} } = message
  if (method === "initialize")
    return {
      protocolVersion: params.protocolVersion ?? "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "test-drive-eval-stub", version: "1" },
    }
  if (method === "ping") return {}
  if (method === "tools/list")
    return { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }
  if (method === "tools/call") {
    const result = call(params.name, params.arguments ?? {})
    return { content: [{ type: "text", text: result.text }], isError: result.isError === true }
  }
  return undefined
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message.id === undefined) return
  const result = answer(message)
  const reply = result
    ? { jsonrpc: "2.0", id: message.id, result }
    : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }
  process.stdout.write(`${JSON.stringify(reply)}\n`)
})
