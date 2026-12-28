# Troubleshoot a run

Open **Job History**. Find the first failed node, not a skipped preview. Record the exact error, node type, release, time, and last successful step privately. Check the actual report even when the run says **Done**. An explanation of a failed search is not a scan with zero matches.

## The graph does not load

- If the pack is missing, check the signed-in account's access and **Settings > Node Packs**. Repository visibility and installation in a particular account are separate checks.
- If a node shows `UNKNOWN`, refresh the page after adding the pack. Reopen the saved graph. Check the release tag and the node's `properties.aux_id` and `properties.ver` before editing any placeholder.
- If the skill is missing, check its full repository path. Changing the program references alone does not change **Load Skill**. If the Worker rejects `params.job.skills[0].name`, use the corresponding `-inline` template.

## The Codespace loads but the first job fails

Check whether the job actually started. Selecting a machine is not evidence that a command ran. If a runtime cache check fails before dispatch, record the failure for the service operator. Do not change the checkout's permissions or remove Sync. That cannot fix a check that precedes the program.

To isolate a failure, compare with a previously working read-only job on the same service and machine. Use the exact old graph, not a reconstruction. Compare the first error and the last completed step. The same pre-dispatch failure without a custom node rules out that node as a prerequisite for the error. It does not prove the pack works end to end.

## Sync, sign-in, or detection fails

| Symptom | Next check |
| --- | --- |
| Azure DevOps sign-in unavailable | Reconnect VS Code to the selected Codespace. Run **Authenticate Azure DevOps** there. Do not copy desktop credentials into the workflow. |
| Unexpected origin or Git transport overrides | Verify the checkout belongs to the intended project. Compare the configuration with the [repository checks](../nodes/sync-odsp-web/workspace.mjs). Do not rewrite a remote just to pass a check. |
| Busy lock, dirty tree, or wrong branch | Identify the active operation or prior preview. Wait for the owner or preserve the existing work. Do not delete locks or discard changes. |
| Local `main` ahead or diverged | Compare local and remote history. Resolve ownership of unpublished commits before another run. Sync never force-resets `main`. |
| `rush install` failed | Check the Codespace feed sign-in and other Rush processes. Inspect the checkout and diagnose `rush install` at the synchronized SHA before retrying. Prepare does not update the lockfile or clean up changes. |
| Missing `ts-morph` or Rush | Verify dependencies in the product checkout. Installing this pack's development dependencies elsewhere does not prepare the Codespace. |
| Empty or ambiguous scan | Check the alias and [supported patterns](workflow.md). Cancel at approval. Review unsupported forms separately. |
| Stale approval or changed SHA | Stop. Reconcile workspace changes, then start a fresh scan and review it again. |

## Restore a backup

If Sync stashed your work, the backup remains in the same Codespace even if the switch or a later step failed. Wait for the run to stop. Check `git status --short --branch` and preserve any new edits before switching branches. Find the entry marked `ODSP-Web Sync <run-id>` and its original branch:

```sh
git stash list --format='%H %s'
```

Use the exact `stash_sha` or matching full hash, not a moving `stash@{0}`. On the original branch with a clean checkout, run `git stash apply --index <sha>` to restore the staged state as well as working files. Inspect the result before doing anything else. If there are conflicts, resolve them manually. Applying does not drop the backup.

## ADO Bug pauses or fails

