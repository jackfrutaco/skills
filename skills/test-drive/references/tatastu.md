# Inside Tatastu

Tatastu has its own browser tools and project Documents. Where they can act, they
replace the steps below; everything else in the skill holds unchanged. They hold the
same limits as `scripts/drive.mjs`.

## The browser

Use `browser_observe` and `browser_act` when they can act. When they are not offered,
answer that browser execution is unavailable in this chat, or list no connected browser,
use `open-browser.mjs` and `drive.mjs` as SKILL.md says.

- **Which profile.** `browser_observe` with `pages: true` lists the connected browser with
  `testDriveProfile: true` or `testDriveProfile: false`, and every observation of a page
  in it carries the same line. Act only on `true`. On `false`, do nothing in that browser
  and tell the person:

  > The connected browser is not the test-drive profile. Open the profile you keep for
  > test drives, connect it with the Tatastu extension (Settings, Browser), and turn on
  > "Use for test drives" there. Then say continue.

  Only the person can set that switch. No tool changes it, and you never ask a tool to.
  Check again at the start of every turn.
- **An empty list.** A chat sees only the tab that was in front in that browser when the
  message was sent, plus the tabs it opened itself. A New Tab page is never listed. Ask
  the person to open the product's page in the test-drive window, leave it in front and
  say continue.
- **Not the background browser.** It cannot hand a step to the person and keeps no
  sign-in.
- **The password.** `password.mjs show` prints it so you can type it into the product's
  password field with `browser_act`. That is the only place it goes.

## The report

- Call `document_list`. If a Document named "Test drive <Product> ..." exists,
  `run.mjs find --document <its absolute path>` prints its run folder.
- Otherwise call `document_create` with the title `Test drive <Product> <YYYY-MM-DD>` and
  a one-line body, then pass its `absoluteFilePath` to `run.mjs start --document`
  unchanged. The Documents view reads the project's main checkout, so `start` refuses a
  path inside a linked git worktree.
- Put the finished text in it with `document_update`.

## Pictures

With `browser_observe`, a picture goes into the report copy `run.mjs start` named, not
the run folder:

```json
{ "screenshot": true, "saveAs": "<report copy>/screens/f3-layer-order.jpg" }
```

- The reply ends with `Saved <path>.` or `Not saved: <reason>.` Read it. A picture that
  was not saved is not evidence.
- It works only for a page in the test-drive profile, only into a Document's folder, and
  only as `.jpg`. It never replaces a file, so give each picture its own name: the
  finding it belongs to and two or three words, lower case with hyphens.
- `findings.mjs add` (and `amend`) copies a picture its evidence names from the report
  copy into the run folder's `screens/`, and says so. Cite it by its file name only.
- `findings.mjs screen` has no driver log to read here: give `--step` and `--shows`.
- A recording is made with `screen_record_start` and goes to Project outputs, not into
  the run folder.

## Handing a step to the person

Call `browser_act` with exactly one step:

```json
{ "steps": [{ "action": "request_person", "value": "Complete the bot check on the Pixelboard sign-up page" }] }
```

The chat header shows the instruction with Show and Continue. The person does the step
in the test-drive window and presses Continue; then observe again. When you drive with
`drive.mjs`, ask with the question tool instead.
