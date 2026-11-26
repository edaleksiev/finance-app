// Personal-information guard. Scans repo files (and commit messages) for terms
// listed in a private terms file that lives OUTSIDE the repo.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORD = '[\\p{L}\\p{N}]';
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.superpowers']);

/** Lower-case a string in two locales (en, tr); strip the combining dot of folded "İ". */
function variants(s) {
  const strip = (x) => x.replace(/̇/g, '');
  return [strip(s.toLocaleLowerCase('en')).replace(/ı/g, 'i'), strip(s.toLocaleLowerCase('tr'))];
}

/** Text variants of a line: raw and identifier-split (camelCase, snake_case, kebab-case, dots). */
function lineForms(line) {
  const split = line
    .replace(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})/gu, ' ')
    .replace(/[_.\-/\\]+/g, ' ');
  const out = [];
  for (const f of [line, split]) for (const v of variants(f)) out.push(v.replace(/\s+/g, ' '));
  return out;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileTerms(terms) {
  return terms.map((term) => {
    const patterns = new Set();
    for (const v of variants(term)) {
      const body = escapeRe(v.trim().replace(/\s+/g, ' ')).replace(/ /g, '\\s+');
      patterns.add(`(?<!${WORD})${body}(?!${WORD})`);
    }
    return { term, res: [...patterns].map((p) => new RegExp(p, 'u')) };
  });
}

function loadTerms(termsFile) {
  if (!termsFile || !existsSync(termsFile)) throw new Error('terms file not found');
  const terms = readFileSync(termsFile, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (terms.length === 0) throw new Error('terms file is empty');
  return terms;
}

// Generic secret patterns used in --ci mode (no personal terms available there).
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const EMAIL_ALLOWED = /(?:@users\.noreply\.github\.com|^noreply@anthropic\.com|@example\.(?:com|org|net))$/i;
const GENERIC = [
  ['github_pat', /github_pat_[A-Za-z0-9_]{20,}/],
  ['ghp', /ghp_[A-Za-z0-9]{20,}/],
  ['password', /password\s*=\s*['"][^'"]+['"]/i],
];

function genericLine(raw) {
  const found = [];
  for (const [name, re] of GENERIC) if (re.test(raw)) found.push(name);
  if ((raw.match(EMAIL_RE) || []).some((m) => !EMAIL_ALLOWED.test(m))) found.push('email');
  return found;
}

function scanText(text, file, compiled, hits, generic = false) {
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    if (generic) for (const term of genericLine(raw)) hits.push({ file, line: i + 1, term });
    const forms = lineForms(raw);
    for (const { term, res } of compiled) {
      if (forms.some((f) => res.some((re) => re.test(f)))) {
        hits.push({ file, line: i + 1, term });
      }
    }
  });
}

function isBinary(buf) {
  return buf.subarray(0, 8000).includes(0);
}

function git(repoDir, args) {
  return execFileSync('git', args, {
    cwd: repoDir,
    encoding: 'buffer',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 256 * 1024 * 1024,
  });
}

// A directory with a .git entry is a repo; git errors there must propagate (fail closed).
function isGitRepo(repoDir) {
  return existsSync(join(repoDir, '.git'));
}

function walk(dir, root, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, root, out);
    else if (st.isFile()) out.push(relative(root, full).split(sep).join('/'));
  }
}

/**
 * @param {{ repoDir: string, termsFile: string, ci?: boolean }} opts
 *   ci: when the terms file is missing, skip the term scan but still apply the generic
 *   secret patterns (tokens, e-mail addresses, password literals) to files and commit messages.
 * @returns {{ file: string, line: number, term: string }[]}
 */
export function checkPrivate(opts) {
  const repoDir = resolve(opts.repoDir);
  const ci = !!opts.ci;
  const generic = ci;
  const compiled = ci && !(opts.termsFile && existsSync(opts.termsFile))
    ? []
    : compileTerms(loadTerms(opts.termsFile));
  const termsAbs = opts.termsFile ? resolve(opts.termsFile) : '';
  const hits = [];
  const repo = isGitRepo(repoDir);

  let files = [];
  const staged = new Set();
  if (repo) {
    const list = (args) =>
      git(repoDir, args).toString('utf8').split('\0').filter(Boolean);
    files = [...new Set([
      ...list(['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
      ...list(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']),
    ])];
    for (const f of list(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])) staged.add(f);
  } else {
    walk(repoDir, repoDir, files);
  }

  for (const file of files.sort()) {
    const abs = join(repoDir, file);
    if (abs === termsAbs) continue;
    // File names are scanned too (reported as line 0).
    const nameHits = [];
    scanText(file, file, compiled, nameHits);
    for (const h of nameHits) hits.push({ ...h, line: 0 });

    const contents = [];
    if (existsSync(abs) && statSync(abs).isFile()) contents.push(readFileSync(abs));
    if (staged.has(file)) {
      try {
        const idx = git(repoDir, ['show', `:${file}`]);
        if (!contents.length || !idx.equals(contents[0])) contents.push(idx);
      } catch {
        /* not in index */
      }
    }
    const seen = new Set();
    for (const buf of contents) {
      if (isBinary(buf)) continue;
      const local = [];
      scanText(buf.toString('utf8'), file, compiled, local, generic);
      for (const h of local) {
        const key = `${h.line}:${h.term}`;
        if (!seen.has(key)) {
          seen.add(key);
          hits.push(h);
        }
      }
    }
  }

  if (repo) {
    // Empty repo (no refs yet) has no messages; any other git error propagates.
    const refs = git(repoDir, ['for-each-ref', '--count=1']).toString('utf8').trim();
    if (refs) {
      const log = git(repoDir, ['log', '--all', '--format=%B']).toString('utf8');
      scanText(log, 'commit-message', compiled, hits, generic);
    }
  }
  return hits;
}

/**
 * Scan a commit message file (commit-msg hook). Comment lines are ignored like git does.
 * @param {{ messageFile: string, termsFile: string }} opts
 */
export function checkMessageFile(opts) {
  const compiled = compileTerms(loadTerms(opts.termsFile));
  const text = readFileSync(opts.messageFile, 'utf8')
    .split(/\r?\n/)
    .filter((l) => !l.startsWith('#'))
    .join('\n');
  const hits = [];
  scanText(text, 'commit-message', compiled, hits);
  return hits;
}

const mask = (t) => `${[...t][0]}***`;

function main() {
  const repoDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const termsFile = process.env.PRIVATE_TERMS_FILE || resolve(repoDir, '..', 'private-terms.txt');
  const ci = process.argv.includes('--ci');
  let hits;
  try {
    const i = process.argv.indexOf('--message-file');
    if (i !== -1) {
      const messageFile = process.argv[i + 1];
      if (!messageFile) throw new Error('--message-file needs a path');
      hits = checkMessageFile({ messageFile, termsFile });
    } else {
      hits = checkPrivate({ repoDir, termsFile, ci });
    }
  } catch (e) {
    console.error(`check-private: ${e.message}`);
    process.exit(1);
  }
  if (hits.length) {
    for (const h of hits) console.error(`check-private: ${h.file}:${h.line} matches term "${mask(h.term)}"`);
    console.error(`check-private: ${hits.length} hit(s). Remove personal information and retry.`);
    process.exit(1);
  }
  console.log('check-private: OK');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
