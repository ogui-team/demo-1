/**
 * @deprecated DEPRECATED SINCE PHASE C4 (corridor rewrite, final housekeeping).
 *
 * The canonical implementation moved to ./SystemContract.ts. This module is
 * a transitional re-export shim so existing staged files and import paths
 * keep compiling. Migrate imports:
 *
 *   from './SystemHealthCorridor'  ->  from './SystemContract'
 *
 * The shim will be removed once all consumers (including staged work) are
 * repointed; do not add new exports here.
 */

export * from './SystemContract';