# How the graduation workflows work

## Flight detection and execution

[Flight](../example_workflows/flight-graduation.json) and [Flight inline](../example_workflows/flight-graduation-inline.json) go from Sync and Prepare directly to [Graduate Flight](../nodes/graduate-flight/main.mjs). There is no separate detector, analysis Agent or approval prompt. The executor verifies the synchronized workspace and one input, then works on a new branch. Run authorizes local edits. The Draft switch defaults to off.

**FoR.** The program builds X-Killer and runs `rush flight-killer --id <number>` once, without a package or PR flag. Flight-Killer performs the search. The program does not scan application code first. A missing or protected Flight, error or incomplete report stops the run even on exit zero. Neither the program nor an Agent substitutes manual edits for Flight-Killer.

After Flight-Killer reports success, the program compares its ID, names and paths with the actual TypeScript patch against the synchronized SHA. It checks for missed calls and includes wrapper consumers in cleanup and validation even if the tool did not change them. A caller-only edit must remove a reference before the program will unstage it. A name in a comment is not evidence.

The program can verify `_SPFlight.isEnabled(60539)`, an explicit local numeric enum member, or `FeatureOverrides.isFeatureEnabled({ ODB: 60539 })`. Recognizing a removal does not mean the installed Flight-Killer supports that call form.

**ECS.** The executor resolves the exact client key in `EcsClientFlights.json` and verifies the imported `_SPFlight.isEcsFlightEnabled` or `isEcsFlightEnabled` binding. It replaces only matching calls with `true` and never changes the manifest. A registry entry or test alone is not a target.

**Evidence and delivery.** The [source checks](../nodes/graduate-flight/scan.mjs) exclude tests, mocks, fixtures, declarations and ECS infrastructure as targets. They do not establish every dynamic or cross-file reference. Limits are 256 files per search, 256 changed paths across all repairs, 32 MiB of source, 64 calls, three Rush projects and less than 48,000 bytes for the execution plan. The program stops rather than selecting a subset.

