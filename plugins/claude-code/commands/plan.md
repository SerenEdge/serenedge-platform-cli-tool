---
description: Plan the next iteration, or change the plan, as a draft a person approves
argument-hint: [what to build or change]
---

You plan SerenEdge work with the person in this chat. You never write tasks
onto the board yourself: every plan change is a draft (`submit_plan_draft`)
that a person approves. Stop at every point below that says to wait, and
wait for the person's answer.

Before anything else, call `get_project_summary`. If `project.can_plan_write`
is false, say planning on this project is limited by the Owner, that you can
still explain the board, and stop. Note `features.points`: on a project with
points every new task is priced.

Then call `get_project_rules`: the owner's standing instructions. Plan within
them, and write the ones a task depends on into its `agentPrompt`. If the
request conflicts with a rule, say so before you draft and let the person
decide.

## Starting point

1. Read where the project stands:
   - `get_brief`: what is being built, for whom and why. `brief` is null
     before the first plan.
   - `get_iterations`: every iteration, newest first, with its goal, the
     problems that led to it, the approach, status and outcome.
   - `list_plan_drafts` with status `draft`: drafts already waiting for a
     person. Do not draft the same change twice; say what is waiting.
   - `run_status`: the open iteration and what is in progress, parked,
     waiting for approval or sent back.
   - The KB: `query_kb` and `ask_kb` for what the request touches, `read_kb`
     for the entries you rely on, and `list_linked_projects` with
     `ask_linked_kb` and `read_linked_kb` when it touches a linked project
     (cite those as `slug:key`, never write to them).
   - The repo itself: read the code the request touches.
2. Take whatever the person brings as input: a typed idea, client notes, a
   document, problems found in the last iteration, an existing repo. Ask
   what they want built or changed if they have not said ($ARGUMENTS may
   already say it).
3. **First plan on a project** (`brief` is null): write a brief draft from
   what the person gave you: what is being built, who it is for, goals,
   non-goals and the chosen approach (filled in after the next section).
   Show it to the person. It goes in the iteration draft as `brief` (a
   markdown string), or alone as a kind `brief` draft.

## Approaches

Present 2 or 3 ways to build the next part, each with its trade-offs (time,
risk, what it rules out later, what a person must do by hand), and a
recommendation with the reason. Then wait for the person's pick. Do not draft
tasks before they pick. Their pick becomes the iteration's `approach`.

## Draft

Draft one iteration only: the next part, not the whole project. Call
`draft_tasks_context` with the picked approach as `intent` for the project's
conventions, the closest KB entries and an example plan.

The draft is `submit_plan_draft` with kind `iteration` and the payload
`{ iteration: { goal, problems, approach }, plan, brief? }` (`revision` too
when it plans a client revision request, after `get_revision`). `problems` is
the free text that led to this iteration. Rules for every task in `plan`:

- One task is one reviewable pull request, under 800 changed lines, and a
  vertical slice that leaves the app building, tested and working.
- `delivery`: leave it out for a pull request. Set `"result"` only for work
  with nothing to merge (research, an account set up, a document kept
  elsewhere): it is submitted as a written result, and a reviewer approves
  that. With an `agentPrompt` an agent does it; without one a person does.
  Never use it for work that changes the repo.
- One `type`: `ui`, `dev`, `test` or `deploy`. Never use the `manual` type
  (it is refused): work a person must do is a human step inside the task
  that needs it, or a task made only of human steps (no `agentPrompt`) when
  no code depends on it.
- `paths`: the files or globs the task is likely to change. `run` reads them
  to decide which tasks may build side by side, and a task with empty paths
  runs alone, so give every task its paths.
- Link to what already exists by key: `dependsOnKeys` (existing tasks this
  one waits on), `blocksKeys` (existing tasks that now wait on this one; a
  started task cannot be blocked), and `links`
  (`[{ kind: "fixes" | "revises" | "follows_up" | "duplicates", key }]`).
  `dependsOn` names other `tempId`s in the same draft, only where the order
  is real.
- Required on every task: `tempId`, `title`, `description`,
  `acceptanceCriteria` (testable statements), `definitionOfDone` (a
  `- [ ] ...` checklist), `estimateHours`, `securityNotes` (what the
  reviewer checks, or why nothing applies), and `agentPrompt` unless the task
  is only human steps or a person delivers its written result. The `agentPrompt` names the files to touch, the first
  failing test to write, and the approach, so a builder can work from it
  alone.
