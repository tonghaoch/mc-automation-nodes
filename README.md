# Review and graduate ODSP-Web KillSwitches

Use the [pack skill template](example_workflows/killswitch-graduation.json) or the [inline template](example_workflows/killswitch-graduation-inline.json) to scan the existing `/workspaces/odsp-web` checkout. Both templates use the same approval, X-Killer, cleanup, review and validation steps. The inline version embeds all three skills. Neither asks an Agent to write directly to the checkout.

**Moving to another computer?** [Resume your saved workflow](docs/handoff.md). For a scan only, cancel at **Approve the exact scan**. Turning off Draft still allows local edits after approval.

- [See how the graph handles evidence and approval](docs/workflow.md).
- [Troubleshoot a failed run or an unconfirmed draft](docs/troubleshooting.md).
- [Test the pack and upgrade a release](docs/maintenance.md).

## Prepare the Codespace

1. In **Workflows > Settings > Node Packs**, add `tonghaoch/mc-automation-nodes`.
2. Allow your `odsp-microsoft/odsp-web-codespaces` Codespace in Factory. Start on a clean `main` unless you enable the [Sync options](#sync-options). The nodes need Linux, `flock`, Git, Node 24.2 or later, Rush, `rushx` and Python 3 for JUnit reports.
3. Connect VS Code and run **Authenticate Azure DevOps**. Keep the session connected. Sync, Prepare and Graduate request the Codespace home for `~/ado-auth-helper`. They do not use your desktop Azure CLI login.

## Sync options

Both switches on **Sync existing main** default to off. They apply before scanning, even if you later cancel at Approval.

| Option | When enabled |
| --- | --- |
| `allow_switch_to_main` | Switch from any local branch to the existing local `main` without forcing the checkout. |
| `stash_changes` | Save staged, unstaged and untracked changes in a local Git stash and clear them from the checkout. Ignored files are excluded. |

On a dirty branch other than `main`, enable **both** or Sync stops without stashing. Sync never deletes the original branch, resets local commits or automatically restores a stash. The `stash_sha` output identifies the backup, or is empty if none was needed. See [restore a backup](docs/troubleshooting.md#restore-a-backup).

## Run the template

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

Run `npm ci`, `npm run build`, and `npm test` from the pack root. Factory copies each node folder separately. Edit `workspace.mjs` in `nodes/sync-odsp-web` and `scan.mjs` in `nodes/detect-killswitches`. Commit the copies that the build updates. Tests use local Git repositories and simulate Rush and Azure DevOps.
