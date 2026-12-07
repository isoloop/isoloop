import { defaultClientConditions, defineConfig } from 'vite';
import { devCsp } from '../../packages/vite/src/plugins/dev';

// A strict style policy, sent as a header on `?csp=strict` (e2e/csp.spec.ts).
const STRICT = "style-src 'self'";
// The policy `isolateOrigins` generates, with the E2E isolate origin
// (`?csp=isolate-origins`), and the same with the old `worker-src 'self'`
// (`?csp=isolate-origins-old`), for e2e/csp.spec.ts. A worker follows the
// policy of its own response, so these modes send the header on every
// response: the page's query sets a cookie, and the requests that follow
// (the worker scripts) carry it.
const ISOLATE_ORIGINS = devCsp(['http://localhost:4795']);
const POLICIES: Record<string, string> = {
  'isolate-origins': ISOLATE_ORIGINS,
  'isolate-origins-old': ISOLATE_ORIGINS.replace(/worker-src [^;]*/, "worker-src 'self'"),
};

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
          if (csp !== null && csp in POLICIES) {
            res.setHeader('set-cookie', `e2e-csp=${csp}; Path=/`);
          }
          const mode = csp ?? /(?:^|; )e2e-csp=([^;]*)/.exec(req.headers.cookie ?? '')?.[1];
          const policy = mode === undefined ? undefined : POLICIES[mode];
          if (policy !== undefined) res.setHeader('content-security-policy', policy);
          next();
        });
      },
    },
  ],
});
