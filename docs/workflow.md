# How the ODSP-Web workflows work

## ADO Bug investigation and fix

Both [Bug](../example_workflows/ado-bug-investigation-and-fix.json) and [Bug inline](../example_workflows/ado-bug-investigation-and-fix-inline.json) require one work item link. The program reads the original Bug with the Codespace identity. It binds the ID, revision, user, synchronized commit, run and Draft choice. It sends the investigation Agent the title, state, area, tags, description, repro steps, acceptance criteria and up to ten recent comments. It checks up to four attachments of up to 2 MiB each, including PNG/JPEG screenshots and text from TXT, MD, JSON or log files. It records missing optional evidence. The load node constructs its own ADO requests instead of following links in Bug content.

The investigation Agent alone gets a disposable `code` checkout pinned to that SHA. It returns a proposed explanation, a local reproduction plan and exact source excerpts, or an exception. The program checks the cited lines against the synchronized commit. A matching area or an Agent's confidence alone is not proof of ownership. Limit the repair to at most 12 cited TypeScript files under `src` in up to three Rush packages. Preparation runs `rush install` only for an in-scope case.

| Outcome | Next action |
| --- | --- |
| `OUT_OF_SCOPE` or `INSUFFICIENT_EVIDENCE` | Pause with the finding and missing evidence. Do not start the fix. |
| `NOT_REPRODUCED` | The named test already passes on the original code. Pause without editing the product. |
| `INCONCLUSIVE` | No trustworthy failing assertion, suitable fixture or supported test environment. Pause with the reason. |
| `REPRODUCED` | The same named regression must pass on the reviewed patch. Only this branch can start the fix Agent. |

Each decision uses two complementary program nodes. The unselected one writes `WF_SKIP`, which skips its dependents. Exception branches end at **Approval** and **Preview**. An acknowledgement is not connected to the fix or delivery. A run that finishes after acknowledgement has an investigation report, not a verified fix. Access, malformed handoff, workspace and execution errors are distinct failures.

**BEFORE.** The test Agent can select an existing test or propose a new one in an existing source directory. It cannot supply a command. The selected assertion must reference a direct relative import of the investigated product, or a value derived from it. A new test cannot share a compiled filename with an existing suite. The program creates a run-specific branch, checks that only the test was added, builds the owner and invokes its `_phase:test` script for the compiled CommonJS file. A fresh `jest-output/JUnit.xml` must identify exactly one matching executed case. BEFORE requires a failing test process, no other failures, and the predicted single-line Jest `Expected` and `Received` mismatch. A skipped case, stale report, setup error or unmatched failure cannot authorize a fix. On a clean pause, the program removes only its own unchanged test addition and returns to `main`.

**Fix and AFTER.** A program applies exact edits to the investigated files and can add one dedicated KillSwitch module. The test file is immutable. The program checks that selecting the activated branch of the assigned guard restores the original source syntax, apart from the guard declaration and its imports. Independent review checks the test's connection to the reported symptom, actual guard coverage, fallback behavior and the full diff. Up to three repair/review rounds use the same package checks as the other workflows. A green package suite does not substitute for re-running the original named test. Final verification repeats the checks on the reviewed bytes.

