import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = mkdtempSync(join(tmpdir(), "pawflow-search-tests-"));
const tests = [
  "lib/security/headers.test.ts",
  "lib/api/errorTaxonomy.test.ts",
  "lib/a11y/accessibility.test.tsx",
  "features/public-catalog/catalog.test.ts",
  "features/customer-discovery/searchLogic.test.ts",
  "features/customer-catalog/mockRepository.test.ts",
  "features/notifications/notifications.test.ts",
  "features/push/push.test.ts",
  "features/push/delivery.test.ts",
  "features/customer-booking/mockWorkspace.test.ts",
  "features/session/client.test.ts",
];

function run(args) {
  const r = spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...process.env, NODE_PATH: join(root, "node_modules") },
    stdio: "inherit",
  });
  if (r.status !== 0) throw Error("Search validation failed");
}

try {
  const cssTypesPath = join(output, "css-modules.d.ts");
  writeFileSync(
    cssTypesPath,
    'declare module "*.module.css" {\n  const styles: Record<string, string>;\n  export default styles;\n}\n',
  );

  const tsconfigPath = join(output, "tsconfig.search-test.json");
  writeFileSync(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          module: "commonjs",
          moduleResolution: "node",
          target: "ES2022",
          jsx: "react-jsx",
          esModuleInterop: true,
          resolveJsonModule: true,
          skipLibCheck: true,
          baseUrl: root,
          rootDir: root,
          outDir: output,
          paths: {
            "@/*": ["./src/*"],
          },
        },
        files: [
          cssTypesPath,
          ...tests.map((f) => join(root, "src", f)),
        ],
      },
      null,
      2,
    ),
  );

  const preloadPath = join(output, "test-preload.cjs");
  writeFileSync(
    preloadPath,
    [
      'const Module = require("node:module");',
      'const path = require("node:path");',
      `const outSrc = ${JSON.stringify(join(output, "src"))};`,
      "const origResolve = Module._resolveFilename;",
      "Module._resolveFilename = function (request, parent, isMain, options) {",
      '  if (typeof request === "string" && request.startsWith("@/")) {',
      "    return origResolve.call(this, path.join(outSrc, request.slice(2)), parent, isMain, options);",
      "  }",
      '  if (typeof request === "string" && request.endsWith(".css")) {',
      '    return path.resolve(parent ? path.dirname(parent.filename) : outSrc, request);',
      "  }",
      "  return origResolve.call(this, request, parent, isMain, options);",
      "};",
      'Module._extensions[".css"] = function (mod) {',
      '  const proxy = new Proxy({}, { get: (_target, prop) => (typeof prop === "string" ? prop : "") });',
      "  mod.exports = { __esModule: true, default: proxy };",
      "};",
      "",
    ].join("\n"),
  );

  run(["node_modules/typescript/bin/tsc", "-p", tsconfigPath]);
  run([
    "--require",
    preloadPath,
    "--test",
    ...tests.map((f) => join(output, "src", f.replace(/\.tsx?$/, ".js"))),
  ]);
} catch {
  process.exitCode = 1;
} finally {
  rmSync(output, { recursive: true, force: true });
}
