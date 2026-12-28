# ODSP-Web Bug fixes and graduation workflows

Choose a workflow for the existing `/workspaces/odsp-web` checkout. Each inline template embeds its Agent skills. Programs apply changes. Agents receive files and propose edits or report findings.

| Goal | Pack skills | Inline skills |
| --- | --- | --- |
| [Investigate and fix an ADO Bug](#investigate-and-fix-an-ado-bug) | [ADO Bug](example_workflows/ado-bug-investigation-and-fix.json) | [ADO Bug inline](example_workflows/ado-bug-investigation-and-fix-inline.json) |
| [Keep one Flight ON or OFF](#graduate-one-flight) | [Flight](example_workflows/flight-graduation.json) | [Flight inline](example_workflows/flight-graduation-inline.json) |
| [Remove KillSwitches by alias](#graduate-killswitches) | [KillSwitch](example_workflows/killswitch-graduation.json) | [KillSwitch inline](example_workflows/killswitch-graduation-inline.json) |

**Flight starts editing without an approval prompt.** Only KillSwitch graduation supports a scan-only run. Turning off Draft prevents publication, not local edits.

- [Resume a saved workflow on another computer](docs/handoff.md).
- [See how the graph handles evidence and approval](docs/workflow.md).
- [Troubleshoot a failed run or an unconfirmed draft](docs/troubleshooting.md).
- [Test the pack and upgrade a release](docs/maintenance.md).

## Prepare the Codespace

1. In **Workflows > Settings > Node Packs**, add `tonghaoch/mc-automation-nodes`.
2. Allow your `odsp-microsoft/odsp-web-codespaces` Codespace in Factory. Start on a clean `main` unless you enable the [Sync options](#sync-options). The nodes need Linux, `flock`, Git, Node 24.2 or later, Rush, `rushx` and Python 3 for JUnit reports.
3. Connect VS Code and run **Authenticate Azure DevOps**. Keep the session connected. Sync, Prepare and Graduate request the Codespace home for `~/ado-auth-helper`. They do not use your desktop Azure CLI login.

## Sync options

Both switches on **Sync existing main** default to off. They apply before Bug investigation, graduation or KillSwitch scanning.

| Option | When enabled |
| --- | --- |
| `allow_switch_to_main` | Switch from any local branch to the existing local `main` without forcing the checkout. |
| `stash_changes` | Save staged, unstaged and untracked changes in a local Git stash and clear them from the checkout. Ignored files are excluded. |

On a dirty branch other than `main`, enable **both** or Sync stops without stashing. Sync never deletes the original branch, resets local commits or automatically restores a stash. The `stash_sha` output identifies the backup, or is empty if none was needed. See [restore a backup](docs/troubleshooting.md#restore-a-backup).

## Investigate and fix an ADO Bug

Choose `ado-bug-investigation-and-fix` or `ado-bug-investigation-and-fix-inline` from `v0.0.9`. Use an authorized Codespace and a Bug whose text and screenshots you can share with Factory and its Agents. The investigation uses a temporary checkout of the synchronized commit. Fixes and tests run in the existing ODSP-Web checkout.

1. Paste one `https://dev.azure.com/onedrive/<project>/_workitems/edit/<id>` or `https://onedrive.visualstudio.com/<project>/_workitems/edit/<id>` link into **ADO Bug URL**. No package, alias or reproduction script is required.
2. Leave **Publish verified ADO draft** off for a local patch. Turning it on authorizes a commit, push and ADO draft targeting `main` only after verification. Neither option updates the Bug, posts comments, merges or changes rollout settings.
3. Select **Run**. The workflow reads the Bug and investigates its cause. For an in-scope case it runs a selected or new Jest regression on the original product. It can change product code only after the named assertion fails as predicted. See [what counts as reproduction](docs/workflow.md#ado-bug-investigation-and-fix).
4. If the run pauses, read the reason and next step. **Approve only acknowledges the report** and ends this run without a fix. Correct the missing evidence and start a new run. There is no override for a missing reproduction.
5. On success, review **RCA and BEFORE / AFTER**, **Review patch** and **Review and verification evidence**. With Draft off, preserve the uncommitted changes on `bug-preview/<run-id>`. With Draft on, check the returned URL and `user/<alias>/fix-ado-<run-id>`.

This version supports local TS/TSX regressions in compatible Rush/Heft packages. It does not run a live browser or sign in to a tenant to reproduce a UI issue.

## Graduate one Flight

Use `flight-graduation` or `flight-graduation-inline` targeting `v0.0.11`. Import the new template rather than repinning an old graph. **Verify rollout readiness before Run.** The run authorizes local edits and gives the search Agent a temporary checkout of the synchronized commit. Neither template changes rollout settings or the ECS manifest.

1. In **Graduate Flight**, enter one FoR `ExpFeatureNumber` such as `63298`, or one exact, case-sensitive ECS key. Do not enter a URL, ECS bit index, experiment variant or list.
2. Choose **ON** to keep the enabled behavior or **OFF** to keep the disabled behavior in source. The choice applies to the target read, not to an entire condition containing it. There is no default direction.
3. Leave **Publish verified ADO draft** off for an uncommitted patch on `flight-preview/<run-id>`. Turning it on authorizes a commit, push to `user/<alias>/graduate-flight-<run-id>` and ADO draft targeting `main` after verification. The workflow never merges it.
4. Select **Run**. The Agent uses local `git grep` and follows definitions and callers. For a pure Flight check, the workflow removes the function, its exports and its callers' checks together instead of leaving a constant-return helper. An unregistered ECS key requires unambiguous boolean source evidence and is flagged in the result. See [supported forms and limits](docs/workflow.md#flight-detection-and-execution).
5. Review the patch and `flight-verification.json` after cleanup, independent review and final validation. Flight graduation no longer runs Flight-Killer or needs its Code Search PAT. Sync, checkout, package feeds and optional publication still require their normal access.

## Graduate KillSwitches

1. Open `killswitch-graduation` or `killswitch-graduation-inline` from this pack. Set **Detect by alias** to the Microsoft alias to review. Leave **Publish ADO draft after approval** off for the first run.
2. Start the workflow. Sync fast-forwards `main` only. **Prepare ODSP-Web Dependencies** runs `rush install` with the checked-in lockfile before detection, even for a scan-only run. It never runs `rush update`. Do not edit the checkout or run other Rush commands during the workflow.
3. At **Approval**, check the SHA and every GUID against the scan. The detector looks for named TypeScript wrappers around `KillSwitch.isActivated` with a literal GUID and direct `alias:` attribution. It does not prove ownership or rollout status. Approval includes sending affected source snapshots, diffs and diagnostics to the repair and review Agents as Factory files. Check each switch and the source scope before approval.
4. To scan only, cancel at **Approval**. Cancel if the scan is empty or any target is uncertain. Approval applies to the entire list. Notes do not change it.
5. Approve the list to rerun the scan at the same SHA and run X-Killer once per target project. The cleanup Agent checks for orphaned code, styles and tests even on a green build. Each repair is applied by a program and reviewed independently. After at most three repair rounds, final validation must pass before delivery.
6. Review **Validation results**, **Verification and cleanup evidence** and **Review patch**. Each test check records the target Rush result, the command that ran the tests, the count source and totals. Check any uncertain references outside the supplied projects. A green build cannot prove that every unreachable path is gone.

With publication off, the edits remain uncommitted on `ks-preview/<run-id>`. Preserve them manually or enable both Sync options for the next run.

To publish, turn on **Publish ADO draft after approval** before starting a new run. Approval then also authorizes a commit, a push to `user/<alias>/graduate-ks-<run-id>`, and an Azure DevOps draft PR targeting `main`. The delivery node checks the draft and its head before returning to `main`. It never merges the PR or changes rollout settings.

If a step fails, inspect the checkout first. If a push or draft request might have reached Azure DevOps, check the remote branch and PR before retrying. The workflow does not discard changes or retry publication.

## Maintain the pack

Run `npm ci`, `npm run build`, and `npm test` from the pack root. Factory copies each node folder separately. Edit the [sources](docs/maintenance.md#edit-the-source-not-its-copies) and include the generated copies. Tests use local Git repositories and simulate Rush and Azure DevOps.