- **Load ADO Bug** needs an accessible Bug in the `onedrive` organization and the Codespace's ADO sign-in. Never paste a token. A 403 or 404 is a read failure, not evidence that a service owns the defect.
- **Investigate ODSP-Web ownership** needs a separate checkout of the synchronized SHA. If checkout fails, check the Codespace's repository access, disk space and job log. No other Agent needs a repository checkout.
- **Acknowledge only** displays the investigation or reproduction blocker. Approve ends the run without repair. For a browser-only defect or an unsupported local test, follow the [verification limits](workflow.md#ado-bug-investigation-and-fix) and obtain the missing evidence before another run.
- For a missing or inconclusive result, check that the package runs Heft/Jest in `lib-commonjs` and writes a fresh `jest-output/JUnit.xml`. The named case, file and original assertion mismatch matter. Do not edit the test to force a failure or pass.
- On revision drift, a failed repair or an uncertain publication, preserve the branch and inspect its exact diff and evidence before another run. Check `bug-preview/<run-id>` or `user/<alias>/fix-ado-<run-id>`. Confirm any ADO draft by source commit before retrying.

## Flight detection or execution fails

Import the `v0.0.11` template after publication instead of changing tag strings in an older graph. Select **ON** or **OFF** before Run. If a previous run left placeholder functions on a branch, preserve the changes and start from a clean synchronized `main`, not the partial patch.

**Flight cleanup pending** means a complete patch has not been applied. Check the pending helper names and caller locations in `flight-context.json`. The next repair uses the same supplied preview. A retained wrapper, re-export, mock or constant condition can block delivery even if the Agent reports no findings.

Use the FoR ExpFeature number, not a GridMgr definition ID. For ECS enter the exact key, including case and internal spaces. A missing manifest entry is a warning if the source proves the target. A registry entry, test or comment alone cannot establish a boolean gate. Do not edit the manifest. See [supported call forms](workflow.md#flight-detection-and-execution).

**Search local code and graduate Flight** needs access to a temporary checkout at the synchronized SHA. Check the Codespace's ADO Git access and free disk space if checkout fails. Never put a token in the graph or a prompt. For a blocked search read the Agent's answer. For a missing or stale edit inspect the path and line against the pinned source. A different checkout, changed direction, conflicting provider or partial proposal requires a fresh run after resolving the problem.

For either type, check `flight-preview/<run-id>` or `user/<alias>/graduate-flight-<run-id>`. If repair started, compare `flight-context.json` with the current diff. Inspect any unconfirmed push or draft in ADO before retrying.

## X-Killer, validation, or publication fails

If the staged and working-tree patches differ after X-Killer, inspect both `git diff --cached` and `git diff` before touching the index. Partial staging, including formatting applied only to the working tree, is not automatically undone. Later repair and validation steps still require an empty index. Preserve any edits from older runs before starting a fresh scan.

An initial X-Killer error stops before repair. An affected project's failing check can instead appear in `failures` inside the next `ks-context.json`. Follow the `patchHash` and round, not just the node title. A completed diagnostic node is not a passing validation.

If test evidence is missing, inspect the current Rush telemetry's exact package and `(test)` operation, then the project's `rush-logs/*._phase_test.log` and `jest-output/JUnit.xml`. Check `python3` is available. A successful Rush command alone does not prove tests ran. `SKIPPED` and `FROM CACHE` require a fresh project-local test phase. Do not reuse an earlier report or clear the repository cache.

If the context is too large, select a smaller target set in a fresh scan. On an invalid or stale Agent reply, inspect the last program context and the reply together. The repair file must contain exact, unique text replacements or scoped deletes, not commands. If three rounds leave unresolved checks or findings, inspect the last context and the retained branch. Do not rerun X-Killer on the patch or publish it as verified.

Inspect the checkout before changing anything:

```sh
cd /workspaces/odsp-web || exit 1
git status --short --branch
git rev-parse HEAD
git diff --stat
git diff --cached --stat
git branch --list 'ks-preview/*' 'user/*/graduate-ks-*'
```

1. Check which branch the run created. Preserve staged and unstaged changes. A failed run does not promise a clean checkout.
2. Compare the reported GUIDs, approved paths, and actual diff. A successful process exit alone does not prove that X-Killer saved every edit.
3. Check the first failing build, lint, or test command. A missing test phase or no passing count is not a pass. Do not rerun the transformation on top of an existing patch.
4. If a push or draft request may have reached Azure DevOps, look up the exact source branch and PR before retrying. Match the remote head with the local commit and the PR target with `main`. Check Draft and auto-complete separately.
5. If the PR exists, inspect it instead of creating another. If only the branch exists, reconcile that branch with the intended change. If the outcome is unknown, stop and ask the owner. A new run ID is not a retry of the same publication.

Keep raw logs, source evidence, and patch files in approved private storage. Share only the minimum diagnostic details with the service owner.