**Delivery.** The program compares the original Bug binding, BEFORE plan, Draft choice, test identity, patch hash and latest work item revision. It emits a patch and `bug-verification.json` with local evidence. A Draft must also match the published commit, author, branch and target and have auto-complete off. There is no browser verification or ADO work item mutation. See [recovery](troubleshooting.md#ado-bug-pauses-or-fails).

## Flight detection and execution

[Flight](../example_workflows/flight-graduation.json) and [Flight inline](../example_workflows/flight-graduation-inline.json) use the same local-search flow. After Sync and Prepare, [Graduate Flight](../nodes/flight-request/main.mjs) binds one target, ON or OFF, the Draft choice, run, Codespace and commit. It gives the [graduation Agent](../flight-graduate/SKILL.md) a request file and a temporary checkout of that commit. The original request goes straight to the program. No separate scan or approval prompt precedes the search.

The Agent checks the SHA, searches locally with `git grep`, follows imports, descriptors, wrappers and consumers, and returns exact replacements in `proposal.json`. The checkout is disposable. The Agent cannot choose a new target, direction, branch or Draft setting in the proposal. The program accepts no commands or arbitrary patches. A blocked search stops without a graduation branch.

[Prepare Flight graduation](../nodes/graduate-flight/main.mjs) verifies the same workspace, request and reply. It compares all proposed paths, lines, original expressions and replacements with the [source bindings](../nodes/graduate-flight/bindings.mjs) at that commit. ON selects `true` and OFF selects `false` at the target read, not necessarily at the enclosing condition.

If a function only checks the Flight, [wrapper discovery](../nodes/graduate-flight/wrappers.mjs) follows its callers, aliases, re-exports and test references. The checked substitutions stay in a `pendingSelection` snapshot, not in the checkout. The cleanup Agent must remove those functions, including public exports, simplify their callers and update tests in one batch of at most 200 edits. An incomplete proposal goes back for repair without writing a partial patch. Build, lint and tests run on the combined patch, followed by independent review and final verification. Functions with other work keep their independent conditions. Without pure wrappers, the program applies the verified substitutions before collecting diagnostics as usual.

| Input | Examples of source evidence |
|---|---|
| FoR number | `_SPFlight.isEnabled(id)`, `FeatureOverrides.isFeatureEnabled({ ODB: id })`, `Features.isFeatureEnabled`, `isSPFeatureEnabled`, ODSP Next and PLT helpers, local forwarding functions, numeric enum and table members. A mixed descriptor keeps its other channels and changes only the ODB value. |
| ECS key | `_SPFlight.isEcsFlightEnabled(key)`, `isEcsFlightEnabled(key, snapshot)`, `FeatureOverrides.isEcsFeatureEnabled`, `isEcsFeatureEnabled`, `Features.isFeatureEnabled` and `isSPEcsFeatureEnabled` with an `ODBECS` descriptor. Indexed readers require the exact key and matching client index. |

An absent `EcsClientFlights.json` entry does not veto an exact, unambiguous boolean use. The summary and evidence report the missing entry. A registry entry alone is not a target. Legacy numeric `ECS`, `ODC`, negative debug IDs and multi-valued experiments are not interchangeable with a FoR number or a modern ECS key. A matching word in another provider is not proof of identity. The workflow never edits the manifest or rollout.

The [source checks](../nodes/graduate-flight/scan.mjs) use the TypeScript parser from the checkout's installed `ts-morph` dependency, not a Flight-Killer build or Code Search. They verify tracked TS and TSX files, excluding tests, mocks, fixtures, declaration files and ECS infrastructure as targets. They follow static table lookups and named exports. A default-exported gate needs manual inspection because its importers can use arbitrary names. A paired EAP or Stream check must preserve the other Flight or experiment using the available imports. Dynamic lookups, unverified providers and composite helpers that cannot be reduced safely need manual inspection. The Agent must report unresolved references instead of graduating a subset. Limits are 256 candidate files, 32 MiB of source, four export search rounds, 64 substitutions, three Rush projects, a plan under 48,000 bytes and 256 changed paths across repairs.

The program sends the plan directly to delivery and a copy through `flight-context.json`. The [Flight policy](../nodes/graduate-flight/policy.mjs) checks sibling controls and polarity and sends remaining target declarations back for cleanup. Cleanup and independent review receive snapshots and diagnostics, not a second code checkout. Validation includes affected consumer packages even if their source did not change. Up to three repair and review rounds precede final validation. Delivery compares the original plan, Draft choice and reviewed patch. Publication also checks the ADO identity and exact remote commit. [Inspect the checkout after a failure](troubleshooting.md#flight-detection-or-execution-fails).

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

Selecting a Codespace picks a machine. Giving an Agent a repository as `code` requests a checkout for that job. Only the Flight search and Bug investigation Agents get one. The KillSwitch templates leave `code` disconnected. Analysis reads `candidates.json`. After approval, separate [repair](../ks-cleanup-and-repair/SKILL.md) and [review](../ks-review/SKILL.md) jobs read `ks-context.json`. Only the program nodes are instructed to modify the existing checkout. A Codespace is not a per-Agent filesystem sandbox.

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
