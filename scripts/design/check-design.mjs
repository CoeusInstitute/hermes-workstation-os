#!/usr/bin/env node
// Design lint for the Workstation graphite + brass design tokens (docs/areas/design-system.md).
// Fails on: old brand fonts, the retired gold literal, colour literals in app CSS outside
// tokens.css, font-bold, text below 12px, wide uppercase tracking, gradient text.
// Usage: node scripts/design/check-design.mjs   (prints DESIGN CHECK PASS on success)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SRC = join(ROOT, "src");

// Files that legitimately hold literal colours: token definitions, previews of external
// artefacts (emails and social posts keep their own branding), and island fallbacks.
const COLOUR_ALLOW = ["src/renderer/styles/tokens.css", "src/renderer/styles/shell-tokens.css", "src/renderer/vendor/ThinkingOrbsPill.tsx", "src/renderer/viewport/picker.ts"];

// Mock-ups of external artefacts (email, LinkedIn, X posts) copy those platforms' own type
// and colours, so no house rule applies inside them.
const ARTEFACT_MOCKS = [];

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path);
  }
};
walk(SRC);

const rules = [
  { id: "old-font", re: /\b(Montserrat|JetBrains Mono|"Inter"|'Inter')\b/, why: "old brand font" },
  { id: "retired-gold", re: /#D4AF37|212,\s*175,\s*55/i, why: "retired gold literal" },
  { id: "font-bold", re: /\bfont-(bold|extrabold|black)\b/, why: "weights are 400/500/600" },
  { id: "tiny-text", re: /text-\[(?:[0-9]|1[01])(?:\.\d+)?px\]/, why: "text below the 12px floor" },
  { id: "tiny-css-text", css: true, skip: /\.(?:tool-line|sb-label|sb-meta)/, re: /font-size:\s*(?:[0-9]|1[01])(?:\.\d+)?px/, why: "CSS text below the 12px floor (only .tool-line, .sb-label and .sb-meta may be 11px)" },
  { id: "wide-tracking", re: /tracking-\[0\.(1[0-9]|[2-9]\d)em\]|tracking-widest/, why: "uppercase tracking above 0.08em" },
  { id: "gradient-text", re: /bg-clip-text|gold-gradient/, why: "no gradient text" }
];
const colourRe = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![0-9a-fA-F-])|rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+|\b(?:oklch|hsla?)\(\s*[\d.]/; // a literal has numbers; prose such as "oklch() or color-mix()" does not

const problems = [];
for (const file of files) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  if (ARTEFACT_MOCKS.includes(rel)) continue;
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    if (/design-check-ignore/.test(line)) return;
    for (const rule of rules) if ((!rule.css || file.endsWith(".css")) && !rule.skip?.test(line) && rule.re.test(line)) problems.push(`${rel}:${index + 1} ${rule.id} (${rule.why})`);
    if (!COLOUR_ALLOW.includes(rel) && colourRe.test(line) && !/rgba?\(\s*0\s*,\s*0\s*,\s*0/.test(line) && !/#000\b/.test(line)) {
      problems.push(`${rel}:${index + 1} colour-literal`);
    }
  });
}

if (problems.length) {
  console.log(problems.join("\n"));
  console.log(`DESIGN CHECK FAIL: ${problems.length} problem(s)`);
  process.exit(1);
}
console.log(`DESIGN CHECK PASS (${files.length} files)`);
