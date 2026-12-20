import js from '@eslint/js';
import globals from 'globals';

const NON_TEST_PROD = ['**/*.test.js', 'src/vendor/**'];

const SYNTAX = {
  bookSql: { selector: 'MemberExpression[object.name="book"][property.name="sql"]', message: 'Use Book methods instead of book.sql.' },
  sqlExec: { selector: 'MemberExpression[object.property.name="sql"][property.name="exec"]', message: 'Only src/ledger/book.js and src/ledger/schema.js may call .sql.exec.' },
  launchApproved: { selector: 'MemberExpression[property.name="LAUNCH_APPROVED"]', message: 'Use topupsOpen(env) from src/config.js instead of reading LAUNCH_APPROVED directly.' },
  dayMs: { selector: 'Literal[value=86400000]', message: 'Import DAY_MS from src/config.js instead of repeating 86_400_000.' }
};

const IMPORTS = {
  paymentCompat: { group: ['*payment-compat*'], message: 'Only src/ledger/book.js may import payment-compat.js.' },
  ledgerLayer: { group: ['../api/*', '../auth/*', '../payments/*', '../archive/*', '../durable-objects/*'], message: 'src/ledger/ is pure ledger code and may not import Worker layers.' },
  apiStorage: {
    group: [
      '../ledger/book.js', '../ledger/schema.js', '../ledger/allowances.js', '../ledger/payments.js',
      '../ledger/recharge.js', '../ledger/transfers.js', '../ledger/services.js', '../ledger/spend-only.js',
      '../ledger/queries.js', '../ledger/export.js', '../ledger/user-export.js', '../ledger/archive.js',
      '../ledger/agent-topups.js', '../ledger/checkouts.js', '../ledger/payment-provider.js',
      '../ledger/payment-compat.js'
    ],
    message: 'API routes call LedgerDO via ledger(), never ledger storage modules directly.'
  },
  doMoney: { group: ['../ledger/money.js'], message: 'Keep LedgerDO OPS thin: put domain validation and logic in src/ledger/.' },
  clientIsolation: { group: ['**/src/*', '../../*'], message: '@tally/client must stay self-contained without importing from src/.' }
};

export default [
  { ignores: ['frontend/vendor/**', '.wrangler/**'] },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 'latest', sourceType: 'module',
      globals: { ...globals.browser, ...globals.node }
    },
    rules: {
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-unused-vars': ['error', { varsIgnorePattern: '^_', argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }]
    }
  },
  // Keep the verifier byte-for-byte upstream; ESLint 10 added this rule after it was pinned.
  { files: ['src/vendor/devicebasedauth/**'], rules: { 'no-useless-assignment': 'off' } },

  // Nesting and syntax boundaries for production code (docs/ARCH_TOOLING_SURVEY.md).
  // Non-overlapping sets so flat-config rule replacement never shadows another syntax rule.
  {
    files: ['src/**/*.js', 'packages/client/src/**/*.js'],
    ignores: [...NON_TEST_PROD, 'src/config.js', 'src/ledger/book.js', 'src/ledger/schema.js'],
    rules: {
      'max-depth': ['error', 3],
      'no-restricted-syntax': ['error', SYNTAX.bookSql, SYNTAX.sqlExec, SYNTAX.launchApproved, SYNTAX.dayMs]
    }
  },
  {
    files: ['src/config.js'],
    rules: {
      'max-depth': ['error', 3],
      'no-restricted-syntax': ['error', SYNTAX.bookSql, SYNTAX.sqlExec]
    }
  },
  {
    files: ['src/ledger/book.js', 'src/ledger/schema.js'],
    rules: {
      'max-depth': ['error', 3],
      'no-restricted-syntax': ['error', SYNTAX.bookSql, SYNTAX.launchApproved, SYNTAX.dayMs]
    }
  },

  // Import-layer boundaries (non-overlapping per directory so patterns never shadow each other).
  {
    files: ['src/ledger/book.js', 'src/ledger/payment-compat.js'],
    rules: { 'no-restricted-imports': ['error', { patterns: [IMPORTS.ledgerLayer] }] }
  },
  {
    files: ['src/ledger/**/*.js'],
    ignores: ['**/*.test.js', 'src/ledger/book.js', 'src/ledger/payment-compat.js'],
    rules: { 'no-restricted-imports': ['error', { patterns: [IMPORTS.ledgerLayer, IMPORTS.paymentCompat] }] }
  },
  {
    files: ['src/api/**/*.js'],
    ignores: ['**/*.test.js'],
    rules: { 'no-restricted-imports': ['error', { patterns: [IMPORTS.apiStorage, IMPORTS.paymentCompat] }] }
  },
  {
    files: ['src/durable-objects/ledger-do.js'],
    rules: { 'no-restricted-imports': ['error', { patterns: [IMPORTS.doMoney, IMPORTS.paymentCompat] }] }
  },
  {
    files: ['src/*.js', 'src/auth/**/*.js', 'src/payments/**/*.js', 'src/archive/**/*.js'],
    ignores: ['**/*.test.js'],
    rules: { 'no-restricted-imports': ['error', { patterns: [IMPORTS.paymentCompat] }] }
  },
  {
    files: ['packages/client/src/**/*.js'],
    ignores: ['**/*.test.js'],
    rules: { 'no-restricted-imports': ['error', { patterns: [IMPORTS.clientIsolation] }] }
  }
];
