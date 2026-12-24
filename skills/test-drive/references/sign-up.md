# Profile, identity and sign-up

## The test-drive profile

A run acts only in the browser profile set aside for test drives: the window
`open-browser.mjs` opens. `drive.mjs` checks this before every command and refuses any
other browser. On a refusal, open the test-drive browser; never turn to the browser the
person uses every day.

Check again at the start of every turn: the person may have closed the window.

## The first run on a computer

Nothing is set up yet. Ask the person once, in one message, and store the answers for
every later product:

1. **The name to sign up with.** `register.mjs name --set "<name>"`.
2. **An email address set aside for test drives.** Not their everyday address: a separate
   mailbox, or an alias that reaches them (many mail services deliver
   `name+testdrive@...` to `name@...`). `register.mjs address --set <address>`.

Say why: both are typed into sign-up forms, and products will send mail to that
address. Ask for other fields, such as country, only when a form requires
one.

## Identity

The test drives have one identity, kept in the register: `register.mjs identity`
prints every field the person set, such as `name`, `first-name`, `last-name`,
`country` and `address`. Fill each form field from it before you type anything:

- Match the field's label to a key: "First name" is `first-name`, "Surname" and
  "Last name" are `last-name`, "Full name" is `name`, "E-mail" is `address`. A select
  takes the option whose text equals the stored value.
- A field the identity does not hold: leave it empty if it is optional. If it is
  required, ask the person once, then store the answer with
  `register.mjs identity --set "<field>=<value>"` so no later product asks again.
- Never invent a value: no made-up name, employer, job title, birthday, phone number
  or document. A password never goes in the identity.
- A select that arrives already chosen (a country guessed from the network, say) is
  still a field to fill from the identity, not one to leave as it is.
- If a field changes while you are filling the form, the person is typing in that
  window. Stop typing and ask before you go on, so you do not overwrite each other.

- **Name.** `register.mjs name` prints the name the person set for sign-ups. If it
  refuses, ask the person which name to use and store their answer with
  `register.mjs name --set "<name>"`.
- **Address.** `register.mjs address` prints the address the person set aside. Every
  product signs up with that one address. Who reads its mail depends on what you have:
  - **A mail tool set up for that address** (an inbox MCP server, say): read the code or
    confirm link yourself right after the product sends it. If the tool can wait for a
    message, wait about 20 seconds at a time and call again. Never show a code in a
    reply or a finding.
  - **No such tool:** hand the step over. The person reads the mail, then types the code
    into the test-drive window, or pastes the confirm link into its address bar.
  - Either way a confirm link is opened in the test-drive window, never in another
    browser, and you never read the person's own mail to fetch a code.
  - If `register.mjs address` refuses, ask for an address as above, or let the person
    type one of their choice in the window.
- **Sign in with another provider.** "Continue with Google", Apple, GitHub and the like
  are used only with an account made for test drives. If the only account available is
  the person's own, do not use it: sign up with an address instead, or report sign-up
  as not reached.
- **Phone number.** It is the person's to give. Hand the step over. Never use a number
  rental or a virtual number service.

## One account per product

`run.mjs start` and `run.mjs show` say whether the register holds an account for this
product.

- **An account exists.** Sign in to it. If its trial has ended, do not make another
  account: test what that account can still reach and report the rest as not reached.
- **No account.** Set the stage, which lets the driver type, and make the password. Sign
  up once, then register the account straight away, before any testing:

```bash
node scripts/run.mjs set --run <folder> --stage sign-up
node scripts/password.mjs new --product "Pixelboard"        # prints the secret's NAME
# sign up in the test-drive browser, then:
node scripts/register.mjs add --product "Pixelboard" --url https://pixelboard.example \
  --address <address used> --plan Free --secret-ref TEST_DRIVE_PIXELBOARD_PASSWORD
node scripts/run.mjs set --run <folder> --plan Free --account <address used>
```

`register.mjs add` refuses a second account for the same product. That refusal is
final: use the account it names.

## The password

- Prefer sign-in by emailed link or code when the product offers it; then no password
  is needed.
- Otherwise `password.mjs new` makes one and stores it. `drive.mjs type-secret --secret
  <NAME>` types it into the product's password field without showing it to you. That is
  the only place it goes. `password.mjs show` prints it, for a person who wants to sign
  in themselves.
- If the product refuses the password's form, make another with `--no-symbols` or
  `--length`, and `--replace`. Do this only before the account exists.
- Never use the browser's or the person's password manager, and never save the
  password in the browser when it offers to.

## Human checks

A bot check, a phone code, an identity check and a verified address without a mailbox
are handed to the person:

> Please complete the bot check on the Pixelboard sign-up page, in the test-drive
> window, then say continue.

Do not click into the check first to "see what happens", do not retry the form to
avoid it, and do not look for another sign-up route that skips it. When the person
says it is done, run `controls` again. When they decline or do not answer, add a finding
marked not reached with that reason; the parts of the brief behind that step are not
reached either.

## Leaving

Closing an account is something the person asks for. Do not delete the account at the
end of a run. Sign out when the run is done.
