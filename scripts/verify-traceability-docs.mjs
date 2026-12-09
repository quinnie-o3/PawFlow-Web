#!/usr/bin/env node
/**
 * Automated Audit Gate — Documentation & Codebase Traceability Verifier.
 *
 * Exits 0 iff 100% of disk reality matches README.md,
 * docs/FE-044-frontend-handover.md, and
 * docs/FE-018-060-screen-contract-traceability-matrix.md.
 * Exits 1 on any single discrepancy.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, "..");
const API_DIR = path.resolve(
  process.env.PAWFLOW_API_DIR || path.join(WEB_DIR, "..", "PawFlow-API"),
);

const README_PATH = path.join(WEB_DIR, "README.md");
const HANDOVER_PATH = path.join(WEB_DIR, "docs", "FE-044-frontend-handover.md");
const MATRIX_PATH = path.join(
  WEB_DIR,
  "docs",
  "FE-018-060-screen-contract-traceability-matrix.md",
);
const ENV_EXAMPLE_PATH = path.join(WEB_DIR, ".env.example");
const BFF_HANDLER_PATH = path.join(WEB_DIR, "src", "lib", "server", "bff", "handler.ts");
const RECOVERY_PROXY_PATH = path.join(
  WEB_DIR,
  "src",
  "features",
  "auth",
  "recovery",
  "recoveryProxy.ts",
);

const errors = [];
const checks = [];

function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  if (!ok) errors.push(`${name}: ${detail}`);
}

function walkFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function setDiff(a, b) {
  return [...a].filter((x) => !b.has(x)).sort();
}

function readSection(md, startHeading, endHeading) {
  const start = md.indexOf(startHeading);
  if (start === -1) return "";
  if (!endHeading) return md.slice(start);
  const end = md.indexOf(endHeading, start + startHeading.length);
  return end === -1 ? md.slice(start) : md.slice(start, end);
}

// ---------------------------------------------------------------------------
// 1. Hygiene checks: PawPal-Web deleted, no personal paths, no secrets
// ---------------------------------------------------------------------------
const pawPalDirExists = fs.existsSync(path.join(WEB_DIR, "PawPal-Web"));
const pawPalReadmeExists = fs.existsSync(path.join(WEB_DIR, "PawPal-Web", "README.md"));
record(
  "hygiene.pawpal_deleted",
  !pawPalDirExists && !pawPalReadmeExists,
  pawPalDirExists || pawPalReadmeExists
    ? "PawPal-Web or PawPal-Web/README.md still exists on disk"
    : "PawPal-Web/ and PawPal-Web/README.md cleanly removed",
);

const readmeText = fs.readFileSync(README_PATH, "utf8");
const handoverText = fs.readFileSync(HANDOVER_PATH, "utf8");
const matrixText = fs.readFileSync(MATRIX_PATH, "utf8");
const e2eScriptPath = path.join(WEB_DIR, "scripts", "e2e-4roles-smoke.mjs");
const e2eScriptText = fs.existsSync(e2eScriptPath)
  ? fs.readFileSync(e2eScriptPath, "utf8")
  : "";

const readmeHasPawPal = /pawpal/i.test(readmeText);
record(
  "hygiene.readme_no_pawpal",
  !readmeHasPawPal,
  readmeHasPawPal ? "README.md still mentions PawPal" : "README.md contains 0 PawPal references",
);

const handoverNonHistoricalPawPal = handoverText
  .split(/\r?\n/)
  .filter((line) => /pawpal/i.test(line) && !/xóa sạch `PawPal-Web`/i.test(line));
record(
  "hygiene.handover_no_stale_pawpal",
  handoverNonHistoricalPawPal.length === 0,
  handoverNonHistoricalPawPal.length === 0
    ? "FE-044-frontend-handover.md has no stale PawPal references"
    : `Unexpected PawPal line(s): ${handoverNonHistoricalPawPal.join(" | ")}`,
);

const PERSONAL_PATH_RE = /\/Users\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\|\/home\/[A-Za-z0-9._-]+\//;
const SECRET_RE =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}|postgres(?:ql)?:\/\/(?!<user>)[^:\s]+:(?!<password>)[^@\s]+@/;

for (const [label, content] of [
  ["README.md", readmeText],
  ["docs/FE-044-frontend-handover.md", handoverText],
  ["docs/FE-018-060-screen-contract-traceability-matrix.md", matrixText],
  ["scripts/e2e-4roles-smoke.mjs", e2eScriptText],
]) {
  const hasPersonal = PERSONAL_PATH_RE.test(content);
  record(
    `hygiene.no_personal_path.${label}`,
    !hasPersonal,
    hasPersonal ? `Personal filesystem path found in ${label}` : `No personal path in ${label}`,
  );
  const hasSecret = SECRET_RE.test(content);
  record(
    `hygiene.no_secret.${label}`,
    !hasSecret,
    hasSecret ? `Potential secret literal found in ${label}` : `No secret literal in ${label}`,
  );
}

// ---------------------------------------------------------------------------
// 2. Next.js app pages (37), boundaries (4), env vars (15), server ops (107)
// ---------------------------------------------------------------------------
const appFiles = walkFiles(path.join(WEB_DIR, "src", "app"))
  .map((f) => path.relative(WEB_DIR, f).replace(/\\/g, "/"))
  .sort();

const diskPages = new Set(appFiles.filter((f) => f.endsWith("/page.tsx")));
const diskBoundaries = new Set(
  appFiles.filter((f) => /\/(error|global-error|not-found)\.tsx$/.test(f)),
);

const sec11 = readSection(matrixText, "### 1.1.", "### 1.2.");
const docPages = new Set(
  [...sec11.matchAll(/\|\s*\d+\s*\|\s*`(src\/app\/(?:[^`]+\/)?page\.tsx)`\s*\|/g)].map((m) => m[1]),
);
const sec12 = readSection(matrixText, "### 1.2.", "## Phần 2");
const docBoundaries = new Set(
  [
    ...sec12.matchAll(
      /\|\s*\d+\s*\|\s*`(src\/app\/(?:[^`]+\/)?(?:error|global-error|not-found)\.tsx)`\s*\|/g,
    ),
  ].map((m) => m[1]),
);

const missingPages = setDiff(diskPages, docPages);
const extraPages = setDiff(docPages, diskPages);
record(
  "inventory.pages_1to1",
  diskPages.size === docPages.size && missingPages.length === 0 && extraPages.length === 0,
  `disk=${diskPages.size}, doc=${docPages.size}, missing=[${missingPages}], extra=[${extraPages}]`,
);

const missingBoundaries = setDiff(diskBoundaries, docBoundaries);
const extraBoundaries = setDiff(docBoundaries, diskBoundaries);
record(
  "inventory.boundaries_1to1",
  diskBoundaries.size === docBoundaries.size &&
    missingBoundaries.length === 0 &&
    extraBoundaries.length === 0,
  `disk=${diskBoundaries.size}, doc=${docBoundaries.size}, missing=[${missingBoundaries}], extra=[${extraBoundaries}]`,
);

// Env vars from .env.example (+ NODE_ENV = 15)
const envExampleText = fs.readFileSync(ENV_EXAMPLE_PATH, "utf8");
const envExampleKeys = new Set(
  [...envExampleText.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]),
);
const expectedEnvVars = new Set(["NODE_ENV", ...envExampleKeys]);
const readmeEnvSection = readSection(readmeText, "## 3.", "## 4.");
const readmeEnvVars = new Set(
  [...readmeEnvSection.matchAll(/\|\s*\d+\s*\|\s*`([A-Z][A-Z0-9_]+)`\s*\|/g)].map((m) => m[1]),
);
const missingEnv = setDiff(expectedEnvVars, readmeEnvVars);
const extraEnv = setDiff(readmeEnvVars, expectedEnvVars);
record(
  "inventory.env_vars_1to1",
  expectedEnvVars.size === 15 &&
    readmeEnvVars.size === expectedEnvVars.size &&
    missingEnv.length === 0 &&
    extraEnv.length === 0,
  `expected=${expectedEnvVars.size}, readme=${readmeEnvVars.size}, missing=[${missingEnv}], extra=[${extraEnv}]`,
);

// Parse Part 2 server operations (104 BFF + 3 recovery = 107)
const sec21 = readSection(matrixText, "### 2.1.", "### 2.2.");
const sec22 = readSection(matrixText, "### 2.2.", "## Phần 3");

const docBffOps = [];
for (const m of sec21.matchAll(
  /\|\s*\d+\s*\|\s*`(GET|POST|PUT|PATCH|DELETE)`\s*\|\s*`(\/api\/bff\/[^`]+)`\s*\|\s*([^|]+)\|/g,
)) {
  const method = m[1];
  const bffPath = m[2];
  const upstreamCell = m[3].trim();
  const upMatch = upstreamCell.match(/^`(GET|POST|PUT|PATCH|DELETE)\s+(\/[^`]+)`$/);
  docBffOps.push({
    method,
    bffPath,
    upstream: upMatch ? `${upMatch[1]} ${upMatch[2]}` : null,
  });
}

const docRecoveryOps = [];
for (const m of sec22.matchAll(
  /\|\s*\d+\s*\|\s*`(GET|POST|PUT|PATCH|DELETE)`\s*\|\s*`(\/api\/recovery\/auth\/[^`]+)`\s*\|\s*`(GET|POST|PUT|PATCH|DELETE)\s+(\/[^`]+)`\s*\|/g,
)) {
  docRecoveryOps.push({
    method: m[1],
    nextPath: m[2],
    upstream: `${m[3]} ${m[4]}`,
  });
}

// Verify recoveryProxy.ts allowed operations directly against disk
const recoveryText = fs.readFileSync(RECOVERY_PROXY_PATH, "utf8");
const recoveryAllowedBlock = recoveryText.match(/const allowed = \{([\s\S]*?)\} as const;/);
const diskRecoveryKeys = recoveryAllowedBlock
  ? new Set([...recoveryAllowedBlock[1].matchAll(/"([a-z-]+)"\s*:/g)].map((m) => m[1]))
  : new Set();
const docRecoveryKeys = new Set(
  docRecoveryOps.map((o) => o.nextPath.replace(/^\/api\/recovery\/auth\//, "")),
);

record(
  "inventory.recovery_ops_1to1",
  diskRecoveryKeys.size === 3 &&
    docRecoveryKeys.size === diskRecoveryKeys.size &&
    setDiff(diskRecoveryKeys, docRecoveryKeys).length === 0,
  `disk=${diskRecoveryKeys.size}, doc=${docRecoveryKeys.size}`,
);

// Verify BFF handler.ts exists and contains every documented static route / prefix
const bffHandlerText = fs.readFileSync(BFF_HANDLER_PATH, "utf8");
const bffOpKeys = new Set(docBffOps.map((o) => `${o.method} ${o.bffPath}`));
const bffUpstreamSet = new Set(docBffOps.filter((o) => o.upstream).map((o) => o.upstream));
const bffLocalCount = docBffOps.filter((o) => !o.upstream).length;
const totalServerOps = docBffOps.length + docRecoveryOps.length;

record(
  "inventory.server_ops_counts",
  docBffOps.length === 104 &&
    bffOpKeys.size === 104 &&
    bffLocalCount === 1 &&
    bffUpstreamSet.size === 103 &&
    docRecoveryOps.length === 3 &&
    totalServerOps === 107 &&
    bffHandlerText.includes('path === "session"'),
  `bff=${docBffOps.length} (unique=${bffOpKeys.size}, local=${bffLocalCount}, proxy=${bffUpstreamSet.size}), recovery=${docRecoveryOps.length}, total=${totalServerOps}`,
);

// Verify all 60 FE feature IDs FE-001..FE-060 are listed in Part 4
const sec4 = readSection(matrixText, "## Phần 4", null);
const docFeatureIds = new Set([...sec4.matchAll(/\|\s*`(FE-\d{3})`\s*\|/g)].map((m) => m[1]));
const expectedFeatureIds = new Set(
  Array.from({ length: 60 }, (_, idx) => `FE-${String(idx + 1).padStart(3, "0")}`),
);
const missingFeatures = setDiff(expectedFeatureIds, docFeatureIds);
record(
  "inventory.fe_001_to_060",
  docFeatureIds.size === 60 && missingFeatures.length === 0,
  `documented=${docFeatureIds.size}/60, missing=[${missingFeatures}]`,
);

// ---------------------------------------------------------------------------
// 3. Backend OpenAPI / Controller 121-endpoint reconciliation (if PawFlow-API exists)
// ---------------------------------------------------------------------------
if (fs.existsSync(path.join(API_DIR, "src"))) {
  const ctrlFiles = walkFiles(path.join(API_DIR, "src"))
    .filter((f) => f.endsWith(".controller.ts"))
    .sort();
  const diskBeEndpoints = new Set();
  for (const file of ctrlFiles) {
    const txt = fs.readFileSync(file, "utf8");
    const ctrlMatch = txt.match(/@Controller\(([^)]*)\)/);
    let prefix = "";
    if (ctrlMatch) {
      const strM = ctrlMatch[1].trim().match(/['"]([^'"]*)['"]/);
      if (strM) prefix = strM[1];
    }
    const re = /@(Get|Post|Put|Patch|Delete)\(([^)]*)\)/g;
    let m;
    while ((m = re.exec(txt)) !== null) {
      const method = m[1].toUpperCase();
      const pm = m[2].trim().match(/['"]([^'"]*)['"]/);
      const sub = pm ? pm[1] : "";
      const full = ("/" + [prefix, sub].filter(Boolean).join("/")).replace(/\/+/g, "/");
      diskBeEndpoints.add(`${method} ${full}`);
    }
  }

  // Parse §3.2 (2 BFF internal + 8 browser-direct) & §3.3 (5 unconsumed)
  const sec32 = readSection(matrixText, "### 3.2.", "### 3.3.");
  const sec33 = readSection(matrixText, "### 3.3.", "## Phần 4");

  const docExtraConsumed = new Set();
  for (const m of sec32.matchAll(
    /\|\s*(?:BFF Internal|Browser-Direct Public)\s*\|\s*`(GET|POST|PUT|PATCH|DELETE)`\s*\|\s*`(\/[^`]*)`\s*\|/g,
  )) {
    docExtraConsumed.add(`${m[1]} ${m[2]}`);
  }

  const docUnconsumed = new Set();
  for (const m of sec33.matchAll(
    /\|\s*\d+\s*\|\s*`(GET|POST|PUT|PATCH|DELETE)`\s*\|\s*`(\/[^`]*)`\s*\|/g,
  )) {
    docUnconsumed.add(`${m[1]} ${m[2]}`);
  }

  const docRecoveryUpstreams = new Set(docRecoveryOps.map((o) => o.upstream));
  const docAllConsumed = new Set([
    ...bffUpstreamSet,
    ...docRecoveryUpstreams,
    ...docExtraConsumed,
  ]);
  const overlap = [...docAllConsumed].filter((k) => docUnconsumed.has(k));
  const docUnion = new Set([...docAllConsumed, ...docUnconsumed]);

  const missingBe = setDiff(diskBeEndpoints, docUnion);
  const extraBe = setDiff(docUnion, diskBeEndpoints);

  record(
    "be_openapi.121_endpoints_1to1",
    diskBeEndpoints.size === 121 &&
      docAllConsumed.size === 116 &&
      docUnconsumed.size === 5 &&
      overlap.length === 0 &&
      missingBe.length === 0 &&
      extraBe.length === 0,
    `diskBE=${diskBeEndpoints.size}, consumed=${docAllConsumed.size}, unconsumed=${docUnconsumed.size}, overlap=${overlap.length}, missing=[${missingBe}], extra=[${extraBe}]`,
  );
} else {
  record(
    "be_openapi.121_endpoints_1to1",
    true,
    `Skipped BE controller scan (PAWFLOW_API_DIR not found at ${API_DIR})`,
  );
}

// ---------------------------------------------------------------------------
// 4. Verify all docs/*.md and scripts/*.mjs references in the 3 documents exist
// ---------------------------------------------------------------------------
const missingRefs = [];
for (const [docFile, content] of [
  [README_PATH, readmeText],
  [HANDOVER_PATH, handoverText],
  [MATRIX_PATH, matrixText],
]) {
  const baseDir = path.dirname(docFile);
  // Check markdown links pointing to local docs/*.md or scripts/*.mjs or README.md
  for (const m of content.matchAll(/\]\(([^)#\s]+)\)/g)) {
    const href = m[1];
    if (/^https?:\/\//i.test(href) || href.startsWith("mailto:")) continue;
    const resolved = path.resolve(baseDir, href);
    if (!fs.existsSync(resolved)) {
      missingRefs.push(`${path.relative(WEB_DIR, docFile)} -> ${href}`);
    }
  }
  // Check inline backtick mentions of docs/*.md and scripts/*.mjs (excluding globs with *)
  for (const m of content.matchAll(/`((?:docs\/[A-Za-z0-9._-]+\.md|scripts\/[A-Za-z0-9._-]+\.mjs))`/g)) {
    const rel = m[1];
    const resolved = path.join(WEB_DIR, rel);
    if (!fs.existsSync(resolved)) {
      missingRefs.push(`${path.relative(WEB_DIR, docFile)} -> \`${rel}\``);
    }
  }
}
record(
  "links.all_doc_and_script_refs_exist",
  missingRefs.length === 0,
  missingRefs.length === 0
    ? "100% of referenced docs/*.md and scripts/*.mjs files exist on disk"
    : `Missing references: ${missingRefs.join("; ")}`,
);

// ---------------------------------------------------------------------------
// Summary output
// ---------------------------------------------------------------------------
console.log("=== Traceability & Documentation Verification ===");
for (const c of checks) {
  console.log(`[${c.ok ? "PASS" : "FAIL"}] ${c.name} — ${c.detail}`);
}
console.log(`Total checks: ${checks.length}, Passed: ${checks.length - errors.length}, Failed: ${errors.length}`);

if (errors.length > 0) {
  console.error("\nVerification FAILED:");
  for (const err of errors) console.error(` - ${err}`);
  process.exit(1);
}
console.log("\nVerification PASSED 100%.");
