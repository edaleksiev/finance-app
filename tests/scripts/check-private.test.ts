import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { checkPrivate, checkMessageFile } from '../../scripts/check-private.mjs';

type Hit = { file: string; line: number; term: string };

let dir: string;
let termsFile: string;

function setup(files: Record<string, string>, terms: string) {
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  writeFileSync(termsFile, terms);
}
const run = (): Hit[] => checkPrivate({ repoDir: dir, termsFile });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cp-repo-'));
  termsFile = join(mkdtempSync(join(tmpdir(), 'cp-terms-')), 'terms.txt');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('checkPrivate', () => {
  it('finds a whole-word, case-insensitive hit', () => {
    setup({ 'a.ts': 'const x = "Zeynep";\n' }, 'zeynep\n1234,56\n');
    expect(run()).toEqual([{ file: 'a.ts', line: 1, term: 'zeynep' }]);
  });

  it('returns [] for a clean dir', () => {
    setup({ 'a.ts': 'const x = "User A";\n' }, 'zeynep\n1234,56\n');
    expect(run()).toEqual([]);
  });

  it('throws when the terms file is missing (fail closed)', () => {
    writeFileSync(join(dir, 'a.ts'), 'x');
    expect(() => checkPrivate({ repoDir: dir, termsFile: join(dir, 'nope.txt') })).toThrow(
      'terms file not found',
    );
  });

  it('does not hit a short term inside other words', () => {
    setup({ 'a.ts': 'const atom = custom;\n' }, 'tom\n');
    expect(run()).toEqual([]);
  });

  it('hits a term inside camelCase, snake_case, kebab-case and dotted identifiers', () => {
    setup(
      { 'a.ts': 'userTom\ntom_name\nname-tom\nobj.tom.id\n' },
      'tom\n',
    );
    expect(run().map((h) => h.line)).toEqual([1, 2, 3, 4]);
  });

  it('matches multi-word terms as phrases with normalised whitespace', () => {
    setup({ 'a.ts': 'x = "Foo   Bar";\ny = "foo baz";\n' }, 'foo bar\n');
    expect(run()).toEqual([{ file: 'a.ts', line: 1, term: 'foo bar' }]);
  });

  it('folds Turkish upper-case letters', () => {
    setup({ 'a.ts': 'A = "ZEYNEP";\nB = "MİL";\nC = "MIL";\n' }, 'zeynep\nmil\n');
    expect(run().map((h) => `${h.line}:${h.term}`)).toEqual(['1:zeynep', '2:mil', '3:mil']);
  });

  it('matches numeric terms containing a comma', () => {
    setup({ 'a.ts': 'v = "1234,56";\nw = "11234,567";\n' }, '1234,56\n');
    expect(run()).toEqual([{ file: 'a.ts', line: 1, term: '1234,56' }]);
  });

  it('skips binary files', () => {
    writeFileSync(join(dir, 'b.bin'), Buffer.from([0, 1, 2, ...Buffer.from('zeynep')]));
    writeFileSync(termsFile, 'zeynep\n');
    expect(run()).toEqual([]);
  });

  it('scans git commit messages', () => {
    setup({ 'a.ts': 'ok\n' }, 'zeynep\n');
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'note for Zeynep');
    expect(run()).toEqual([{ file: 'commit-message', line: 1, term: 'zeynep' }]);
  });

  it('scans tracked and staged files in a git repo', () => {
    setup({ 'a.ts': 'ok\n' }, 'zeynep\n');
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    git('init', '-q');
    writeFileSync(join(dir, 'c.ts'), '// Zeynep\n');
    git('add', 'c.ts');
    expect(run()).toEqual([{ file: 'c.ts', line: 1, term: 'zeynep' }]);
  });

  it('never reports a hit for the terms file itself living in the repo dir', () => {
    writeFileSync(join(dir, 'private-terms.txt'), 'zeynep\n');
    expect(checkPrivate({ repoDir: dir, termsFile: join(dir, 'private-terms.txt') })).toEqual([]);
  });

  it('scans messages on all branches, not just HEAD', () => {
    setup({ 'a.ts': 'ok\n' }, 'zeynep\n');
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    const c = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty'];
    git('init', '-q');
    git('add', '.');
    git(...c, '-m', 'base');
    git('checkout', '-q', '-b', 'other');
    git(...c, '-m', 'mentions Zeynep');
    git('checkout', '-q', '-');
    expect(run().map((h) => `${h.file}:${h.term}`)).toEqual(['commit-message:zeynep']);
  });

  it('treats an empty git repo as clean', () => {
    setup({ 'a.ts': 'ok\n' }, 'zeynep\n');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    expect(run()).toEqual([]);
  });

  it('errors (fails closed) when git itself fails', () => {
    setup({ 'a.ts': 'ok\n' }, 'zeynep\n');
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'HEAD'), 'garbage');
    expect(() => run()).toThrow();
  });
});

