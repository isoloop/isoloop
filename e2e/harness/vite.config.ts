import { defaultClientConditions, defineConfig } from 'vite';
import { devCsp } from '../../packages/vite/src/plugins/dev';

// A strict style policy, sent as a header on `?csp=strict` (e2e/csp.spec.ts).
const STRICT = "style-src 'self'";
// The policy `isolateOrigins` generates, with the E2E isolate origin (`?csp=isolate-origins`, e2e/csp.spec.ts).
const ISOLATE_ORIGINS = devCsp(['http://localhost:4795']);

// Workspace packages resolve to their src (ADR 0009, rule 3), as in the demo.
export default defineConfig({
  resolve: { conditions: ['@isoloop/source', ...defaultClientConditions] },
  worker: { format: 'es' },
  base: './',
  plugins: [
    {
      // Zod as one standalone ES file at ./zod.js, for the throughput bench's Zod case:
      // its contracts come from a blob, which can't resolve a bare `zod`.
      name: 'zod-standalone',
      buildStart() {
        this.emitFile({
          type: 'chunk',
          id: 'zod',
          fileName: 'zod.js',
          preserveSignature: 'strict',
        });
      },
    },
    {
      name: 'strict-csp',
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          const csp = new URL(req.url ?? '/', 'http://x').searchParams.get('csp');
          if (csp === 'strict') res.setHeader('content-security-policy', STRICT);
          if (csp === 'isolate-origins') res.setHeader('content-security-policy', ISOLATE_ORIGINS);
          next();
        });
      },
    },
  ],
});
