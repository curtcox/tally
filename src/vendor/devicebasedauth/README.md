# Vendored `@devicebasedauth/verify`

These files are an unmodified copy of `packages/verify/src/*.js` (tests excluded) from the
devicebasedauth.org repository (`device-based-auth`), at commit `05818ee`. cronly vendors the
same package the same way.

**Do not edit these files here.** devicebasedauth.org requires a single evaluator implementation
that passes every vector in its `spec/vectors/`, and a local fix would fork it. Fix the upstream
package instead, then copy all the files again and update the commit and the hashes below in the
same commit.

tally uses three things from this package:

- `verifier.js` (`createVerifier`) and `replay-do.js` (`ReplayCacheDO`, `durableReplayCache`), from
  `src/auth/dba.js`;
- `issuer.js` and `credential.js`, only in tests, to act as a fake issuer.

The code has no dependencies. It uses only WebCrypto, `CompressionStream`/`DecompressionStream`
and `fetch`.

| File | SHA-256 |
|------|---------|
| address-lists.js | `a5fdd7b8d6bd2b5b19a9ff6bc4505370e5ce119ab91847c42c1081bce240ded6` |
| credential.js | `69c6739b1be59e8dc70056f50ad417af21a042a8f01556e247c0f7f815a6e7e5` |
| dbsc.js | `eaa8351269cd041dcd76f2fa9d3e12c01627d49aae4061cfae954151f272fd8e` |
| dns.js | `aa65f416683001401c60211b863dbe5713a61166f7f9632985f668c906be69f5` |
| events.js | `7d1026bd7495c6e0cacf96bbeb628a19403e52bfa9ecc8cfef016ddee9691002` |
| grants.js | `fc970863f17d4086eda5d84f31bd987234b4676c244c4fce168bee67096a6f3f` |
| index.js | `1d1d2f0c0406d89676328a2a5c10f18de4d25edb6f57c74a5f426fae9a69444a` |
| ip.js | `4912227a9a7768f1481407dc57c5b4f65f933aac147cc831349385c448218d03` |
| issuer.js | `7c84e019a432a3e240434a13997a2f953ab4ccc17c0a846691c34c7cc953e59d` |
| jose.js | `ea684eaca177d01e65fb2e5810cfd467025cfc65406a09dfe239102a8ca17816` |
| jwt.js | `ee3cce2967b441a4435ae828a5eb31256a7e1a0c571fda6a687c779bc5950534` |
| leaked-keys.js | `308867208c43c9490482132c9687906a019d834fe41c87051a5f0ef8092528df` |
| model-limits.js | `7f55f0725d93e7a6a9680f858022c53071377a680adf3debf71979962d41f680` |
| net.js | `81e9c6f3348a57aa173316ac85a9bc11cb3c085e0420d15e4c60bbedeb6d201b` |
| org-requirements.js | `15a85a0e9845565e96d2c2eac59113d88485c2e64c186f1c7886734fe934101c` |
| provenance.js | `9848fb8e1d7c65bc13f9a5bf5244f7ccd23bed5aea7ea6ea0fb71188bf17517e` |
| replay-do.js | `5c9d5b9ea7d467e4653bc1ca97736e682233655023e1d0c1f325e936d36ce43c` |
| rtt.js | `423915025857f5293bb9b2824d3619fe9d57ff51466e408046e4b32b698562d4` |
| site-events.js | `2480d22a3090a9ffdd53db5a3a7b1685c3378801724c2969d6fe49b17c409adb` |
| site.js | `591e5fd8b25ab0b8ba7bc51c3e4fc4c818b063e244489b702357efbdec19543c` |
| standard-webhooks.js | `2c437432d8c55771640153767ba7f2da3e08d4bef724159fd01b108e54081e61` |
| status-list.js | `85da1479c03641bd4b0159304115057da425f88ae1cac267b5b172d848da34cc` |
| subjects.js | `4853ed501741c458da428b93a6268f00af5760dda073178d5e9d9e430e06190d` |
| verifier.js | `5c6db25a31984e52ab5528a9f68672d97fc4a2952cd258bc275233c0a4f28f6b` |
| web-bot-auth.js | `8c0f8b98aca0ee19179b1d7a0912e38a228da4753d59fc6bff845a65a51eb384` |
