# client-v0.1.1 service rollout

The owner approved updating and deploying DBA, hashbin, cronly and subetha on 2026-12-13,
with tally's production top-ups kept open. Work is tracked by `^client-0-1-1-rollout` in
[`TASKS.md`](../TASKS.md), and `^tally-client-0-1-1` in each service's own list.

Each service received the exact five files in the published
[`client-v0.1.1`](https://github.com/curtcox/tally/tree/client-v0.1.1) release,
using `npm run client:sync`. No vendored source was edited after copying. The release's
[`manifest`](../packages/client/release.json) records their SHA-256 hashes. A test pins them in
each JavaScript service; subetha's normal workspace test command runs a Node integrity check
before its Worker tests. Each copied client also passed all 24 portable conformance vectors.

The release fixes reservation replay without renewal, stable settlement-renewal bodies across
restart/retry, and zero-charge settlement deadlines. Older pending records still load using
their original flush default; they cannot reconstruct historical renewal intent they never
stored. See the [release notes](../packages/client/README.md).

## Service checks

| Service | Local checks | Review |
|---|---|---|
| DBA | 2,083 unit tests passed, 5 optional skips; 83 browser checks after integrating newer main; lint, size and strict Tasklines checks | [PR 6](https://github.com/curtcox/device-based-auth/pull/6) |
| hashbin | 1,321 unit tests; 16 hosted and 20 DOM browser checks; 2,500-request funded local acceptance; lint with zero errors, size and strict Tasklines checks | [PR 260](https://github.com/curtcox/hashbin.org/pull/260) |
| cronly | 1,297 unit tests; 41 browser checks; lint, size and strict Tasklines checks | [PR 2](https://github.com/curtcox/cronly/pull/2) |
| subetha | Workspace build and type checks; 1,345 workspace tests; strict Tasklines check | [PR 4](https://github.com/curtcox/subetha/pull/4) |

DBA's baseline had one stale generated docs example from its existing `login_timed` pricing
change. Regenerating `frontend/docs/examples/site-config.json` cleared that failure. There was
no API or pricing implementation change. Upstream regenerated the same artifact while this PR
was open; the final rollout diff has no docs artifact change. The newer main's work and completed
task records were preserved when resolving a work-list conflict. Hashbin's DOM checks were rerun after a shared local
port conflict, with loopback excluded from proxying; all 20 passed.

The checkouts were isolated from each repository's current remote `main`, preserving existing
unpublished local branches. Required remote checks must pass before each PR is merged.

## Production verification

| Service | Production commit | Deployment and verification |
|---|---|---|
| DBA | `5b7e22a23a22893f27062f8da3b2465f37ae4dde` | All PR checks passed, including joined services, language ports, samples, docs examples, plugin hosts and browser acceptance. [Deploy 505](https://github.com/curtcox/device-based-auth/actions/runs/49212948768) passed; independent public checks confirmed this live commit. |
| hashbin | `1fc8a2f48610839c4e524f497b90aa8d0ce7b682` | [Deploy 848](https://github.com/curtcox/hashbin.org/actions/runs/49211261803) passed, including main/content and hosted-run origins. An independent `verify:production` run passed for this commit. |
| cronly | `51e2c718b895d2158ead84e9c55f47c62ffd19a4` | [Deploy 210](https://github.com/curtcox/cronly/actions/runs/49210904870) and main CI passed. An independent `verify:production` run confirmed this commit and the public checks. |
| subetha | `83253c57c4a50a7d8ba6774c0a02c74fcadd4879` | [Deploy 269](https://github.com/curtcox/subetha/actions/runs/49211702411), main CI and Pages passed. Both staging and production deployment smoke checks passed; independent public health checks confirmed the two environments. |

Subetha's public health route does not expose a commit id. Its deployment source is established
by the successful workflow's commit and checkout; public health is checked separately.

All four deployments passed. Tally's production config was verified with `topups_open: true`
during the rollout; no launch-control setting was changed. Verification was read-only against
production; acceptance spending in this rollout used isolated local test systems.
