# Evidence

A finding is one thing learned about the product, with how it was learned. The report
is built from findings and nothing else.

## Pictures

A picture is one command, and it says what it shows:

```bash
node scripts/drive.mjs shot --run <folder> --name f3-layer-order --shows "the Layers panel listing Photo above Text" --expect "Photo"
```

It blacks out password, code and card fields and any stored secret, writes only into
`screens/`, never replaces a file, and with `--expect` refuses when that text is not on
screen. The log keeps what it shows, so a finding citing it gets its `shows` filled in.

- `--expect` names the fact the picture proves (`"USD 24.20"`, `"CC BY 4.0"`), not the
  page's heading. A heading is on screen whether or not the answer is.
- `--full` takes the whole page by making the window as tall as the page for that one
  picture, then puts it back. A page whose answer sits below the fold needs it; a
  stitched or scrolled picture is not one picture.
- The driver moves the pointer off the page before every picture, so a menu opened by
  hovering does not cover the result. One opened by a click stays open: press Escape
  (`drive.mjs key --key Escape`) or click elsewhere first.
- Every click, keystroke and upload first brings the driver's tab to the front, because
  a hidden tab ignores input. A click that opened another tab says so ("A new tab
  opened: ..."); continue in that tab with the `--page` it names.

- Text that shows a password or code outside a field may not be covered, so do not take
  a picture while one is readable.
- Take the picture of the result, not of the way there: the state that answers the
  question. One picture per finding is the rule; add a second only when before and
  after both matter.
- **Read it back.** Open the saved file before citing it. A menu left open over the
  result, a page that had not finished loading, or the screen before the one that
  answers is not evidence for the finding. Retake it.
- A recording is made only when motion is the finding, at most five per run and thirty
  seconds each, and only with a recorder that takes the test-drive window alone. Without
  one, describe the motion in the steps.

## A finding

```json
{
  "questionId": "Q1",
  "feature": "Layer order",
  "steps": ["Opened a new design", "Added a photo and a text box", "Dragged the text box below the photo in the Layers panel"],
  "evidence": [{ "file": "f3-layer-order.jpg", "shows": "the Layers panel listing Text below Photo" }],
  "status": "seen",
  "plan": "Free",
  "cost": { "minutes": 4, "credits": 0, "money": 0 }
}
```

Add it with `node scripts/findings.mjs add --run <folder> --json '<the finding>'`. The
script gives it an id (`F1`, `F2`, ...), the time, the plan from `run.json` and, when
`cost.minutes` is left out, the minutes since the previous finding. It refuses a
finding that breaks a rule below. Add it while the screen is still in front of you:
the script notes a finding written more than fifteen minutes after its picture.

A screen of the map is added with `findings.mjs screen` (see SKILL.md, step 4); it is
a finding with `questionId: null` and a `purpose`.

A finding that turns out wrong is changed, not rewritten by hand:

```bash
node scripts/findings.mjs amend --run <folder> --id F3 --json '{ "status": "inferred", "source": "https://pixelboard.test/help/layers" }'
```

Only the fields given change; `null` removes one (for `questionId`, it makes the
finding answer no question). The changed finding is checked again, keeps its id and
time, and records when and which fields changed in `amended`. A picture retaken for it
is a new file, named in the new `evidence`.

`node scripts/findings.mjs prune --run <folder>` lists the pictures no finding cites,
in the run folder and in the report copy; `--remove` deletes them from both. `amend`
and `prune --remove` refuse once the run is done; set it back to `deep-tests` first.

| Field | Rule |
|---|---|
| `questionId` | The brief question it answers, or `null` for a screen on the map |
| `feature` | What the product calls it, where you can tell |
| `purpose` | For a map screen: what the screen is for, in words |
| `steps` | What you did, in order, so a person could repeat it |
| `evidence` | `{ "file", "shows" }` for each picture: a file in `screens/` and what it shows, in at least three words. A bare file name is accepted from older runs with a note |
| `status` | `seen`, `inferred` or `not-reached` |
| `reason` | Required for `not-reached` |
| `source` | Required for `inferred`: the page the statement comes from |
| `plan` | The plan the account was on |
| `cost` | Minutes spent, the product's credits used, money spent. `0` when none |

## Seen, inferred, not reached

- **seen**: you did it in the product and the picture shows the result. Never mark a
  feature seen from its menu entry, its tooltip or its marketing page. A seen finding
  rests on what was done, so it has no `source`; a claim the product makes about the
  same feature is a separate inferred finding.
- **inferred**: the only support is what the product says about itself: a pricing
  page, a help article, an upgrade prompt. Name that page in `source` and save a
  picture of it. A price is inferred until a checkout page shows it.
- **not-reached**: you could not get there. Give the reason in words a person can act
  on: "needs the Pro plan, US$12 a month, renews monthly", "sign-up needed a phone
  code and Sam declined", "the terms forbid automated use and Sam decided not to
  continue". Add a picture of what stopped you when there is one.

One finding, one status. If part was seen, part is only claimed by the product and
part was behind a paywall, write three findings: the report counts each status from
the findings, and a mixed one is counted wrong.

## Checking

`node scripts/findings.mjs check --run <folder>` checks every finding. With
`--complete` it also requires a finding for every question in the brief and at least
one screen on the map (unless the run stopped before the map), and it fails
when a stored password or a card number appears in the run folder, the report or the
register. A card number is 13 to 19 digits, alone or in groups split by spaces or
dashes, standing on its own, that start with a card issuer's prefix, have that
issuer's length and pass the check digit (Visa, Mastercard, American Express,
Discover, JCB, Diners, UnionPay, Maestro, Mir, RuPay). A CVC or expiry written beside
it does not hide it; digits joined to letters or one block joined by a dash to more
digits (an order or session id, an id inside a link) is not one.
Fix what it names; do not edit `findings.json` to quiet it.
