import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

/**
 * `@engine/*` resolves into `client/src`, the alias the engine itself uses.
 *
 * It exists here for one reason: `GpuConstants` — the WebGPU usage flags — is
 * owned by `client/src/0-foundation`, and a bench that carries a second copy of
 * it is the "second source of truth" that AGENTS.md §2 calls a bug.
 *
 * The bench reaches the engine only through `0-foundation`, the bottom layer,
 * and never upward. If it ever needs something from a higher layer, that is the
 * signal the bench belongs inside the engine rather than beside it.
 */
const clientSrc = fileURLToPath(new URL("../../client/src", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [{ find: /^@engine\/(.*)$/, replacement: `${clientSrc}/$1` }],
  },
  server: {
    port: 5173,
    strictPort: true,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  preview: {
    port: 5173,
    strictPort: true,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
});
