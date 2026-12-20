# Architecture Tooling Survey (`^arch-tooling-survey`)

Evaluated on 2026-12-20 against this repository both before (`969cb3a`) and after (`dd5b72d`) the
architecture cleanup tasks (`^shared-constants`, `^account-types-table`, `^payment-compat-boundary`,
`^ops-access-table`, `^ops-logic-to-ledger`, `^book-sql-boundary`, `^agents-map-check`).

tally ships zero production dependencies, and `npm audit` runs on the full tree in CI, so fewer dev
dependencies matter.

## 1. What catches each class of issue from the 2026-12-20 review

| Review issue | What catches it reliably | What missed it or was noisy |
|---|---|---|
| `^ops-access-table` (missing/inconsistent principal checks in `OPS`) | Repo fitness test (`src/durable-objects/ledger-do.test.js`) | Generic linters cannot know which ops need which principals |
| `^ops-logic-to-ledger` (inline domain logic in `OPS`) | Built-in ESLint (`no-restricted-imports` + `max-lines-per-function` on `ledger-do.js`) | — |
| `^book-sql-boundary` (`book.sql.exec` & cross-table SQL) | Built-in ESLint (`no-restricted-syntax` for `book.sql` / `.sql.exec`) + repo fitness test (`src/ledger/sql-boundary.test.js` for `TABLE_OWNERS`) | Import tools cannot inspect SQL table names inside strings |
| `^account-types-table` (repeated account-type strings) | Single-table design + repo fitness test (`src/ledger/accounts.test.js`) | `sonarjs/no-duplicate-string` ignored short literals (`'user'`, `'hold'`, `'revenue'`) |
| `^payment-compat-boundary` (`payment-compat.js` imported in 9 files) | Built-in ESLint `no-restricted-imports`, `dependency-cruiser` (caught all 9 on `969cb3a`), or fitness test (`src/ledger/payment-compat.test.js`) | — |
| `^shared-constants` (`86_400_000` in 6 files, `LAUNCH_APPROVED` in 5, duplicate `int()`) | Built-in ESLint `no-restricted-syntax` for specific shared constants/env keys | `no-magic-numbers` produced ~40 mostly false-positive warnings; `jscpd` missed the 4-line `int()` helper |
| `^agents-map-check` (stale `AGENTS.md` repo map) | Repo fitness test (`test/agents-map.test.js`) | No generic tool verifies prose repo maps |

## 2. Empirical tool results

### Built-in ESLint 10 rules (0 new packages)

Already installed (`eslint@10.17.0`). Tested against `src/` and `packages/client/src/` (excluding
vendored code and tests):

- **`no-restricted-imports` & `no-restricted-syntax`**: Zero noise when targeted to concrete
  invariants:
  - Layer rules: `src/ledger/` may not import `api/`, `auth/`, `payments/`, `archive/`, or
    `durable-objects/`; `packages/client/` may not import `src/`; `src/api/` may not import
    storage/table modules; only `src/ledger/book.js` may import `payment-compat.js`.
  - Syntax rules: forbid `book.sql`, `.sql.exec` outside `book.js`/`schema.js`,
    `env.LAUNCH_APPROVED` outside `src/config.js`, and `86_400_000` outside `src/config.js`.
- **`complexity` and `max-depth`**:
  - At `complexity: 10`: 19 warnings across `src/` and `packages/client/src/`.
  - At `complexity: 15`: 6 hotspots — `src/payments/stripe-provider.js:readWebhook` (44),
    `src/payments/events.js:bookPaymentEvent` (21), `src/auth/dba.js:authenticateDba` (19),
    `src/payments/stripe.js:stripeRequest` (18), `src/index.js:handleApi` (17),
    `src/ledger/services.js:registerService` (17), `src/ledger/rules.js:checkPosting` (16).
  - `max-depth: 3`: 1 warning (`src/index.js:147`, depth 4).
  - `max-lines-per-function: 40`: 4 warnings (`packages/client/src/meter.js:createMeter` 170,
    `src/payments/stripe-provider.js:stripeProvider` 67, `packages/client/src/local.js:localMeter`
    59, `src/ledger/book.js:post` 52).
  - Works well with a ratcheting baseline (like `scripts/check-file-sizes.mjs`) so existing
    hotspots can only shrink and new functions stay simple.
- **`no-magic-numbers`**: ~40 warnings on current `src/` and `packages/client/src/`, mostly
  legitimate constants (`fixed-costs.js` bills, `16` hex radix, `1000` per-mille, `255` key max,
  `365` days, `1n` BigInt math). Too noisy as a global rule.

### Repo-specific Vitest fitness tests (0 new packages)

Run inside `npm test` (~50 ms total). Already in place:

- `src/index.test.js`: every `API_ROUTES` entry declares access; every `src/api/` handler is routed.
- `src/durable-objects/ledger-do.test.js`: every `OPS` entry declares `OP_ACCESS`, boolean
  `idempotent` and `handler`, and rejects unauthorized principals.
