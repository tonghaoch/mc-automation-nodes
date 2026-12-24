# How the KillSwitch workflow works

The [pack skill](../example_workflows/killswitch-graduation.json) and [inline](../example_workflows/killswitch-graduation-inline.json) graphs separate three decisions. The detector identifies candidates. The Agent explains the evidence. A person decides whether X-Killer may act on that exact list.

```mermaid
flowchart LR
    CS["1 Load Codespace"] --> S["2 Sync existing main"]
    CS --> D["3 Detect by alias"]
    CS --> Install["14 Prepare ODSP-Web Dependencies"]
    S -->|workspace| Install
    Install -->|workspace| D
    D -->|evidence file| A["5 Review evidence only"]
    K["4 KS analysis rules"] --> A
    CS --> A
    A --> R["6 Candidate report"]
    A --> Q["8 Explain approval scope"]
    B["7 Draft switch"] --> Q
    Q -->|question| H["9 Approve the exact scan"]
    D -->|item| H
    D -->|candidates| G["10 X-Killer and validation"]
    H -->|approved_targets| G
    B -->|create_pr| G
    CS --> G
    G --> V["11 Validation results"]
    G --> U["12 Draft URL or local branch"]
    G --> P["13 Review patch"]
```

## Why the Agent gets a file instead of a repository

Selecting a Codespace picks a machine. Giving an Agent a repository as `code` requests a checkout for that job. Two Agents on one machine need not share a checkout. The template leaves `code` disconnected and sends only `candidates.json` and the [analysis skill](../skills/ks-analysis/SKILL.md) to the Agent.

The four programs use the existing primary checkout. They write evidence and patches to temporary output files, not into the source tree. A temporary job directory is not a substitute for the checkout. The skill describes how to read evidence. It does not grant Git access, approve targets, or publish a PR.

## What Sync guarantees

[Sync](../nodes/sync-odsp-web/main.mjs) checks the repository, local branch and Git operation state before changing anything. The [optional switches](../README.md#sync-options) allow a local stash and a switch to the existing `main`, in that order. Neither is implicit. A missing local `main`, detached HEAD or unfinished Git operation blocks both actions.

Before stashing or switching, Sync fetches remote `main` and refuses a local `main` that is ahead or has diverged. It rechecks the original branch and commits after the fetch. Only a clean `main` advances by fast-forward. Sync returns a `workspace` containing `repository`, `codespace`, `runId`, `branch`, and `sha`. The separate `stash_sha` output does not change the workspace or approval payload.

[Prepare](../nodes/prepare-odsp-web-dependencies/main.mjs) verifies that workspace before and after `rush install`. Only a successful install on the same clean `main` returns the workspace to Detect. Detect and Graduate [verify the workspace](../nodes/sync-odsp-web/workspace.mjs) against the current checkout and local `origin/main`. They do not fetch a newer base after approval. The SHA identifies the scanned snapshot, not a promise that remote `main` has stopped moving.

Each program uses a nonblocking `flock` on the checkout's `.git` directory. The lock covers one program invocation, not the entire approval wait. Other Git clients need not respect it.

## What counts as a candidate

The [scanner](../nodes/detect-killswitches/scan.mjs) searches tracked `.ts` and `.tsx` files at the recorded SHA. It excludes common test, mock, fixture, and declaration paths. It uses the TypeScript parser from `ts-morph` in the checkout's X-Killer project.

A match needs a supported named function or arrow wrapper, a direct `KillSwitch.isActivated` call, and a literal GUID as its first argument. The call text must contain the alias followed by a colon, with an optional `@microsoft.com` suffix. Matching ignores case. A file header or a partial alias is not enough.

The result is `{ workspace, alias, targets }`. Each target has `guid`, `name`, `path`, `line`, and `evidence`. The Agent receives a file with the same data. An empty result means no matching wrappers under these rules. It does not establish ownership, inactivity, or the absence of other KillSwitch patterns.

Duplicate GUID declarations, parse errors in files selected for parsing, evidence over 2,048 characters, and a serialized scan of 48,000 characters or more stop the scan. The detector does not silently truncate the list.

## What approval authorizes

Node 9 receives the detector's object, not the Agent's prose. Node 7 supplies the same Boolean to the approval question and Graduate. The link takes precedence over the unwired widget default shown in the node file. Approval covers all targets. The notes output is not connected.

[Graduate](../nodes/graduate-killswitches/main.mjs) requires a nonempty scan equal to the approved object. It repeats detection and compares the full result before it creates a branch. A changed checkout, changed evidence, or different run is not a valid continuation.

## What happens after approval

1. Graduate maps each target to a project in `rush.json`. It builds `@msinternal/x-killer` and runs `rush ks-killer --id <comma-separated-guids> -p <package>` per target project.
2. It checks the GUIDs reported by X-Killer and the saved diff. It expects tracked TypeScript edits or deletions, rejects unexpected GUID removals, and checks that approved GUIDs are gone from tracked TypeScript. It runs `git diff --check`.
3. For each changed project, it requires a test phase, builds the project, runs `rushx lint` if defined, and runs the Rush tests. The output must report passing tests and no failed tests. It checks that validation did not change the patch.
4. It writes `ks-graduation.patch`. With Draft off, `pr_url` is empty and `validation_results.head` is the base commit. The local changes are **not committed**.
5. With Draft on, the [publisher](../nodes/graduate-killswitches/publish.mjs) derives the branch alias from the authenticated Azure DevOps identity, not the scan alias. It checks the staged and committed diff against the validated patch. It pushes `user/<alias>/graduate-ks-<run-id>` and requests a draft.

The publisher reads back the remote tip and checks the active draft, author, refs, head, and absence of auto-complete. Graduate returns to clean local `main` after successful publication. A later failure can still leave a branch or PR behind. The pack does not merge, mark a PR ready, change rollout settings, or establish that a change is safe to deploy.
