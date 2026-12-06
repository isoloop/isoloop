// Serves the built hidden-tab page over HTTPS on every network interface, for
// a browser on another machine (bench/hidden-tab/README.md). It makes a
// short-lived self-signed certificate with openssl in a gitignored folder.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('./.tls/', import.meta.url));
const config = fileURLToPath(new URL('./vite.config.ts', import.meta.url));
const port = '4813';

const lan = Object.values(networkInterfaces())
  .flat()
  .flatMap((n) => (n !== undefined && n.family === 'IPv4' && !n.internal ? [n.address] : []));

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const san = ['DNS:localhost', 'IP:127.0.0.1', ...lan.map((a) => `IP:${a}`)].join(',');
writeFileSync(
  `${dir}openssl.cnf`,
  `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=isoloop hidden-tab\n[ext]\nsubjectAltName=${san}\nbasicConstraints=CA:FALSE\n`,
);
try {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-keyout',
      `${dir}key.pem`,
      '-out',
      `${dir}cert.pem`,
      '-config',
      `${dir}openssl.cnf`,
    ],
    { stdio: 'ignore' },
  );
} catch {
  console.error('openssl is needed to make the certificate, and it was not found or failed.');
  process.exit(1);
}

const run = (args: string[]): Promise<number | null> =>
  new Promise<number | null>((resolve) =>
    spawn('pnpm', ['exec', 'vite', ...args], { stdio: 'inherit' }).on('exit', resolve),
  );

if ((await run(['build', '--config', config])) !== 0) process.exit(1);

console.log(`Certificate for ${san} (valid 2 days, self-signed).`);
for (const a of ['localhost', ...lan]) console.log(`Open https://${a}:${port}/`);
console.log(
  'Plain http:// on a LAN address is not a secure context: the page would show only dots.',
);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  });
}

process.env.HIDDEN_TAB_TLS = dir;
process.exitCode = await run([
  'preview',
  '--config',
  config,
  '--port',
  port,
  '--strictPort',
  '--host',
  '0.0.0.0',
]);
rmSync(dir, { recursive: true, force: true });
