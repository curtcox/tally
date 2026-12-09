/**
 * The vendored @devicebasedauth/verify must stay byte-for-byte what its README lists (see that
 * README for why). Re-copying it means updating the table in the same commit.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = new URL('./devicebasedauth/', import.meta.url).pathname;
const listed = Object.fromEntries([...readFileSync(`${DIR}README.md`, 'utf8').matchAll(/^\| ([\w.-]+\.js) \| `([0-9a-f]{64})` \|$/gm)].map(m => [m[1], m[2]]));

describe('vendored devicebasedauth verifier', () => {
  it('lists every file, and only those files', () => {
    expect(Object.keys(listed).sort()).toEqual(readdirSync(DIR).filter(f => f.endsWith('.js')).sort());
  });
  for (const [file, hash] of Object.entries(listed)) {
    it(`${file} is unmodified`, () => expect(createHash('sha256').update(readFileSync(DIR + file)).digest('hex')).toBe(hash));
  }
});
