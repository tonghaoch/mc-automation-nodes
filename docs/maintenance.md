# Maintain and release the pack

Use one release tag for the repository. Workflows can use individual nodes from the pack. You do not need a separate repository for each node.

## Get a clean development copy

```sh
git clone https://github.com/tonghaoch/mc-automation-nodes.git
cd mc-automation-nodes
git status --short --branch
git rev-parse 'v0.0.6^{commit}'
node --version
```

The default branch is `master`. Documentation on `master` can be newer than the release. Use Node 24.2 or newer, npm, Git and Python 3 for local development.

## Edit the source, not its copies

| Change | Source |
| --- | --- |
| Sync and fast-forward behavior | [Sync entry](../nodes/sync-odsp-web/main.mjs) |
| Dependency installation at the synchronized SHA | [Prepare entry](../nodes/prepare-odsp-web-dependencies/main.mjs) |
| Shared checkout, command execution, and identity checks | [Workspace helper](../nodes/sync-odsp-web/workspace.mjs) |
| Candidate rules and evidence | [Scanner](../nodes/detect-killswitches/scan.mjs) and [detector entry](../nodes/detect-killswitches/main.mjs) |
| X-Killer and workspace evidence | [Execution](../nodes/graduate-killswitches/main.mjs) and [patch checks](../nodes/graduate-killswitches/patch.mjs) |
| Validation and repair | [Check](../nodes/check-ks-graduation/main.mjs) and [edits](../nodes/check-ks-graduation/repair.mjs) |
| Test execution and counts | [Rush and console evidence](../nodes/check-ks-graduation/test-evidence.mjs) and [JUnit reader](../nodes/check-ks-graduation/read-junit.py) |
| Draft creation and readback | [Delivery](../nodes/publish-ks-graduation/main.mjs) and [publisher](../nodes/graduate-killswitches/publish.mjs) |
| Agent instructions | [Analysis](../skills/ks-analysis/SKILL.md), [cleanup](../ks-cleanup-and-repair/SKILL.md) and [review](../ks-review/SKILL.md) |
| Graph wiring | [Template](../example_workflows/killswitch-graduation.json) and [inline template](../example_workflows/killswitch-graduation-inline.json) |
| Flight input and direction | [Request](../nodes/flight-request/main.mjs) and [request binding](../nodes/flight-request/request.mjs) |
| FoR and ECS evidence | [Source checks](../nodes/graduate-flight/scan.mjs), [symbol bindings](../nodes/graduate-flight/bindings.mjs) and [wrapper references](../nodes/graduate-flight/wrappers.mjs) |
| Flight transformation and control checks | [Execution](../nodes/graduate-flight/main.mjs) and [Flight policy](../nodes/graduate-flight/policy.mjs) |
| Flight Agent instructions | [Local search and graduation](../flight-graduate/SKILL.md), [cleanup](../flight-cleanup-and-repair/SKILL.md) and [review](../flight-review/SKILL.md) |
| Flight templates | [Build script](../scripts/prepare-pack.mjs) derives both from the corresponding KillSwitch graphs with separate workflow IDs and Flight-specific wiring. |
| Bug nodes and graphs | [Definitions and graph wiring](../scripts/bug-workflows.mjs). Edit this source rather than generated Bug `node.json` files. |
| Bug intake and scope | [ADO reader](../nodes/load-ado-bug/ado.mjs), [intake](../nodes/load-ado-bug/main.mjs), [source evidence](../nodes/assess-ado-bug/main.mjs) and [routing](../nodes/route-ado-bug/main.mjs) |
| Bug test and repair rules | [BEFORE](../nodes/reproduce-ado-bug/main.mjs), [named test](../nodes/check-ado-bug/regression.mjs), [JUnit evidence](../nodes/check-ado-bug/read-regression.py) and [Bug policy](../nodes/check-ado-bug/policy.mjs) |
| Bug skills | [Investigation](../bug-investigation/SKILL.md), [regression](../bug-regression/SKILL.md), [fix](../bug-fix/SKILL.md) and [independent review](../bug-review/SKILL.md) |

Each program ships as its own folder. Keep `node.json` consistent with `main.mjs`. The [build script](../scripts/prepare-pack.mjs) copies shared modules to consuming nodes. It keeps `ks-analysis` at the root for Codespace Workers that reject encoded directory names while preserving the old skill path for saved graphs. Include the generated copies with the source change.

Flight and KillSwitch use the same check and delivery programs. Each program folder gets its own [KillSwitch](../nodes/graduate-killswitches/policy.mjs) or [Flight](../nodes/graduate-flight/policy.mjs) rules. Change the source, run `npm run build`, then use `node scripts/prepare-pack.mjs --check` to detect stale copies or graphs.

## Check a change

Run from the pack root in a clean development clone:

```sh
npm ci
npm run build
npm test
git diff --check
git status --short
node -e "for(const name of require('node:fs').readdirSync('example_workflows')) { const g=require('./example_workflows/'+name); console.log(name,g.nodes.length,g.links.length); for(const n of g.nodes) if(n.properties.aux_id || n.type.startsWith('FactoryLoadSkill')) console.log(n.type,n.properties.aux_id,n.properties.ver) }"
```

The KillSwitch templates pin `v0.0.6` with 32 nodes and 66 links. Flight targets `v0.0.11` with 29 nodes and 62 links. Both use node 7 for the Draft choice. The Bug templates target `v0.0.9` with 38 nodes and 78 links. Only Flight search and Bug investigation have a repository input. Only Bug exceptions and KillSwitch approval wait for a person. Factory resolves a new template after publication of its tag. Both Sync switches and the Draft switch default to `false`.

Keep [flight-analysis](../flight-analysis/SKILL.md) available for saved `v0.0.7` graphs. Load Skill resolves the latest pack even if a graph pins older program nodes. Neither new Flight template uses this skill.

The [graduation tests](../tests/pack.test.mjs) and [Bug tests](../tests/bug.test.mjs) use temporary Git repositories and simulate Rush and Azure DevOps. They cover stale or modified approvals, failed checks, incomplete removals, named test evidence, rollback controls and uncertain publication. They do not prove worker startup, live authentication, a real X-Killer change, real Bug reproduction or PR creation.

## Upgrade a release

1. Increment only the patch number by default (for example, `v0.0.6` to `v0.0.7`). Change the minor or major version only on explicit request. Update every program version in both variants of the workflow being released together. If the repository moves, update all `aux_id` values, skill paths, and installation instructions.
2. Review the diff and test the exact candidate. With release authorization, publish a new version tag. Never move an existing release tag to ship a fix.
3. In Factory, check the release and the resolved commit. Compare the template with the saved graph. Updating a template does not migrate a saved graph.
4. Preserve existing saved graphs. Import a new template when its ports or authorization steps change. Verify the Codespace, target and Draft choice rather than copying an older graph's version strings.
5. Reopen the graph and check the resolved nodes and skills. Only KillSwitch has a [scan-only procedure](handoff.md). Flight runs modify the checkout without waiting for approval. Record which stages ran and which remain unverified.
