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

Each program ships as its own folder. Keep `node.json` consistent with `main.mjs`. The [build script](../scripts/prepare-pack.mjs) copies shared modules to consuming nodes. It keeps `ks-analysis` at the root for Codespace Workers that reject encoded directory names while preserving the old skill path for saved graphs. Include the generated copies with the source change.

## Check a change

Run from the pack root in a clean development clone:

```sh
npm ci
npm run build
npm test
git diff --check
git status --short
node -e "for(const name of ['killswitch-graduation','killswitch-graduation-inline']) { const g=require('./example_workflows/'+name+'.json'); console.log(name,g.nodes.length,g.links.length); for(const n of g.nodes) if(n.properties.aux_id || n.type.startsWith('FactoryLoadSkill')) console.log(n.type,n.properties.aux_id,n.properties.ver) }"
```

For `v0.0.6`, expect 32 nodes and 66 links per template. Keep all inline skills in sync with `SKILL.md`. Both Sync switches must default to `false`. Node 7 defaults to `false` and feeds the question, execution and delivery. Keep each Agent's repository input disconnected.

The [tests](../tests/pack.test.mjs) use temporary Git repositories and simulate Rush and Azure DevOps. They cover stale or modified approvals, failed checks, incomplete removals, and uncertain publication. They do not prove worker startup, live authentication, a real X-Killer change, or PR creation.

## Upgrade a release

1. Increment only the patch number by default (for example, `v0.0.6` to `v0.0.7`). Change the minor or major version only on explicit request. Update every program version in both templates together. If the repository moves, update all `aux_id` values, skill paths, and installation instructions.
2. Review the diff and test the exact candidate. With release authorization, publish a new version tag. Never move an existing release tag to ship a fix.
3. In Factory, check the release and the resolved commit. Compare the template with the saved graph. Updating a template does not migrate a saved graph.
4. Preserve the saved graph's identity, alias, Codespace settings, and approval wiring. Back up its current text privately. Check the candidate before saving. If the saved revision changed, compare edits before replacing it.
5. Reopen the graph and check the resolved nodes and skill. Follow the [scan-only procedure](handoff.md) before any authorized write test. Record which stages ran and which remain unverified.
