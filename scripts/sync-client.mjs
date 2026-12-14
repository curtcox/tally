#!/usr/bin/env node
/**
 * Copies @tally/client into a service, unmodified, with a README listing each file's SHA-256 so
 * the service's own test can pin it (as the siblings pin @devicebasedauth/verify).
 *
 *   npm run client:sync -- ../cronly/src/vendor/tally
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { verifyClientRelease } from './client-release.mjs';

const target = process.argv[2];
if (!target) {
  console.error('usage: npm run client:sync -- <path to the service\'s src/vendor/tally>');
  process.exit(2);
}
const source = new URL('../packages/client/src/', import.meta.url).pathname;
// Verify before touching the target. An unrelated tally commit must not change sync output.
const release = verifyClientRelease();
const files = Object.keys(release.files);

const out = resolve(target);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const rows = files.map(f => {
  const bytes = readFileSync(join(source, f));
  writeFileSync(join(out, f), bytes);
  return `| ${f} | \`${createHash('sha256').update(bytes).digest('hex')}\` |`;
});
writeFileSync(join(out, 'README.md'), `# Vendored \`@tally/client\`

These files are an unmodified copy of \`packages/client/src\` (tests excluded) from the tally
repository at release [\`${release.tag}\`](https://github.com/curtcox/tally/tree/${release.tag}),
version \`${release.version}\`, made with \`npm run client:sync\`.

**Do not edit these files here.** Fix tally's client instead, then sync it again, so every
service meters the same way.

| File | SHA-256 |
|------|---------|
${rows.join('\n')}
`);
console.log(`Copied ${files.length} files from tally ${release.tag} to ${out}`);
