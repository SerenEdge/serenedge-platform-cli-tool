---
description: Finish the current SerenEdge task and submit it for review
---

Run this only when the task is finished properly: the work is complete, the
tests pass and nothing in the definition of done is left. It is not a
checkpoint and not a way to save progress. If the work is not finished, say
what is missing and stop instead of submitting. Submitting stops your clock
and sends the task to a reviewer, so a half-done task wastes their time.

When this is a rework after a reviewer sent the task back (you started it with
`/serenedge rework`), the same steps apply: push to the existing branch, and
the existing PR updates itself instead of a second one being opened.

Wrap up the task you have been working on:

1. Run the superpowers verification-before-completion skill, which reads the
   output of the local CI gate. Run `serenedge ci` in this session. If it
   fails, read the failing step, fix it, commit, and run it again until it
   passes. Never edit CI files (`.serenedge/ci.json`, the local CI script,
   workflows) unless the task is a CI change. After the PR exists in step 8,
   if you added any commit after the passing run, run `serenedge ci` again
   before step 9: the platform only accepts a passing report for the PR head.
   A Rebase rework (note starts `Rebase:`) that already has a passing
   `serenedge ci --quick` on the pushed head needs no other run: submit with
   it, the platform accepts an earlier passing full report plus a passing
   quick report on the new head.
   Keep the step table the CLI printed for the summary in step 3. A project
   with no `.serenedge/ci.json` yet keeps the old check (run the full test
   suite, and lint and typecheck if it has them) until the CI foundation task
   is merged. Do not submit work without passing output you have seen. If
   `serenedge status --json` reports `superpowers` as `missing`, tell the
   user to install it (`claude plugin install superpowers@claude-plugins-official`)
   and stop.
2. Make sure every item in the task's `definition_of_done` is satisfied. Call
   `get_task` again if you need to re-read it. For each GitHub-style checkbox
   left as `- [ ]`, write one `dodChecks` entry for step 9: `item` is that
   line's text exactly (without the `- [ ]`), `evidence` is one line saying
   how you checked it (a command and its result, a file, a screenshot). An
   unticked item with no matching `dodChecks` entry blocks the review
   transition. Never confirm an item you have not actually done.
3. Write a short summary (3-6 sentences): what changed, which files, how it
   was tested (include the step table `serenedge ci` printed), and anything the reviewer should look at closely.
4. Environment variables. Scan your diff for new references
   (`process.env.X`, `os.getenv("X")`, `${X}` in compose, `X=` in `.env`
   files). For each one not already in the registry, call `register_env_var`
   with the task key, the name, a description, whether it is a secret, its
   source, and the environments it is required in. If a flagged name is a
   false positive or is owned elsewhere, call `ignore_env_name` with a reason.
