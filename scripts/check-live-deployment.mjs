#!/usr/bin/env node
/** Checks the public deployment without a credential; the operator checks the books separately. */
import { pathToFileURL } from 'node:url';

/** Waits for the expected build and launch setting, rather than accepting an older healthy build. */
export async function checkLiveDeployment({ sha, target = 'production', topupsOpen = false, attempts = 21, retryMs = 15_000,
  fetcher = globalThis.fetch, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  if (!sha) throw new Error('GITHUB_SHA is required to verify the deployment');
  const origins = { production: 'https://tally.devicebasedauth.org', preview: 'https://tally-preview.devicebasedauth.org' };
  if (!Object.hasOwn(origins, target)) throw new Error('Unknown DEPLOY_TARGET');
  const origin = origins[target];
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const [health, config] = await Promise.all(['/health', '/v1/config'].map(async path => {
        const response = await fetcher(`${origin}${path}`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
        if (!response.ok) throw new Error('Deployment endpoint unavailable');
        return response.json();
      }));
      if (health?.ok === true && health.sha === sha && config?.local === false &&
        config.audience === 'tally.devicebasedauth.org' && config.dba_issuer === 'https://devicebasedauth.org' &&
        config.topups_open === topupsOpen) return;
    } catch { /* The domain or the new build may still be propagating. Never print response bodies. */ }
    if (attempt + 1 < attempts) await pause(retryMs);
  }
  throw new Error('Deployment did not serve the expected commit and launch settings');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await checkLiveDeployment({ sha: process.env.GITHUB_SHA, target: process.env.DEPLOY_TARGET || 'production', topupsOpen: process.env.LAUNCH_APPROVED === 'true' });
    console.log('Expected build and launch settings verified.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