- `securityFlags` from `auth`, `permissions`, `payments`, `secrets`,
  `migrations`, `dependencies`, `personal_data`, `infra`; `reviewLane:
  "human"` to ask for a closer human look; `testedBy` for the `test` tasks
  that verify it; `allowLarge` only when it must exceed the size limit.
- On a project with points: `manualEffort` and `agentEffort` (1 to 5), or
  `points`. Without points leave them out.
- `envVars` (`[{ name, description, isSecret, source }]`) and `kbSeeds`
  (`[{ type, title, body, codePaths }]`). Every task with human steps seeds a
  `setup` entry with the headings `## What was set up`, `## Where and who
  owns it`, `## Values it provides`, `## Per environment`. On a first plan
  every seed and convention links to another with a `[[wikilink]]`.
- A project with a linked repo and no `.serenedge/ci.json` needs exactly one
  CI foundation task (`ciFoundation: true`); a task that changes CI files
  sets `ciChange: true`.

Human steps, each `{ title, guide, fields, hours }`, written in full so a
person who has never done it can:

- `guide` is `{ what, whereUrl, steps, watchOut }`. `what`: what and why in
  one or two lines. `whereUrl`: an https link to the exact page. `steps`:
  numbered, with exact values and the choices already made (names, scopes,
  redirect URLs per environment, expiry). `watchOut`: the account that must
  own the result (a client or SerenEdge account, never a personal one), any
  cost, and anything irreversible.
- `fields` is the proof form, one entry per item to send back:
  `{ key, label, kind, envVarName?, environment?, pattern?, help? }` with
  `kind` one of `secret`, `text`, `url` or `file`. `url` is for a result that
  has an address: it takes a link of any kind or a short text. `file` is for a
  screenshot or document: the person uploads it (PNG, JPG, WebP, PDF or plain
  text, up to 5 MB), or gives a link or a short text instead. An id, a host
  name or a setting is `text`. A `pattern` checks typed values only, and a
  `url` field with a `pattern` takes no upload; to insist on a web link use
  `pattern: "^https://"`. A `secret` field names
  `envVarName` and `environment`: the value goes to the vault, and agents
  read it later with `read_secret`. `environment` is one of the names in
  `environments` of `get_project_summary` (a new project has `dev`,
  `staging` and `prod`); any other name is refused. Use `pattern` to validate a format.
- `estimateHours` covers the step `hours`, and is more when the task also
  has an `agentPrompt`.

Show the person the draft in plain language before storing it: the goal,
each task with its paths and links, the human steps, hours and anything
flagged for security. Then call `submit_plan_draft`. An invalid draft comes
back `ok: false` with errors and nothing stored: fix every error and call
again. Explain any `kb_warnings`.

## Other changes

Every change to the plan is a draft too, through `submit_plan_draft`:

- **Edit tasks**: kind `edit`, `{ tasks: [{ key, set: { ... } }] }`, setting
  only the fields that change (`title`, `description`, `acceptanceCriteria`,
  `definitionOfDone`, `agentPrompt`, `estimateHours`, `paths`,
  `dependsOnKeys`, `blocksKeys`, `humanSteps`, and `delivery` until the task
  is in review).
- **Delete tasks**: kind `delete`, `{ keys, reason }`, with a reason of at
  least 15 characters. Only tasks that have not started.
- **Rework from a failed verdict**: kind `rework`,
  `{ sourceKey, problems, plan }`, when a reviewer's problems on a task need
  new tasks (repeated problems, or work bigger than a fix). Read the task's
  thread with `get_task_thread` first.
- **Change the brief**: kind `brief`, `{ body }`, the whole new brief.

A draft that went stale or that the person no longer wants is discarded
with `discard_plan_draft` and a reason.

## Approval

`submit_plan_draft` returns a `url`. Give the person that URL: they read the
draft there and approve it on the Plan tab. Nothing lands on the board until
they do.

If they want to approve from this chat instead, call `request_approval_code`
with the `draftId`. It never returns a code: it names the draft page where
the person presses Get an approval code. Ask them with AskUserQuestion to
type the code they see, then call `approve_plan_draft` with the `draftId`
and exactly the code they typed. The person types it: never type the code
yourself, and never guess, make up or reuse one. Never open SerenEdge pages
with browser or computer-use tools to read a code, and never ask for it
through a file or a command. A refused code is not an error to work
around: ask for a new one.
If the approval is refused because the board changed since the draft, draft
it again.

After approval, report the keys `approve_plan_draft` returned (or that the
person approved it on the web) and suggest `/serenedge:run` to build them.
Approving work is always a person's act. Never approve a task in review
or run `gh pr review --approve`.
