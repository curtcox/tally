import { expect, it, vi } from 'vitest';
import { checkLiveDeployment } from './check-live-deployment.mjs';

const SHA = 'expected-commit';
const CONFIG = { local: false, audience: 'tally.devicebasedauth.org', dba_issuer: 'https://devicebasedauth.org', topups_open: false };
const response = body => new Response(JSON.stringify(body));
const serving = (health = { ok: true, sha: SHA }, config = CONFIG) => vi.fn(async url => response(url.endsWith('/health') ? health : config));

it('accepts the expected production build with top-ups closed or explicitly open', async () => {
  for (const topupsOpen of [false, true]) {
    const fetcher = serving(undefined, { ...CONFIG, topups_open: topupsOpen });
    await checkLiveDeployment({ sha: SHA, topupsOpen, fetcher });
    expect(fetcher).toHaveBeenCalledWith('https://tally.devicebasedauth.org/health', expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }));
  }
});

it.each([
  [{ ok: true, sha: 'old-commit' }, CONFIG],
  [{ ok: false, sha: SHA }, CONFIG],
  [null, CONFIG],
  [undefined, { ...CONFIG, local: true }],
  [undefined, { ...CONFIG, audience: 'other.example' }],
  [undefined, { ...CONFIG, dba_issuer: 'https://other.example' }],
  [undefined, { ...CONFIG, topups_open: true }],
  [undefined, {}],
  [undefined, null]
])('rejects an unexpected build or production setting (%j, %j)', async (health, config) => {
  await expect(checkLiveDeployment({ sha: SHA, attempts: 1, fetcher: serving(health, config) })).rejects.toThrow('expected commit and launch settings');
});

it.each(['old build', 'network error', 'HTTP error', 'invalid JSON'])('waits for propagation after an %s', async failure => {
  let calls = 0;
  const current = serving();
  const fetcher = vi.fn(async (url, options) => {
    if (++calls > 2) return current(url, options);
    if (failure === 'network error') throw new Error('offline');
    if (failure === 'HTTP error') return new Response('not ready', { status: 503 });
    if (failure === 'invalid JSON') return new Response('<html>not ready</html>');
    return response(url.endsWith('/health') ? { ok: true, sha: 'old' } : CONFIG);
  });
  const pause = vi.fn();
  await checkLiveDeployment({ sha: SHA, attempts: 2, fetcher, pause });
  expect(pause).toHaveBeenCalledExactlyOnceWith(15_000);
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it('fails after the bounded retries without printing endpoint responses', async () => {
  const fetcher = vi.fn(async () => new Response('private upstream error', { status: 500 }));
  const pause = vi.fn();
  await expect(checkLiveDeployment({ sha: SHA, attempts: 3, fetcher, pause })).rejects.toThrow('Deployment did not serve');
  expect(fetcher).toHaveBeenCalledTimes(6);
  expect(pause).toHaveBeenCalledTimes(2);
});

it('refuses to verify an unspecified build before contacting production', async () => {
  const fetcher = vi.fn();
  await expect(checkLiveDeployment({ fetcher })).rejects.toThrow('GITHUB_SHA is required');
  expect(fetcher).not.toHaveBeenCalled();
});

it('checks the isolated preview while still requiring production authentication', async () => {
  const fetcher = serving(undefined, { ...CONFIG, topups_open: true });
  await checkLiveDeployment({ sha: SHA, target: 'preview', topupsOpen: true, fetcher });
  expect(fetcher).toHaveBeenCalledWith('https://tally-preview.devicebasedauth.org/health', expect.any(Object));
  expect(fetcher).not.toHaveBeenCalledWith('https://tally.devicebasedauth.org/health', expect.any(Object));
  await expect(checkLiveDeployment({ sha: SHA, target: 'preview', attempts: 1, topupsOpen: true,
    fetcher: serving(undefined, { ...CONFIG, local: true, topups_open: true }) })).rejects.toThrow('expected commit');
});

it('refuses an unknown deployment target before contacting any site', async () => {
  const fetcher = vi.fn();
  await expect(checkLiveDeployment({ sha: SHA, target: 'other', fetcher })).rejects.toThrow('Unknown DEPLOY_TARGET');
  expect(fetcher).not.toHaveBeenCalled();
});
