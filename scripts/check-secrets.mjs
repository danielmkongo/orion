// Refuses secrets in files that git publishes. Runs before every commit and on GitHub.
// Use `--staged` to read what is about to be committed instead of the working files.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
const staged = process.argv.includes('--staged');
const files = git(...(staged ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'] : ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);

const PLACEHOLDER = /\$\{|\$\(|<[^>]*>|your[-_ ]|example|change|placeholder|USER:|:PASS|user:pass|\.\.\.|xxxx/i;
const RULES = [
  ['database address with a password', /\b(?:mongodb(?:\+srv)?|redis|mqtts?|amqps?|postgres(?:ql)?):\/\/[^\s:@/'"`]+:[^\s@/'"`]+@[^\s'"`]+/g],
  ['private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g],
  ['Google key', /\bAIza[\w-]{35}/g],
  ['device key', /\bdev_[A-Za-z0-9_-]{32}\b/g],
  ['cloud or Git token', /\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{60,}|xox[abpr]-[\w-]{20,}|sk-[\w-]{24,})/g],
  ['signed token', /\beyJ[\w-]{15,}\.eyJ[\w-]{15,}\.[\w-]{20,}/g],
  ['password or secret in code', /\b\w*(?:password|passwd|secret|api_?key|auth_?token)\w*['"]?\s*[:=]\s*(['"`])(?=[^'"`\s]*\d)[^'"`\s]{10,}\1/gi],
  ['value in an environment file', /^[ \t]*[A-Z_]*(?:PASSWORD|SECRET|API_KEY|TOKEN)[A-Z_]*=[^\s#]{8,}/gm, /(^|\/)\.env/],
  ['public server address', /(?<![\d.])(?!(?:0|10|127|169\.254|192\.168|192\.0\.2|198\.51\.100|203\.0\.113|255|172\.(?:1[6-9]|2\d|3[01])|1\.1\.1\.1|8\.8\.\d\.\d)\b)(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\d.])/g, /\.(ts|tsx|js|mjs|json|ya?ml|conf|md|html|sh)$|\.env/],
];
/** Generated files, and tests that need made-up values. */
const SKIP = /^pnpm-lock\.yaml$|^scripts\/check-secrets\.mjs$|(^|\/)test\/|\.(png|jpe?g|ico|woff2?|gif|pdf)$/i;

let found = 0;
for (const file of files) {
  if (/(^|\/)\.env(\.|$)/.test(file) && !file.endsWith('.env.example')) { console.error(`${file}: environment files must stay out of git`); found++; continue; }
  if (SKIP.test(file)) continue;
  let text;
  try { text = staged ? git('show', `:${file}`) : readFileSync(file, 'utf8'); } catch { continue; }
  for (const [name, pattern, only] of RULES) {
    if (only && !only.test(file)) continue;
    for (const m of text.matchAll(pattern)) {
      if (PLACEHOLDER.test(m[0]) || /secret-check: allow/.test(text.slice(m.index, text.indexOf('\n', m.index) + 1 || undefined))) continue;
      // Never print the value: this output is public on GitHub.
      console.error(`${file}:${text.slice(0, m.index).split('\n').length}: ${name}`);
      found++;
    }
  }
}
if (found) {
  console.error(`\n${found} possible secret(s). Move them to apps/api/.env. If one is harmless, end its line with "secret-check: allow".`);
  process.exit(1);
}
console.log(`No secrets in ${files.length} files.`);
