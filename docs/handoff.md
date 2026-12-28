# Resume an existing workflow on another computer

Start with the saved workflow in Factory. A clone gives you the pack source and the example graph, not your saved edits, sign-ins, or run history. You do not need to clone this repository to use the workflow.

For [Flight graduation](../README.md#graduate-one-flight), import the `v0.0.11` template after publication. Check the Flight, explicit ON/OFF direction and Draft switch before selecting **Run**. There is no scan-only step. The alias and approval instructions below apply only to KillSwitch graduation.

## Reconnect to the same workspace

1. Sign in to the same Factory instance with the account that owns the workflow. Open **Workflows** and find the saved graph. Check **Job History** for an active run or a pending approval before starting another.
2. In **Settings > Node Packs**, check for `tonghaoch/mc-automation-nodes`. Add it only if missing. Look for `killswitch-graduation` in **Templates** and `tonghaoch/mc-automation-nodes/ks-analysis` in **Load Skill**.
3. Inspect the six custom node types. Both [the reference graph](../example_workflows/killswitch-graduation.json) and [the inline variant](../example_workflows/killswitch-graduation-inline.json) use `v0.0.6`. Import the new graph instead of changing version strings on the older single-step graduation node. Review any unexpected change before granting workspace access.
4. In **Settings > Codespaces**, confirm the intended `odsp-microsoft/odsp-web-codespaces` instance is allowed. Check its actual name, especially if you have more than one. The template does not create a Codespace or select one by display name.
5. Reconnect VS Code to that Codespace. Run **Authenticate Azure DevOps** and keep the session connected. A desktop Azure CLI login does not sign the pack in. Never put a token in a widget, prompt, graph, or Git remote.

If the saved graph is missing, check the account and instance first. If you are setting up a new workflow, open the template, set **Detect by alias** to the intended alias, and save under a new name. Do not overwrite a saved graph with an older template.

If a saved workflow references a retired tag, import the new template and copy your settings. A saved version pin does not follow a replacement tag.

## Check the existing checkout

Run these read-only commands in the Codespace terminal, not in the pack clone:

```sh
cd /workspaces/odsp-web || exit 1
git rev-parse --show-toplevel
git status --short --branch
git rev-parse HEAD
git rev-parse refs/remotes/origin/main
node --version
command -v flock git node rush rushx python3
```

Confirm the root is `/workspaces/odsp-web` and there are no unfinished Git operations. Use Linux with Node 24.2 or newer. Prepare runs `rush install` after Sync. Start on clean `main` or review the [Sync options](../README.md#sync-options) before running. Backups stay in the original Codespace. Do not reset the checkout.

The local tracking ref can be stale. **Sync existing main** contacts the remote and only fast-forwards. Leave the checkout free of other writers throughout the run, including the approval wait.

## Choose the outcome before starting

| Goal | **Publish ADO draft after approval** | At **Approve the exact scan** |
| --- | --- | --- |
| Inspect candidates only | Off | Read the report, then cancel. Sync may already have advanced `main`. |
| Review an uncommitted patch | Off | Approve only the exact list. Expect local edits on `ks-preview/<run-id>`. |
| Create an Azure DevOps draft | On | Approve only if you intend to commit, push a new branch, and create a draft targeting `main`. |

For the first run on a new machine, use the first row. Check the **Detect by alias** value before clicking **Run**. A successful scan reaches the approval question with a full SHA, the intended alias, and a candidate list. Cancellation at that point is intentional.

Compare the attached scan with the report. Review every GUID, wrapper, source location, and attribution. Check rollout readiness separately. Cancel if the list is empty, incomplete, ambiguous, or includes a switch you want to keep. Notes cannot approve a subset.

For a later draft, start a fresh run with the switch on and review the new scan. Do not reuse a previous approval. If the change is for one run only, keep the saved default off and use a separate run input.

## Verify the result

For a patch, compare **Validation results** with **Review patch** and **Verification and cleanup evidence**. Inspect each repair and the independent review, particularly removed tests and shared resources. Preserve the uncommitted edits before reusing the checkout. For a draft, open the URL in **Draft URL or local branch**. Verify the source branch, exact commit, target `main`, Draft state, and disabled auto-complete. Review the actual diff. Do not mark it ready or merge as part of this workflow.

If any outcome is unclear, [inspect the failed stage](troubleshooting.md) before retrying. Record the run ID, release, Codespace, base SHA, and branch in a private handoff. Keep evidence, patches, and account details out of this public repository.
