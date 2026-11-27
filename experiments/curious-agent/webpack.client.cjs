/**
 * Builds the REAL client into the sandbox, with ts-loader in transpileOnly mode.
 *
 * Why: the shared working tree is dirty with other sessions' in-flight edits that
 * fail a full type-check (e.g. an unused local in shared-contracts). A production
 * build would block on those; the dev server's HMR reloads wipe an injected agent
 * mid-run. This builds the same client the engine ships, but (a) ignores type
 * errors from files this harness does not own, and (b) emits stable, hashed-free
 * chunk names to a sandbox dir that a plain static server can serve with no HMR.
 */
const path = require('path');

const clientConfigFactory = require('../../client/webpack.config.js');

module.exports = (_env, argv) => {
  const base = clientConfigFactory(_env, { ...(argv ?? {}), mode: 'development' });

  // The client config's entry/template paths are relative to the client dir;
  // running from the repo root would resolve them against the wrong context.
  base.context = path.resolve(__dirname, '..', '..', 'client');
  base.output = { ...base.output, path: path.resolve(__dirname, 'dist-client') };
  base.devtool = false;

  const forceTranspileOnly = (use) => {
    const list = Array.isArray(use) ? use : [use];
    for (const entry of list) {
      if (entry && entry.loader && String(entry.loader).includes('ts-loader')) {
        entry.options = { ...(entry.options ?? {}), transpileOnly: true };
      }
    }
  };
  for (const rule of base.module?.rules ?? []) {
    if (rule.use) forceTranspileOnly(rule.use);
    if (rule.loader && String(rule.loader).includes('ts-loader')) {
      rule.options = { ...(rule.options ?? {}), transpileOnly: true };
    }
    if (rule.oneOf) for (const r of rule.oneOf) if (r.use) forceTranspileOnly(r.use);
  }

  return base;
};