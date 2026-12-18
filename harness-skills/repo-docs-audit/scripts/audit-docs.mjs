#!/usr/bin/env node
// Documentation audit (mechanical pass). Run in place with --root, or copy to <repo>/scripts/docs/audit-docs.mjs.
// Usage: node scripts/docs/audit-docs.mjs [--root <repo>] [--json out.json] [--no-em-dash]
// Checks every Markdown doc for broken relative links, backticked repo paths that do not
// exist, stale terms from superseded designs, encoding damage, placeholders, possible
// secrets and, only with --no-em-dash, em dashes (a house style, not an error). Prints DOCS AUDIT PASS when nothing is found.
// Edit SKIP, HISTORICAL, STALE and PATH_RE roots for each repo. Read-only unless --json is given.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootIndex = process.argv.indexOf("--root");
if (rootIndex > -1 && !process.argv[rootIndex + 1]) { console.error("--root needs a directory"); process.exit(2); }
const ROOT = rootIndex > -1 ? resolve(process.argv[rootIndex + 1]) : fileURLToPath(new URL("../..", import.meta.url));
const SKIP = new Set(["node_modules", ".git", "dist", ".vercel", "tmp"]);
const docs = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(md|mdc)$/i.test(name)) docs.push(path);
  }
};
walk(ROOT);

// Dated records: keep history, so stale terms and removed paths are expected there.
const HISTORICAL = /CHANGELOG\.md$|(^|\/)history\/|LESSONS_LEARNED\.md$|-20\d\d-\d\d\.md$/;
// Terms that describe superseded designs or names in THIS repo. Fill per repo, for example:
//   { re: /\/v1\/admin\b/, why: "retired URL" },
//   { re: /\bformat-v1\b/i, why: "superseded format" },
const STALE = [];
// Lines that mention a stale term on purpose (redirect and Superseded notes) are not findings.
const DELIBERATE = /\b(old|redirect|legacy|formerly|superseded)\b/i;
const PLACEHOLDER = /\b(TODO|TBD|FIXME|XXX|lorem ipsum)\b|\[insert|<placeholder>/i;
const MOJIBAKE = /\u00e2\u20ac|\u00c3\u00a9|\u00c3\u00a8|\u00c2 |\u00ef\u00bb\u00bf|\uFFFD/;
const SECRET = /sk-or-v1-[a-z0-9]{20,}|sk-[A-Za-z0-9]{32,}|sbp_[a-f0-9]{30,}|eyJhbGciOi[A-Za-z0-9_-]{20,}|xox[bp]-[0-9A-Za-z-]{20,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}/;
const BAN_EM_DASH = process.argv.includes("--no-em-dash");
const PATH_RE = /`((?:src|docs|scripts|public|tests|lib|app|packages|\.github)\/[^`\s*<>{}]+?)`/g;
const LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g;

const findings = [];
const add = (file, line, kind, detail) => findings.push({ file: relative(ROOT, file).replace(/\\/g, "/"), line, kind, detail });

for (const file of docs) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  let inFence = false;
  lines.forEach((line, i) => {
    const n = i + 1;
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (MOJIBAKE.test(line)) add(file, n, "encoding", line.trim().slice(0, 120));
    if (BAN_EM_DASH && line.includes("\u2014")) add(file, n, "em-dash", line.trim().slice(0, 100));
    if (SECRET.test(line)) add(file, n, "possible-secret", "matches a credential pattern");
    if (!inFence && PLACEHOLDER.test(line) && !/TODO\.md|`TODO`|"TODO"/.test(line)) add(file, n, "placeholder", line.trim().slice(0, 120));
    if (!HISTORICAL.test(rel) && !DELIBERATE.test(line)) for (const s of STALE) if (s.re.test(line)) add(file, n, "stale-term", `${s.why}: ${line.trim().slice(0, 110)}`);
    for (const m of line.matchAll(LINK_RE)) {
      const target = m[1];
      if (/^(https?:|mailto:|#|obsidian:)/.test(target)) continue;
      const clean = decodeURIComponent(target.split("#")[0]);
      if (clean && !existsSync(resolve(dirname(file), clean))) add(file, n, "broken-link", target);
    }
    if (!inFence) {
      for (const m of line.matchAll(PATH_RE)) {
        const p = m[1].replace(/[),.:;]+$/, "").replace(/:\d+(-\d+)?$/, "");
        if (/[*?]|\.\.\.|<|\$\{/.test(p)) continue;
        if (!existsSync(join(ROOT, p)) && !HISTORICAL.test(rel)) add(file, n, "missing-path", p);
      }
    }
  });
}

const byKind = findings.reduce((acc, f) => ((acc[f.kind] = (acc[f.kind] ?? 0) + 1), acc), {});
const outIndex = process.argv.indexOf("--json");
if (outIndex > -1 && !process.argv[outIndex + 1]) { console.error("--json needs a file path"); process.exit(2); }
if (outIndex > -1) writeFileSync(process.argv[outIndex + 1], JSON.stringify(findings, null, 1));
for (const f of findings) console.log(`${f.file}:${f.line} ${f.kind} ${f.detail}`);
console.log(findings.length ? `DOCS AUDIT FAIL: ${findings.length} finding(s) ${JSON.stringify(byKind)} in ${docs.length} docs` : `DOCS AUDIT PASS (${docs.length} docs)`);
process.exit(findings.length ? 1 : 0);
