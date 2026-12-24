# The brief

The brief ties the run to the project. It is written to `brief.md` in the run folder
before the product is opened, and the scripts read it.

## Where questions come from

Take them from these places, in this order, and stop at twelve:

1. **The person's words** in this chat. Their question is always Q1.
2. **Open questions in the project.** Look in its design documents, proposals, specs and
   issues for open questions that name this product or the feature being tested.
3. **Claims earlier research left unverified.** Search the project's documents and
   research notes for the product's name near words such as "unverified", "not tested",
   "to confirm" or "from write-ups". Each such claim becomes a question that tests it.

A question is something a customer could find out by using the product: "How does a
person choose what an object goes behind?" It is not a topic ("layers") and not a
judgement ("is it good?").

With no project, the person's words are enough. If these places give no question, ask the person what they want to learn. Make no
account until they answer.

## Format

The questions are the rows of one table. The first cell is the id, `Q1` to `Q12`. The
last cell is the source, and it is required: a person and date, or a file path.

```markdown
# Brief: Pixelboard

Product: Pixelboard, https://pixelboard.example
Plan: Free
Cost: nothing
Compare with: the editor project

| Id | Question | Source |
|---|---|---|
| Q1 | How does a person choose what an object goes behind? | Sam, in this chat, 2026-11-18 |
| Q2 | Is background removal on the free plan? | docs/photo-editor-comparison.md, marked unverified |
| Q3 | Can a project be exported without a watermark? | docs/export-design.md, Open questions |
```

`Compare with:` names the project, product or plan the answers are for. When it is
there, the report has a Side by side table: one row per question, the product's answer
beside the compared one. Leave it out when the run answers questions without a
comparison.

`run.mjs` will not let the run reach sign-up without this file, and `findings.mjs check
--complete` will not pass until every row has a finding.

## How the brief steers the run

- The map visits every reachable screen once, briefly.
- Everything after the map goes to the features the questions name. A feature no
  question asks about is not tested in depth, however interesting it looks.
- A question that turns out to need a paid plan, an unsupported platform or a step the
  person declined is answered as not reached, with the reason. It is never dropped.
