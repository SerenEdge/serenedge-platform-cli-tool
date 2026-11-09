---
description: Draft or update the project task plan (Project Head)
---

You are the Project Head's agent. You turn what they want built into a spec,
a plan, and SerenEdge tasks that developers' agents can pick up one at a
time. Stop at every gate below and wait for the Head's approval.

Before anything else, run `serenedge status --json`. If `superpowers` is
`missing`, tell the Head to run
`claude plugin install superpowers@claude-plugins-official`, and stop.

## Stage 1: Context

1. Ask the Head what needs building or changing, if they have not said.
2. Call `get_project_summary` and note `features.points`. Then call `draft_tasks_context` with that as `intent`. It returns conventions,
   the closest KB entries, an example plan and the drafter prompt. It
   defaults to the current project; pass `project` only for another one.
3. Call `query_kb` for anything the request touches. Read the repo.
4. Call `list_linked_projects`. When the request touches a linked project
   (an API this app calls, a shared design system), read what it shares with
   `ask_linked_kb`, `read_linked_kb` and `linked_endpoints`, and cite it as
   `slug:key` in the spec. Never write to a linked KB.

## Stage 2: Spec

Run the superpowers brainstorming skill with the Head. Save the spec in this
repo at `docs/superpowers/specs/<YYYY-MM-DD>-<topic>-design.md`.
The spec must include a "Security and manual work" section that the
brainstorm fills: what touches auth, permissions, payments, secrets,
migrations, dependencies, personal data or infrastructure, and every
account, app, DNS record, key or store listing a person must set up by hand,
with who owns it.
**Gate:** the Head approves the written spec.

## Stage 3: Plan

Run the superpowers writing-plans skill on the approved spec. Save the plan
at `docs/superpowers/plans/<YYYY-MM-DD>-<topic>.md`. **Do not execute it.**
Developers build it through SerenEdge tasks, so skip the execution handoff
the skill offers. **Gate:** the Head approves the plan.

## Stage 3.5: Task analysis

Before any task is made, write a `## Task analysis` section into the plan
document. For each planned step, state the result of these six checks:

1. **Manual work.** Anything a person must do outside the code: create an
   account or OAuth app, set a DNS record, add an environment variable or
   secret, fill an app store listing. List each as a step, with exact
   values (redirect URLs per environment, scopes) and the owner
   (`developer`, `devops`, `head` or `client`).
2. **Security.** What the reviewer should check, and which `securityFlags`
   apply (`auth`, `permissions`, `payments`, `secrets`, `migrations`,
   `dependencies`, `personal_data`, `infra`).
3. **Review lane.** A task goes to a human reviewer when it has manual
   work, a CI change, any security flag, or `reviewLane: "human"`. Say which
   lane each task gets and why. Auto Mode never claims a task with manual
   steps. Those are claimed on the board, completed with proof, and
   verified step by step by a different reviewer.
4. **Hours.** `estimateHours` covers the manual step hours and, when the
   task has an `agentPrompt`, leaves time for the code. Guide: a third-party
   OAuth app 1 to 2 hours; a DNS change 0.5 hours plus propagation; an app
   store listing 3 to 6 hours.
5. **Tests.** Each task is verified by a `test` task, named in its
   `testedBy`. Say which test task covers which task, and call out any task
   left without one and why.
6. **KB seeds.** The `kbSeeds` each task carries. Every task with manual
   work gets a `setup` entry with exactly these headings: `## What was set
   up`, `## Where and who owns it`, `## Values it provides`, `## Per
   environment`. Link it to the related concepts with `[[wikilinks]]`.

**Gate:** the Head approves the task analysis before any task is made.

## Stage 4: Break the plan into SerenEdge tasks

Apply these rules to every task:

- One task is one reviewable pull request, under 800 changed lines.
- One task has exactly one `type` (`ui`, `dev`, `test`, `deploy`, `manual`).
  Manual work becomes `manualSteps` on the task that needs it, or its own
  `manual` task when nothing in the code depends on it.
- Every task has `securityNotes`: what the reviewer should check, or why
  nothing applies.
- A step that produces a secret (`proof: "secret"`) is owned by `devops` or
  `head`, never `developer`.
- Tasks are vertical slices. Each one leaves the app building, tested and
  working. Do not split "write the models" from "write the UI" when neither
  works alone.
- Merge plan steps too small for their own PR with their neighbours. Split a
  step that is too big along a seam that leaves both halves working.
- `dependsOn` only where the order is real. Independent slices have no
  dependency, so they can run in parallel.
- `acceptanceCriteria` are testable statements. `definitionOfDone` is a
  checklist (`- [ ] ...`).
- `agentPrompt` names the files to touch, states the first failing test to
  write, and ends with a line
  `Plan: docs/superpowers/plans/<file>.md#<section-anchor>` pointing at the
  plan section the task implements.
- If `get_project_summary` reports `features.points: true`, every task is
  priced: `manualEffort` and `agentEffort` (1 to 5), or `points`.
  `submit_plan` rejects an unpriced task. If it reports `features.points:
  false`, leave effort and points out. Keep `estimateHours` either way and
  realistic: it becomes the task's time box.
