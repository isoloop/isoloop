// The hidden-tab check page (bench/hidden-tab/README.md): one publisher and one
// subscriber isolate on a bus kernel, built from this checkout's sources.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultClientConditions, defineConfig } from 'vite';

const git = (args: string): string => {
  try {
    return execSync(`git ${args}`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
};

const sha = git('rev-parse --short HEAD');
const commit =
  sha === ''
    ? 'unknown (no git)'
    : git('status --porcelain') === ''
      ? sha
      : `${sha} + local changes`;

// Workspace packages resolve to their src (ADR 0009, rule 3), as in the e2e harness.
export default defineConfig({
  root: fileURLToPath(new URL('./app', import.meta.url)),
  resolve: { conditions: ['@isoloop/source', ...defaultClientConditions] },
  worker: { format: 'es' },
  define: { ISOLOOP_COMMIT: JSON.stringify(commit) },
  build: { target: 'es2022' },
  // `pnpm hidden-tab:https` sets this to the folder holding its certificate.
  preview:
    process.env.HIDDEN_TAB_TLS === undefined
      ? {}
      : {
          https: {
            key: readFileSync(`${process.env.HIDDEN_TAB_TLS}key.pem`),
            cert: readFileSync(`${process.env.HIDDEN_TAB_TLS}cert.pem`),
          },
        },
  base: './',
});
