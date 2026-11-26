// Installs git hooks that run the personal-information guard.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const hooksDir = join(repoDir, '.git', 'hooks');
if (!existsSync(join(repoDir, '.git'))) {
  console.error('install-hooks: not a git repository');
  process.exit(1);
}
mkdirSync(hooksDir, { recursive: true });

const hooks = {
  'pre-commit': 'exec node scripts/check-private.mjs',
  'pre-push': 'exec node scripts/check-private.mjs',
  'commit-msg': 'exec node scripts/check-private.mjs --message-file "$1"',
};
for (const [name, cmd] of Object.entries(hooks)) {
  const body = `#!/bin/sh\n${cmd}\n`;
  const file = join(hooksDir, name);
  writeFileSync(file, body);
  chmodSync(file, 0o755);
  console.log(`install-hooks: wrote .git/hooks/${name}`);
}
