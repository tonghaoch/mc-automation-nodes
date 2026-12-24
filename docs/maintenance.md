# Maintain and release the pack

Use one release tag for the repository. Workflows can use individual nodes from the pack. You do not need a separate repository for each node.

## Get a clean development copy

```sh
git clone https://github.com/tonghaoch/mc-automation-nodes.git
cd mc-automation-nodes
git status --short --branch
git rev-parse 'v0.0.3^{commit}'
node --version
```

The default branch is `master`. Documentation on `master` can be newer than the release. Use Node 24.2 or newer, npm, and Git for local development.

## Edit the source, not its copies

| Change | Source |
| --- | --- |
| Sync and fast-forward behavior | [Sync entry](../nodes/sync-odsp-web/main.mjs) |
| Dependency installation at the synchronized SHA | [Prepare entry](../nodes/prepare-odsp-web-dependencies/main.mjs) |
| Shared checkout, command execution, and identity checks | [Workspace helper](../nodes/sync-odsp-web/workspace.mjs) |
| Candidate rules and evidence | [Scanner](../nodes/detect-killswitches/scan.mjs) and [detector entry](../nodes/detect-killswitches/main.mjs) |
| Graduation and validation | [Graduate entry](../nodes/graduate-killswitches/main.mjs) |
| Draft creation and readback | [Publisher](../nodes/graduate-killswitches/publish.mjs) |
| Agent instructions and graph wiring | [Skill](../skills/ks-analysis/SKILL.md), [template](../example_workflows/killswitch-graduation.json) and [inline template](../example_workflows/killswitch-graduation-inline.json) |

Each program ships as its own folder. Keep the command and inputs in its `node.json` consistent with `main.mjs`. The [build script](../scripts/prepare-pack.mjs) copies `workspace.mjs` into Prepare, Detect and Graduate. It also copies `scan.mjs` into Graduate. Include the updated copies with the source change.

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

For `v0.0.3`, expect 14 nodes, 20 links and four program references per template. Keep the inline skill text in sync with `SKILL.md`. Both Sync switches must default to `false`. Check that node 7 defaults to `false` and feeds both the question and `create_pr`. Keep the Agent's repository input disconnected.

The [tests](../tests/pack.test.mjs) use temporary Git repositories and simulate Rush and Azure DevOps. They cover stale or modified approvals, failed checks, incomplete removals, and uncertain publication. They do not prove worker startup, live authentication, a real X-Killer change, or PR creation.

## Upgrade a release

1. Increment only the patch number by default (for example, `v0.0.3` to `v0.0.4`). Change the minor or major version only on explicit request. Update all four program versions in both templates together. If the repository moves, update all `aux_id` values, the skill path, and the installation instructions.
2. Review the diff and test the exact candidate. With release authorization, publish a new version tag. Never move an existing release tag to ship a fix.
3. In Factory, check the release and the resolved commit. Compare the template with the saved graph. Updating a template does not migrate a saved graph.
4. Preserve the saved graph's identity, alias, Codespace settings, and approval wiring. Back up its current text privately. Check the candidate before saving. If the saved revision changed, compare edits before replacing it.
5. Reopen the graph and check the resolved nodes and skill. Follow the [scan-only procedure](handoff.md) before any authorized write test. Record which stages ran and which remain unverified.