5. Draft the knowledge the work produced and write it.

   What the submit gate requires, by task: a `ui` task needs `ui_system`; a
   `dev` task `interface` or `decision`; a `deploy` task `environment`; a
   `test` task `error` or `decision`; a `manual` task `setup`. Any task with
   manual steps also needs a `setup` entry. The diff adds more: a migration
   change needs `interface` or `decision`, a dependency manifest change needs
   `decision`, and the project's `.serenedge/review.json` `kbRules` can add
   others for paths such as routes.

   Set `codePaths` (globs such as `apps/web/src/app/api/auth/**`) on the
   interface, decision and setup entries you write, naming the code they
   describe. If your diff changes code an existing entry describes and you did
   not edit that entry, either edit it with `propose_kb`, or pass its key in
   `kbReconfirm` at submit when it is still accurate. The submit names any
   stale keys it finds.

   For each new interface, decision, convention or UI-system change, call
   `propose_kb`. The write is **live at once**: it is attributed to this task
   and to you, other developers' agents can find it immediately, and the
   reviewer sees it next to your PR and can revert it. Two kinds of change are
   the exception and wait for a `kb.approve` holder before they take effect: a
   change to a `convention`, and any deprecation (`deprecate: true` with
   `entryKey`). The response says `status: "live"` or `status: "pending"`.

   To change an existing entry set `entryKey` **and** `baseVersion`, the
   `version` you saw in `read_kb` or in `draft_kb_context`. If someone changed
   the entry since, the call fails with a conflict naming the current version:
   call `read_kb` again, merge your change into the current body, and resubmit
   with the new `baseVersion`. Never resubmit your old body over it.

   Two rules the `submit_for_review` gate enforces, so getting them right here
   saves a round trip:

   - **Every entry you create must be connected to something.** The reliable
     way is a `[[wikilink]]` in its body pointing at an existing entry, or at
     another entry you are writing in this same task. A `link_kb` edge with the
     new entry as source or target also counts. The entry exists as soon as
     you write it, so its key is final and there is no `-2` suffix to guess.
   - **An `interface` proposal must carry an `## Endpoints` section.** One list
     item per endpoint, in this shape:

     ```
     ## Endpoints

     - `POST /api/auth/login` : email and password, returns a JWT
     - `GET /api/auth/me` : the current user
     ```

     An interface that is not an HTTP surface still writes the heading, with a
     line saying it has no endpoints.

   Call `draft_kb_context` with the task key: it returns your diff, the
   project's existing entries of every active type with their current
   `version`, and a drafter prompt. Draft entries from the diff (set `entryKey`
   and `baseVersion` on one that changes an existing entry instead of
   duplicating it); if the optional AI path is on for this project you can call
   `draft_kb_proposals` instead and review its output. Present your drafts,
   then call `propose_kb` for each one the developer confirms. Because a
   confirmed write is live straight away, do not call it for a draft the
   developer has not confirmed.
   - A `dev` task needs at least one `interface` or `decision` proposal.
   - A `ui` task needs a `ui_system` proposal.
   - A `deploy` task needs an `environment` proposal.
   - If the work genuinely introduces no such change, pass `kbWaiverReason` in
     the next step instead.

Then record how the new knowledge connects. For each entry you wrote, call
`link_kb` with the entries it relates to, a `relation`, and a `note` saying
why they connect. For a convention or deprecation that is still pending, you
can name its predicted key even though it does not exist yet: the link
resolves by itself when it is accepted.

Prefer a specific relation over `relates_to` when one fits: `supersedes` when
this replaces an earlier decision, `implements` when an interface realises a
decision, `depends_on` when one cannot change without the other. If you
cannot write a note explaining the connection, do not create the link.

6. Dependencies. If the work made this task depend on another task's output
   (an interface, a migration, an env var it introduced), collect those task
   keys for `dependsOnKeys` in step 9. Every key must be a task in this
   project: an unknown key is refused. The reviewer sees them and records
   them in the plan.
7. Commit your work (message `<KEY>: short imperative summary`, no AI or agent
   attribution) and push the branch.
8. Open the pull request yourself, do not ask the developer to. The target is
   the task's `target_branch` (normally `dev`), never `main`. First check
   whether this branch already has an open PR (`gh pr list --head <branch>
   --state open`). If it does, the push in step 7 already updated it: report
   its URL and do not open another. If it does not, run `gh pr create --base
   <target_branch> --head <branch>` with the title `<KEY>: <task title>` and a
   body made of your summary from step 3. No attribution lines in the title or
   body. Take the PR URL from the command's output (or `gh pr view --json
   url -q .url`). A pull request is required: the task cannot be submitted
   without one. If `gh` is unavailable or not signed in, give the developer
   the branch name, ask them to open the PR against `<target_branch>` and
   paste its URL back to you, and wait for it before step 9.
9. Call `submit_for_review` with the task key, the summary, the PR URL from
   step 8 as `prUrl` (required: it is the link the reviewer clicks on the
   review card), `dodChecks` from step 2, `dependsOnKeys` from step 6, and
   `kbWaiverReason` if step 5 found nothing. If the call returns a "not
   ready for review" or "unregistered environment variables" error, fix each
   listed item and try again. If it says the pull request changes too many
   lines, do not trim tests or squash code to fit: tell the user the task
   needs splitting, or that the Project Head can plan it with `allowLarge`,
   and stop. If it says the task was sent back and needs
   `/serenedge rework` first, tell the user to run that.
10. Tell the user the task is in review, give the PR URL, and note that the
    clock stopped when you submitted.
