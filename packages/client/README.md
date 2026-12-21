# @tally/client

The service-side meter for tally's prepaid leases. It is distributed by vendoring rather than
through npm. The package remains private; no npm publication is needed. See the
[meter specification](../../spec/client-meter.md) and [service integration guide](../../docs/ADDING_A_SERVICE.md).

## Releases and integrity

Each release has an immutable annotated Git tag, `client-v<version>`, and a checked-in
[`release.json`](release.json) manifest. The manifest records the package version, tag and each
vendored file's SHA-256. `npm run client:release` verifies the manifest, tagged bytes when the tag
is available locally, and the architecture checks (ESLint boundaries/syntax/nesting, import cycles
and complexity ratchet) for `packages/client/src`. CI and deploy workflows run that check. Released
tags are never moved.

`npm run client:sync -- <target>` verifies the manifest before replacing the target, then copies
exact bytes and writes a README with the release tag and file hashes. Its output depends only
on the release, so unrelated tally commits do not change it. Services should pin those hashes
in their own tests and update deliberately. Syncing does not deploy a service.

To change anything copied by sync (including declarations):

1. Bump `packages/client/package.json` to a new version. Keep the old tag and its bytes available;
   no old release is deprecated by this update.
2. Run `npm run client:release -- --prepare` to write the new manifest. It refuses to redefine a
   locally available release tag. Review the hashes and document behavior changes here.
3. Run `npm test`, `npm run client:conformance`, `npm run lint`, `npm run check:file-sizes`,
   `npm run check:arch` and `npm run test:e2e`. Commit the version, source, manifest and release
   notes together.
4. In a clean checkout, run `npm run client:release -- --tag`. The command creates an annotated
   tag or verifies that the existing one is unchanged. It never moves a tag.
5. Publish the commit and tag together: `git push --atomic origin main client-v<version>`.
   For a branch/PR workflow, merge the validated release first, tag the merged commit and push
   the tag. Verify the remote tag before calling the release published.
6. Sync the release into services in separate reviewed changes and run each service's tests.

`--prepare` and a local tag are preparation steps. A release is published only when the remote
contains its tag. If an old checkout has no manifest, its original commit and recorded hashes
remain the reference for that copy; do not rewrite it as a newer release.

## 0.1.2

- A flush holds each account's lock from sending its settlement until the result is applied.
  Before, a `refresh` or lease renewal that landed in between took tally's hold, which already
  counted the settlement, and still subtracted it as in flight: `state().allowance_microdollars`
  and the available lease read that amount low until the answer arrived. Nothing was charged
  twice. Found by subetha (its funded-invite test saw a doubled hold).
- Settlements that another call finished while a flush waited for a lock are not sent again.

A settlement whose answer was lost is still in flight until its retry succeeds; a view taken
between the attempts can count it twice in the same way, since the meter cannot tell whether
tally applied it.

## 0.1.1

- Reservation retries return the existing hold without a renewal, including offline and after
  lease expiry.
- Settlement retries preserve their original lease-renewal amount across restart, avoiding an
  idempotency conflict after a lost renewal response.
- Zero-price actions no longer schedule empty settlements.
- A portable specification and 24 public-API vectors cover the meter's behavior and recovery.

New pending settlements preserve renewal intent. Older pending records still load; they did not
retain that field, so the client cannot reconstruct a lost historical renewal request and uses
the original flush default of zero. Existing 0.1.0 vendor copies are not changed automatically.