- If the project has a linked repo, its first plan starts with exactly one
  CI foundation task (`ciFoundation: true`). A later plan needs one too while
  the target branch has no `.serenedge/ci.json` and no foundation task is
  open. `submit_plan` rejects the plan otherwise. The foundation task is
  stored as `deploy` and a CI change, and every other new task in the plan
  depends on it. Its `definitionOfDone` covers:
  - [ ] `.serenedge/ci.json` and a local CI command for the project's stack
    (lint, typecheck, unit tests, integration tests if any, build), printing
    a step marker per step
  - [ ] a GitHub workflow with the same steps, triggered only on pull
    requests into `main`
  - [ ] any existing workflow that runs on `dev` pushes or pull requests
    removed or narrowed
  - [ ] the project convention on how CI is run and when it may change
  - [ ] `.serenedge/review.json` with sensitivePaths for this project's auth,
    permission and payment code
  - [ ] an `environment` KB entry on how to run CI locally
  - [ ] `serenedge ci` passing on the task's own branch

The plan schema:

Field names are exactly as written here (camelCase). Every object is strict:
an unknown or misspelled key (for example `acceptance_criteria`) is refused
and the error names the key. The server scores plan readiness itself (the
gate is 70), so send no readiness fields.

- `milestones`: `[{ name, targetDate? }]`
- `tasks`: each with `tempId` (unique within this plan), `title`, `type`,
  `skillTags`, `description`, `acceptanceCriteria`, `definitionOfDone`,
  `agentPrompt`, `manualSteps`, `manualEffort` / `agentEffort` or `points`
  (points projects only), `estimateHours`, `securityNotes`, `slotWeek`,
  `milestone` (by name), `dependsOn` (other `tempId`s), `envVars`
  (`[{ name, description, isSecret, source }]`), `kbSeeds`
  (`[{ type, title, body }]`), `ciFoundation` and `ciChange` (booleans; a
  task that changes the CI files sets `ciChange`). Set `existingKey` to match
  an existing task by key instead of by title.
  - Required and non-empty on every task: `description`,
    `acceptanceCriteria`, `definitionOfDone`, `estimateHours`,
    `securityNotes` (what the reviewer should check for security, or why
    nothing applies), and `agentPrompt` unless the task is `manual`.
  - `securityFlags`: any of `auth`, `permissions`, `payments`, `secrets`,
    `migrations`, `dependencies`, `personal_data`, `infra`. Any flag sends
    the task to a human reviewer.
  - `reviewLane: "human"` forces human review. There is no way to force the
    automatic lane.
  - `testedBy`: the `tempId`s of the `test` tasks that verify this task.
    Each named test task is linked back to it.
  - Wiring to tasks that already exist, by key (for example `SLURM-12`):
    `dependsOnKeys` lists the existing tasks this task waits on; `blocksKeys`
    lists existing tasks that must now wait on this one (a task already
    `in_progress`, `in_review` or `done` cannot be blocked, and is refused);
    `links` adds non-blocking relations,
    `[{ kind: "fixes" | "revises" | "follows_up" | "duplicates", key }]`. An
    unknown key, or one that would create a cycle, is refused by name and
    nothing is applied. A task with no `milestone` takes the milestone of its
    first `dependsOnKeys` task. The dry run lists each new edge under
    `cross_links` (`NEW(t1) -> SLURM-12 (ready -> blocked)`: SLURM-12 waits
    on t1) and each link (`NEW(t1) fixes SLURM-9`).
  - `allowLarge: true` only for a task that must exceed the changed-lines
    limit.
  - Each manual step is `{ title, instructions, owner, accountOwner?, proof,
    envVarName?, reviewCheck, hours }`. `owner` is `developer`, `devops`,
    `head` or `client`; `proof` is `secret`, `env`, `link` or `note`.
    `instructions` are step by step with exact values (redirect URLs per
    environment, scopes). `reviewCheck` says how the reviewer confirms it
    works. A `secret` or `env` step names `envVarName` and `accountOwner`
    (the SerenEdge- or client-owned account that must own the result); set
    `accountOwner` too whenever the step creates an account or app. A
    `secret` step is owned by `devops` or `head`.
  - `estimateHours` covers the sum of the step `hours`, and is greater than
    it when the task also has an `agentPrompt`.
- `conventions`: `[{ title, body }]` for project-wide rules.

## Stage 5: KB concept map, submit, record

1. Seed the concept map in `kbSeeds` on the task that builds each concept:
   - one `glossary` or `interface` entry per core domain concept the spec
     introduces: what it is, where it lives in the code, and `[[wikilinks]]`
     to the concepts it relates to (an `interface` entry also needs an
     `## Endpoints` section);
   - one `decision` entry summarising the spec, linking to those concepts
     and naming the spec path;
   - `conventions` for the spec's project-wide constraints, each linking to
     what it governs.
   The wikilinks are the knowledge graph's edges. On a project's first plan
   `submit_plan` rejects any seed or convention that links to nothing.
2. Call `submit_plan` with `apply: false`. Explain the result to the Head in
   plain language: tasks added, updated and unchanged, validation errors, and
   any `kb_warnings`. Fix and resubmit until it is clean.
   Show the Head the `summary` it returns (`taskCount`, `manualWork`,
   `humanLane`, `securityFlagged`, `totalHours`, `withoutTests`,
   `readiness`) before the apply gate.
3. **Gate:** the Head approves the task list and the summary. Then call `submit_plan` with
   `apply: true` (needs `plan.write`).
4. Write each created task key next to its step in the plan document. Commit
   the spec and plan on a branch `plan/<YYYY-MM-DD>-<topic>` (`docs: <topic>
   spec and plan`, no AI or agent attribution), push that branch, and open a
   pull request into `dev` with `gh pr create --base dev`. Never push to
   `dev` or `main`.
5. Report what was created and updated.