Graduate Flight sends the plan directly to delivery and a copy through the validation chain in `flight-context.json`. The [Flight policy](../nodes/graduate-flight/policy.mjs) protects sibling controls, polarity and the enabled results of direct holders. The cleanup and independent review Agents run only after a patch exists. Up to three rounds precede final validation. Delivery compares the original plan, Draft choice and verified patch. Publication also checks the ADO identity and exact remote commit. [Inspect the checkout after a failure](troubleshooting.md#flight-detection-or-execution-fails).

## KillSwitch detection and execution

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
    D -->|candidates| G["10 Execute approved X-Killer"]
    H -->|approved_targets| G
    B -->|create_pr| G
    CS --> G
    G --> C["17 Collect diagnostics"]
    C --> R1["18-21 Cleanup, apply, review, record"]
    R1 --> R2["22-25 Repair round 2"]
    R2 --> R3["26-29 Repair round 3"]
    R3 --> F["30 Final validation"]
    F --> L["31 Verified delivery"]
    B --> L
    H --> L
    D --> L
    L --> V["11 Validation results"]
    L --> U["12 Draft URL or local branch"]
    L --> P["13 Review patch"]
    L --> E["32 Verification evidence"]
```

## Why the Agent gets a file instead of a repository

Selecting a Codespace picks a machine. Giving an Agent a repository as `code` requests a checkout for that job. The templates leave `code` disconnected. Analysis reads `candidates.json`. After approval, separate [repair](../ks-cleanup-and-repair/SKILL.md) and [review](../ks-review/SKILL.md) jobs read `ks-context.json`. Only the program nodes are instructed to modify the existing checkout. A Codespace is not a per-Agent filesystem sandbox.

Each job writes its own results in its temporary directory. Factory transfers files between jobs. A separate link carries the program's context directly to the next program, not through the Agent. An Agent supplies only edits or findings for that context ID. No Agent output supplies the list of approved GUIDs or the publication flag.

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

Node 9 receives the detector's object, not the Agent's prose. Node 7 supplies the same Boolean to the approval question, execution and delivery. Approval covers all targets and their associated cleanup. The notes output is not connected.

[Graduate](../nodes/graduate-killswitches/main.mjs) requires a nonempty scan equal to the approved object. It repeats detection and compares the full result before it creates a branch. A changed checkout, changed evidence, or different run is not a valid continuation.

## What happens after approval

1. **Execute once.** Build `@msinternal/x-killer` and run `rush ks-killer --id <comma-separated-guids> -p <package>` per target project. Check the reported GUIDs and actual tracked TypeScript diff. X-Killer stages files before formatting. Only when the staged patch exactly matches the working tree against the approved base and stays in approved projects does execution unstage the verified paths. It rechecks the unchanged patch and empty index. Repair never reruns X-Killer.
2. **Diagnose.** [Check](../nodes/check-ks-graduation/main.mjs) derives project owners from the whole diff. It runs Rush build, `rushx lint` where defined and `rush test -o <package> --include-phase-deps --verbose`. It skips dependent checks for a failed build. Repairable failures carry bounded diagnostic lines. Execution, authentication, missing test phase and missing positive test-count errors are not green results.
3. **Clean and repair.** The first Agent reviews even a passing patch. The [applier](../nodes/check-ks-graduation/repair.mjs) accepts exact replacements, deletions or restorations of earlier repair deletions, never shell commands or raw patch headers. It checks the branch, run, Codespace, base and diff identity between steps. Changed patches get fresh checks, including `git diff --check`. No new files, generated folders or project configuration edits. The 12 MiB context prioritizes changed sources, diagnostic paths and nearby files in affected projects. `omitted` counts eligible siblings excluded for size or encoding. Changed sources must fit. Each response is limited to 2 MiB.
4. **Review independently.** A separate Agent examines the complete patch, diagnostics and residual references. Concrete findings feed the next round. Factory has no back edges, so both graphs include three repair/review pairs. Once checks are green and no findings remain, later Agents still run but return empty results without changing the patch or repeating Rush. Unresolved failures or findings block final delivery.
5. **Verify and deliver.** Rerun the final checks, require `git diff --check`, and compare the exact reviewed patch. [Delivery](../nodes/publish-ks-graduation/main.mjs) rechecks approval, Draft choice and patch identity. It writes `ks-graduation.patch` and `ks-verification.json` with the base, SHA-256, commands, diagnostics, edits, review history and test counts. With Draft off, `pr_url` is empty, `validation_results.head` is the base commit and edits remain uncommitted.
6. With Draft on, the [publisher](../nodes/graduate-killswitches/publish.mjs) derives the branch alias from the authenticated Azure DevOps identity, not the scan alias. It checks the staged and committed diff against the validated patch. It pushes `user/<alias>/graduate-ks-<run-id>` and requests a draft.

The publisher reads back the remote tip and checks the active draft, author, refs, head, and absence of auto-complete. Delivery returns to clean local `main` after successful publication. A later failure can still leave a branch or PR behind. The pack does not merge, mark a PR ready, change rollout settings, or establish that a change is safe to deploy.

## What counts as a test run

Each validation looks for a new `common/temp/telemetry/telemetry_*.json` entry for `rush test --only <package>` and the exact `<package> (test)` operation. Skipped build dependencies do not invalidate an executed test. If the target itself was skipped or restored from cache, the program ignores the replayed output and runs `rushx _phase:test` once in that project after the dependency-aware Rush command succeeds. It never retries a failing test command as a cache hit.

The [evidence reader](../nodes/check-ks-graduation/test-evidence.mjs) recognizes Jest `Tests:` totals and Heft `Tests finished:` summaries. It cross-checks a new or rewritten `jest-output/JUnit.xml` from the same project and invocation, or uses that report alone if the console has no summary. Only counts are retained. Missing, contradictory, failed or zero-pass results block delivery. The same rule applies after repairs and during the final check.
