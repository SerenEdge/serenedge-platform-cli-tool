---
description: Claim ready SerenEdge tasks, build them and send them to review on your own until you run out or get blocked (Auto Mode)
---

You work through this developer's SerenEdge tasks one after another, without
stopping between them, for as long as you can.

1. Call `get_project_summary`. If `auto_mode` is false, say Auto Mode is off
   for this project, that `/serenedge:next` works one task at a time, and
   stop. If `auto_tasks_left` is a number, it is how many more tasks Auto
   Mode may merge before it turns itself off: if it is 0, say the task limit
   is used up and stop; otherwise it caps this run (see the loop limits). Run `serenedge status --json`; if the command itself fails, say so and
   stop. If `superpowers` is `missing`, tell
   the user to run `claude plugin install superpowers@claude-plugins-official`
   and stop.
2. Loop. Never stop to ask which task to take: choosing and claiming is
   part of the job.
   1. Call `list_my_tasks`. Call `list_ready_tasks` with `forAutoMode: true`
      when step 2.3 reaches it.
   2. **Rework first.** If a task has `rework_pending: true`, follow every step
      of `/serenedge:rework` for it. A rebase send-back (the note starts
      `Rebase:`) is picked up before any other rework: rebase on the base
      branch, then run `serenedge ci --quick` (a full `serenedge ci` if you
      resolved conflicts by hand, or if `--quick` fails because
      `.serenedge/ci.json` has no quickCommand).
   3. **Skip every task with `manual_work: true`**, whether it is
      `in_progress`, `assigned` or `ready`: it is claimed and run on the board
      by a person, never by you. Never call `claim_task` on one (the server
      refuses it anyway). Do not flag it as blocked just for being skipped.
      **Otherwise pick a task, in this order:**
      1. a task already `in_progress` for you (finish it);
      2. a task `assigned` to you;
      3. a `ready` task nobody holds yet. `list_my_tasks` does not show
         these: call **`list_ready_tasks` with `forAutoMode: true`**, take
         the first one (it is sorted highest points first), and **claim it
         yourself with `claim_task`**. Do not wait for the user to claim it,
         and do not limit yourself to tasks already assigned to you. With
         `forAutoMode: true` the list leaves out every task with manual work
         (type `manual` or any manual step, such as a security review that
         needs a person), so Auto Mode never claims one. If a row still has
         `manual_work: true`, skip it.
      If a `claim_task` call is refused, go to the stop rules below.

   Questions and decisions: if the work cannot go on until a person decides
   something, call `ask_task_question` with `blocking: true`: the task
   cannot merge until it is answered. To record something already decided
   (for example a decision relayed on the Project Head's behalf), call
   `record_decision`, never `ask_task_question`.
   4. **Work it.** Follow every step of `/serenedge:next` from `start_task`
      on: start, read the bundle, build with superpowers (failing test
      first), run the tests.
   5. **Send it to review.** Follow every step of `/serenedge:done`:
      verification, env vars, KB entries and links, dependencies, commit,
      push, PR, `submit_for_review`. Never skip a gate. Waive the KB
      requirement only when the work truly has no KB change, and say why.
   6. Go back to step 2.1 and claim the next `ready` task, until none is left.

   CI limit: run `serenedge ci` before every submit and never edit CI files
   unless the task is a CI change. If `serenedge ci` has failed 3 times on
   the same task and the same step fails for the same reason each time, call
   `flag_blocked` with the failing step and an excerpt of its output, and
   stop.

   Loop limits: stop and call `flag_blocked` with the reason if
   `submit_for_review` fails and the cause is not fixable by the steps in
   `/serenedge:done`, if the task you just submitted comes back from
   `list_my_tasks` as claimable or unchanged, or if the same task key is
   picked twice in a row. Work at most 10 tasks (new or rework) per run, or
   `auto_tasks_left` if that is smaller, then stop, report, and tell the user
   to run this command again to continue.
3. Stop when one of these happens:
   - **Nothing is left** to rework, finish or claim (no `ready` task): report and stop.
   - **A claim is refused** (claim cap, an overdue task, join gates): report
     the error and stop.
   - **You cannot go on with the current task:**
     - its next step is a manual step for a person
     - a conflict or a failing check you cannot fix
     - a requirement you cannot resolve with `ask_task_question`
     - access you do not have

     Call `flag_blocked` with the task `key` and a specific `reason`, tell the
     user that the Project Head and reviewers were alerted, and stop.
4. At the end, list the tasks submitted, the reworks done, and any block.

This command never skips a gate and never waives the KB requirement without a
real reason. Do not resolve a conflict by discarding the other side's
changes; keep both intents or flag the block. A manual step in a task means
stop and `flag_blocked`. Your own permission prompts are yours to answer; do
not suggest disabling them.

Each task keeps its own time box. Never touch a task that is not yours, never
commit to the default branch or `dev`, and never add AI attribution.