- `src/ledger/sql-boundary.test.js`: every `SCHEMA` table has one `TABLE_OWNERS` module; zero
  `book.sql` usage; writes and operational state reads stay inside each table's owning module.
- `src/ledger/payment-compat.test.js`: only `src/ledger/book.js` imports `payment-compat.js`.
- `src/ledger/accounts.test.js`: `ACCOUNT_TYPES` covers every account type used in `RULES`.
- `src/ledger/no-floats.test.js`: no floats or raw division in `src/ledger/`.
- `src/ledger/user-export.test.js`: every schema table is exported or explicitly excused.
- `test/agents-map.test.js`: `AGENTS.md` repository map covers every `src/` directory and
  non-vendor module with no stale entries.

A ~30-line static import graph test in Vitest can also detect circular imports across `src/` and
`packages/client/src/` with zero new dependencies.

### `jscpd` v5.4.4 (9 transitive packages)

- Runtime: ~20 ms across 52 files (4,609 lines).
- Found **3 small clones** (20 duplicated lines, 0.43%):
  1. `packages/client/src/local.js` (lines 85–94 vs 113–119, 10 lines / 41 tokens)
  2. `src/api/service.js` vs `src/api/user.js` (Checkout preparation, 5 lines / 39 tokens)
  3. `src/ledger/export.js` vs `src/ledger/user-export.js` (history query, 5 lines / 61 tokens)
- Very small footprint (9 packages) and fast enough for pre-push and CI with a ratcheting ceiling.

### `dependency-cruiser` v18.9.1 (43 transitive packages)

- Runtime: <1 s across 53 modules / 194 dependencies.
- On `969cb3a` (pre-cleanup): caught all 9 `payment-compat.js` boundary violations.
- On `dd5b72d` (current): 0 boundary violations, 0 circular dependencies, 0 orphans.
- Adds genuine graph checks (`no-circular`, `no-orphans`, cross-layer rules), at the cost of 43
  transitive dev packages.

### `knip` v6.57.0 (65 transitive packages)

- Found 2 unused-file false positives (`frontend/js/app.js` loaded from HTML,
  `packages/client/src/index.d.ts` type declarations), 1 unused-devDependency false positive
  (`todo`, invoked via `npx tasklines`), and **40 unused exports** (mostly constants/helpers
  exported for unit tests or documentation, e.g. `VERSION`, `CHARGEBACK_FLOOR`, `DEFAULT_POLICY`,
  `KINDS`, `beforeReversal`, `archiveHead`).
- Useful ad hoc (`npx knip`) during periodic cleanup, but noisy as a strict CI gate without
  maintaining ignore rules for HTML entries, CLI-only packages and test-only exports.

### `eslint-plugin-sonarjs` v4.2.3 (93 transitive packages, pulls in `typescript`)

- On `969cb3a`: `sonarjs/no-duplicate-string` found **0** issues (missed the short account-type
  strings completely). On `dd5b72d`, it flagged 1 string (`'src/ledger/book.js'` repeated 4 times in
  `TABLE_OWNERS`).
- `sonarjs/cognitive-complexity` (threshold 15) flagged 4 functions (`allowances.js:runWithdrawals`
  19, `rules.js:checkPosting` 25, `events.js:bookPaymentEvent` 24,
  `stripe-provider.js:readWebhook` 18) — overlapping with built-in ESLint `complexity`.
- **Not recommended**: pulls 93 packages (including the full TypeScript compiler) into a plain-JS
  repo for marginal gain over built-in ESLint.

### `eslint-plugin-boundaries` v7.4.5 (105 transitive packages)

- Overlaps with built-in ESLint `no-restricted-imports` and `dependency-cruiser` while adding the
  largest dependency tree (105 packages).
- **Not recommended.**

## 3. Recommendation for `^arch-tooling-ci`

1. **Core (recommended, 0 new devDependencies):**
   - Add layer `no-restricted-imports`, boundary `no-restricted-syntax` (`book.sql`, `.sql.exec`,
     `LAUNCH_APPROVED`, `86_400_000`), and `max-depth` to `eslint.config.js`.
   - Add a ratcheting complexity baseline check (using ESLint's built-in `complexity` rule, like
     `scripts/check-file-sizes.mjs`, so existing hotspots like `readWebhook` can only shrink).
   - Add a zero-dependency circular-import fitness test in Vitest alongside the existing fitness
     tests.
   - Wire all of the above into `npm run check:arch`, `.githooks/pre-push`, CI, `deploy.yml` and
     `npm run client:release`.
2. **Optional light add-on (+9 dev packages): `jscpd`**
   - Worth adding if automated copy-paste detection is desired; enforce a ratcheting ceiling
     starting at the current 3 clones (0.43%).
3. **Optional alternative (+43 dev packages): `dependency-cruiser`**
   - Choose this instead of the custom Vitest import-cycle test only if you want off-the-shelf
     orphan detection and dependency graph tooling.
4. **Skip:** `eslint-plugin-sonarjs`, `eslint-plugin-boundaries`, global `no-magic-numbers`, and
   `knip` as a CI blocker (run `npx knip` ad hoc instead).
