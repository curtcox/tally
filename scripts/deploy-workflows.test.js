import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

it('names no domain, so the deploy token needs no right to the zone', () => {
  expect(read('wrangler.toml')).not.toMatch(/^\s*(routes?\s*=|\[\[.*routes\]\]|.*custom_domain)/m);
});

it.each(['deploy.yml', 'deploy-preview.yml'])('gives secrets only to the steps that use them (%s)', file => {
  const [, ...steps] = read(`.github/workflows/${file}`).split(/^ {6}- /m);
  const [job] = read(`.github/workflows/${file}`).split(/^ {4}steps:/m);
  expect(job).not.toContain('secrets.');
  const holders = steps.filter(step => step.includes('secrets.')).map(step => /^name: (.*)$/m.exec(step)?.[1]);
  expect(holders).toEqual(['Check the settings', expect.stringMatching(/^Deploy /)]);
});
