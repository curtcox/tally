import js from '@eslint/js';
import globals from 'globals';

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
  { files: ['src/vendor/devicebasedauth/**'], rules: { 'no-useless-assignment': 'off' } }
];
