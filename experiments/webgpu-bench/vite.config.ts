import { defineConfig } from "vite";

/**
 * COOP/COEP are what make `SharedArrayBuffer` exist at all.
 *
 * A plain `ArrayBuffer` would have "worked" for the sole reason that the code
 * never needed the sharing, so the headers are declared here as the requirement
 * they are rather than discovered later as a runtime ReferenceError.
 *
 * `require-corp` also means every subresource must opt in; the canvas and the
 * two .wgsl files are same-origin, so the default credentials policy covers
 * them. If a cross-origin shader or texture is ever added it will have to send
 * `Cross-Origin-Resource-Policy: cross-origin` rather than have the policy
 * quietly loosened here.
 */
export default defineConfig({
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