describe('checkMessageFile', () => {
  it('reports a hit in a message file and ignores comment lines', () => {
    const msg = join(dir, 'MSG');
    writeFileSync(termsFile, 'zeynep\n');
    writeFileSync(msg, 'chore: thing\n\nfor Zeynep\n# Zeynep in comment\n');
    expect(checkMessageFile({ messageFile: msg, termsFile })).toEqual([
      { file: 'commit-message', line: 3, term: 'zeynep' },
    ]);
  });

  it('passes a clean message and throws without terms file', () => {
    const msg = join(dir, 'MSG');
    writeFileSync(msg, 'chore: ok\n');
    writeFileSync(termsFile, 'zeynep\n');
    expect(checkMessageFile({ messageFile: msg, termsFile })).toEqual([]);
    expect(() => checkMessageFile({ messageFile: msg, termsFile: join(dir, 'x') })).toThrow(
      'terms file not found',
    );
  });

  it('CLI --message-file exits 1 with masked output on a hit', () => {
    const msg = join(dir, 'MSG');
    writeFileSync(termsFile, 'zeynep\n');
    writeFileSync(msg, 'note Zeynep\n');
    const r = spawnSync('node', [join(process.cwd(), 'scripts/check-private.mjs'), '--message-file', msg], {
      env: { ...process.env, PRIVATE_TERMS_FILE: termsFile },
      encoding: 'utf8',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('z***');
    expect(r.stderr).not.toMatch(/zeynep/i);
  });
});

describe('--ci mode', () => {
  const cli = (args: string[], terms: string) =>
    spawnSync('node', [join(process.cwd(), 'scripts/check-private.mjs'), ...args], {
      env: { ...process.env, PRIVATE_TERMS_FILE: terms },
      encoding: 'utf8',
    });
  const missing = () => join(dir, 'absent-terms.txt');
  const ci = () => checkPrivate({ repoDir: dir, termsFile: missing(), ci: true });
  // Built at run time so this file never contains a literal secret-looking string.
  const AT = '@';
  const PW = 'pass' + 'word';
  const fake = 'x'.repeat(24);

  it('missing terms file without --ci fails closed', () => {
    expect(cli([], missing()).status).toBe(1);
  });

  it('missing terms file with --ci skips the term scan (this checkout is clean)', () => {
    const r = cli(['--ci'], missing());
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('OK');
  });

  it('flags generic secret patterns in files', () => {
    writeFileSync(
      join(dir, 'a.txt'),
      `a github_pat_${fake}\nb ghp_${fake}\nc someone${AT}mail.test\nd ${PW} = "hunter2"\n`,
    );
    expect(ci().map((h) => h.term)).toEqual(['github_pat', 'ghp', 'email', 'password']);
  });

  it('flags the password literal case-insensitively', () => {
    writeFileSync(join(dir, 'a.txt'), `Pass${'Word'} = 'hunter2'\n`);
    expect(ci().map((h) => h.term)).toEqual(['password']);
  });

  it('allows noreply and reserved example addresses and clean text', () => {
    writeFileSync(
      join(dir, 'a.txt'),
      `id+x${AT}users.noreply.github.com\nnoreply${AT}anthropic.com\nt${AT}example.com\n${PW} = variable\n${PW}=\n`,
    );
    expect(ci()).toEqual([]);
  });

  it('flags secrets in commit messages', () => {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    writeFileSync(join(dir, 'a.txt'), 'ok\n');
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', `mail me a${AT}mail.test`);
    expect(ci()).toEqual([{ file: 'commit-message', line: 1, term: 'email' }]);
  });

  it('still runs the term scan in --ci when the terms file exists', () => {
    writeFileSync(join(dir, 'a.ts'), '// Zeynep\n');
    writeFileSync(termsFile, 'zeynep\n');
    expect(checkPrivate({ repoDir: dir, termsFile, ci: true })).toEqual([
      { file: 'a.ts', line: 1, term: 'zeynep' },
    ]);
  });
});
