#!/usr/bin/env node
/**
 * FE-036 — Automated Multi-Role End-to-End Smoke Suite (4 Roles + Negative RBAC).
 *
 * Dual-mode execution:
 *   1) Self-contained Ephemeral mode (default, when E2E_WEB_URL & E2E_API_URL are unset):
 *      - Launches an isolated temporary PostgreSQL 16 Docker container with database names
 *        strictly matching /^pawflow_qa_/.
 *      - Runs PawFlow-API migrations & demo-seed (via PAWFLOW_API_DIR, default ../PawFlow-API)
 *        and initializes the BFF session schema (pawflow_bff.sessions).
 *      - Starts PawFlow-API (MockPushProvider + local QA config) and Next.js production server
 *        behind loopback TLS proxies so Dynamic Nonce CSP and __Host-pawflow-session Secure
 *        HttpOnly cookies are verified identically to production.
 *      - Runs Chromium with memory-conservative flags and cleans up 100% of child processes,
 *        ports, temp files, and the temporary PG16 container inside `finally`.
 *   2) Attached mode (when E2E_WEB_URL and E2E_API_URL, or --web-url / --api-url, are provided):
 *      - Executes the 9 scenarios directly against the running stack.
 *      - Safety lock: if any DB URL is passed, its database name MUST match /^pawflow_qa_/.
 *
 * Usage:
 *   node scripts/e2e-4roles-smoke.mjs \
 *     [--output-json <path>] [--screenshots-dir <dir>] [--runtime-dir <dir>] \
 *     [--web-url <url> --api-url <url>]
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createPublicKey, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, "..");
const DEFAULT_API_DIR = path.resolve(WEB_DIR, "..", "PawFlow-API");
const require = createRequire(import.meta.url);

const QA_DB_NAME_RE = /^pawflow_qa_[a-z0-9_]+$/;
const BIGINT_ID_RE = /^[1-9]\d{0,18}$/;
const DEMO_PASSWORD = ["PawFlow", "@2026"].join("");

function parseCliArgs(argv) {
  const opts = {
    outputJson: process.env.E2E_OUTPUT_JSON || "",
    screenshotsDir: process.env.E2E_SCREENSHOTS_DIR || "",
    runtimeDir: process.env.E2E_RUNTIME_DIR || "",
    webUrl: process.env.E2E_WEB_URL || "",
    apiUrl: process.env.E2E_API_URL || "",
    apiDir: process.env.PAWFLOW_API_DIR || DEFAULT_API_DIR,
    reuseBuild: process.env.E2E_REUSE_BUILD === "1",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--output-json" && argv[i + 1]) {
      opts.outputJson = argv[++i];
    } else if (arg === "--screenshots-dir" && argv[i + 1]) {
      opts.screenshotsDir = argv[++i];
    } else if (arg === "--runtime-dir" && argv[i + 1]) {
      opts.runtimeDir = argv[++i];
    } else if (arg === "--web-url" && argv[i + 1]) {
      opts.webUrl = argv[++i];
    } else if (arg === "--api-url" && argv[i + 1]) {
      opts.apiUrl = argv[++i];
    } else if (arg === "--api-dir" && argv[i + 1]) {
      opts.apiDir = argv[++i];
    } else if (arg === "--reuse-build") {
      opts.reuseBuild = true;
    }
  }
  return opts;
}

function sanitizeLogText(raw) {
  return String(raw)
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[REDACTED_DB_URL]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      "[REDACTED_JWT]",
    )
    .replace(
      /(__Host-pawflow-session|pawflow-session)=[^;\s"'`]+/gi,
      "$1=[REDACTED]",
    )
    .replace(
      /(?:^|[\s,{])(password|secret|refreshToken|accessToken|BFF_TOKEN_ENCRYPTION_KEY)\s*[:=]\s*[^\s,;}"']+/gi,
      " $1=[REDACTED]",
    );
}

function assertSafeQaDbName(dbName, label = "database") {
  if (!QA_DB_NAME_RE.test(dbName)) {
    throw new Error(
      `SAFETY REFUSAL: ${label} "${dbName}" does not match /^pawflow_qa_[a-z0-9_]+$/. Refusing to touch non-QA database.`,
    );
  }
}

function assertSafeDbUrlIfPresent(rawUrl, label) {
  if (!rawUrl) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`SAFETY REFUSAL: invalid ${label} URL format.`);
  }
  const dbName = parsed.pathname.replace(/^\/+/, "");
  assertSafeQaDbName(dbName, label);
  return dbName;
}

function resolvePlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_PATH) {
    candidates.push(process.env.PLAYWRIGHT_PATH);
  }
  candidates.push("playwright");

  const home = os.homedir();
  candidates.push(
    path.join(WEB_DIR, "node_modules", "playwright"),
    path.join(WEB_DIR, "..", "node_modules", "playwright"),
    path.join(home, ".local", "lib", "node_modules", "playwright"),
    "/opt/homebrew/lib/node_modules/playwright",
    "/usr/local/lib/node_modules/playwright",
  );

  const npxRoot = path.join(home, ".npm", "_npx");
  if (fs.existsSync(npxRoot)) {
    try {
      for (const entry of fs.readdirSync(npxRoot)) {
        candidates.push(path.join(npxRoot, entry, "node_modules", "playwright"));
      }
    } catch {
      /* ignore unreadable npx cache */
    }
  }

  for (const candidate of candidates) {
    try {
      const resolved = require.resolve(candidate);
      return require(resolved);
    } catch {
      /* try next candidate */
    }
  }
  throw new Error(
    "Unable to resolve 'playwright'. Install playwright or set NODE_PATH / PLAYWRIGHT_PATH.",
  );
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForUrl(url, timeoutMs = 40_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status < 500) return;
    } catch {
      /* retry until listening */
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForPostgres(pgClientCtor, config, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    const client = new pgClientCtor(config);
    try {
      await client.connect();
      await client.query("SELECT 1");
      await client.end();
      return;
    } catch (err) {
      lastErr = err;
      await client.end().catch(() => {});
      await sleep(300);
    }
  }
  throw new Error(
    `PostgreSQL container did not become ready: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  );
}

function generateEphemeralTlsCert(dir) {
  const keyPath = path.join(dir, "localhost-key.pem");
  const certPath = path.join(dir, "localhost-cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ],
    { stdio: "pipe" },
  );
  const key = fs.readFileSync(keyPath);
  const cert = fs.readFileSync(certPath);
  const spkiDer = createPublicKey(cert).export({ type: "spki", format: "der" });
  const spkiHash = createHash("sha256").update(spkiDer).digest("base64");
  return { key, cert, spkiHash };
}

function startTlsProxy(listenPort, targetPort, tlsMaterial) {
  const server = https.createServer(tlsMaterial, (req, res) => {
    const upstreamHeaders = {
      ...req.headers,
      host: `localhost:${listenPort}`,
      "x-forwarded-proto": "https",
      connection: "close",
    };
    delete upstreamHeaders["keep-alive"];
    const proxyReq = http.request(
      {
        hostname: "127.0.0.1",
        port: targetPort,
        path: req.url,
        method: req.method,
        agent: false,
        headers: upstreamHeaders,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );
    req.on("aborted", () => proxyReq.destroy());
    proxyReq.on("error", (err) => {
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
      res.end(`Upstream error: ${err.message}`);
    });
    req.on("error", (err) => {
      proxyReq.destroy();
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
      res.end(`Proxy error: ${err.message}`);
    });
    req.pipe(proxyReq);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, "127.0.0.1", () => resolve(server));
  });
}

function nextBuildContainsApiUrl(expectedApiUrl) {
  const buildIdPath = path.join(WEB_DIR, ".next", "BUILD_ID");
  const chunksDir = path.join(WEB_DIR, ".next", "static", "chunks");
  if (!fs.existsSync(buildIdPath) || !fs.existsSync(chunksDir)) return false;
  try {
    const stack = [chunksDir];
    while (stack.length > 0) {
      const cur = stack.pop();
      for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) {
          stack.push(full);
        } else if (ent.name.endsWith(".js")) {
          const content = fs.readFileSync(full, "utf8");
          if (content.includes(expectedApiUrl)) return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

async function stopProcess(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already dead */
      }
      resolve();
    }, 5_000);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function setupTurnstileStub(context) {
  await context.route(
    "https://challenges.cloudflare.com/turnstile/v0/api.js*",
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: `
          window.turnstile = {
            render: function (_container, options) {
              setTimeout(function () {
                if (options && typeof options.callback === "function") {
                  options.callback("qa-e2e-turnstile-token");
                }
              }, 25);
              return "qa-e2e-widget";
            },
            reset: function () {},
            remove: function () {}
          };
        `,
      });
    },
  );
}

async function attachTelemetry(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const nativeDialogs = [];
  await page.addInitScript(() => {
    window.__e2eCspViolations = window.__e2eCspViolations || [];
    window.addEventListener("securitypolicyviolation", (event) => {
      window.__e2eCspViolations.push({
        blockedURI: event.blockedURI,
        violatedDirective: event.violatedDirective,
        effectiveDirective: event.effectiveDirective,
      });
    });
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("dialog", async (dialog) => {
    nativeDialogs.push({ type: dialog.type(), message: dialog.message() });
    await dialog.dismiss();
  });
  return {
    consoleErrors,
    pageErrors,
    nativeDialogs,
    readCspViolations: () =>
      page.evaluate(() => window.__e2eCspViolations ?? []),
  };
}

async function gotoReady(page, url) {
  const res = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
  await page.waitForTimeout(350);
  return res;
}

async function loginViaUi(page, webOrigin, email, password) {
  await gotoReady(page, `${webOrigin}/login`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  const submitBtn = page.locator('button[type="submit"]').first();
  await submitBtn.waitFor({ state: "visible", timeout: 10_000 });
  // Wait for Turnstile stub callback to enable submit
  const deadline = Date.now() + 10_000;
  while ((await submitBtn.isDisabled()) && Date.now() < deadline) {
    await page.waitForTimeout(100);
  }
  assert.equal(await submitBtn.isDisabled(), false, "Login submit button remained disabled");
  const [loginResp] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes("/api/bff/auth/login") &&
        res.request().method() === "POST",
      { timeout: 15_000 },
    ),
    submitBtn.click(),
  ]);
  assert.equal(
    loginResp.status(),
    200,
    `UI login failed for ${email}: HTTP ${loginResp.status()}`,
  );
  const body = await loginResp.json();
  await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
  await page.waitForTimeout(350);
  return body;
}

async function loginViaBff(page, webOrigin, email, password, correlationId) {
  await gotoReady(page, `${webOrigin}/login`);
  const res = await page.evaluate(
    async ({ emailArg, passwordArg, cid }) => {
      const boot = await fetch("/api/bff/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const bootJson = await boot.json();
      const auth = await fetch("/api/bff/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-bff-generation": bootJson.generation,
          "X-Correlation-Id": cid,
        },
        body: JSON.stringify({
          email: emailArg,
          password: passwordArg,
          turnstileToken: "qa-e2e-turnstile-token",
        }),
      });
      const authJson = await auth.json();
      return {
        status: auth.status,
        generation: authJson.generation,
        user: authJson.user,
      };
    },
    { emailArg: email, passwordArg: password, cid: correlationId },
  );
  assert.equal(res.status, 200, `BFF login failed for ${email}`);
  return res;
}

async function maybeShot(page, screenshotsDir, fileName, list) {
  if (!screenshotsDir) return null;
  const full = path.join(screenshotsDir, fileName);
  await page.screenshot({ path: full });
  list.push(fileName);
  return full;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const attachedMode = Boolean(opts.webUrl || opts.apiUrl);
  if (attachedMode && (!opts.webUrl || !opts.apiUrl)) {
    throw new Error(
      "Attached mode requires BOTH E2E_WEB_URL (--web-url) and E2E_API_URL (--api-url).",
    );
  }

  // Enforce QA DB safety lock on any caller-supplied DB URLs before touching anything.
  assertSafeDbUrlIfPresent(process.env.E2E_DB_URL, "E2E_DB_URL");
  assertSafeDbUrlIfPresent(process.env.E2E_API_DB_URL, "E2E_API_DB_URL");
  assertSafeDbUrlIfPresent(process.env.E2E_BFF_DB_URL, "E2E_BFF_DB_URL");
  if (attachedMode) {
    assertSafeDbUrlIfPresent(process.env.BFF_DATABASE_URL, "BFF_DATABASE_URL");
  }

  const { chromium } = resolvePlaywright();
  const { Client: PgClient } = require(path.join(WEB_DIR, "node_modules", "pg"));

  if (opts.screenshotsDir) fs.mkdirSync(opts.screenshotsDir, { recursive: true });
  if (opts.runtimeDir) fs.mkdirSync(opts.runtimeDir, { recursive: true });
  if (opts.outputJson) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outputJson)), { recursive: true });
  }

  const runSuffix = randomBytes(4).toString("hex");
  const runId = `e2e-${runSuffix}`;
  const logs = [];
  const log = (msg) => {
    const line = `[${new Date().toISOString()}] ${sanitizeLogText(msg)}`;
    logs.push(line);
    console.log(line);
  };

  const summary = {
    suite: "FE-036-e2e-4roles-smoke",
    runId,
    mode: attachedMode ? "attached" : "ephemeral-pg16",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    status: "RUNNING",
    webOrigin: null,
    apiOrigin: null,
    scenarios: {},
    screenshots: [],
    totals: { passed: 0, failed: 0, total: 9 },
  };

  let tmpWorkDir = null;
  let containerName = null;
  let apiProc = null;
  let webProc = null;
  let apiTlsProxy = null;
  let webTlsProxy = null;
  let browser = null;
  let apiPgClient = null;
  let bffPgClient = null;
  const apiLogChunks = [];
  const webLogChunks = [];

  try {
    let webOrigin = opts.webUrl.replace(/\/+$/, "");
    let apiOrigin = opts.apiUrl.replace(/\/+$/, "");
    let seedInfo = null;
    let spkiHash = null;

    if (!attachedMode) {
      const apiDir = path.resolve(opts.apiDir);
      const apiMain = path.join(apiDir, "dist", "main.js");
      if (!fs.existsSync(apiMain)) {
        throw new Error(
          `PawFlow-API build artifact not found at ${apiMain}. Run 'npm run build' in ${apiDir} first.`,
        );
      }

      tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "pawflow-e2e-"));
      const tlsMaterial = generateEphemeralTlsCert(tmpWorkDir);
      spkiHash = tlsMaterial.spkiHash;
      const pgPort = await getFreePort();
      const seedApiPort = await getFreePort();
      const apiHttpPort = await getFreePort();
      const apiHttpsPort = await getFreePort();
      const webHttpPort = await getFreePort();
      const webHttpsPort = await getFreePort();

      const pgPassword = randomBytes(12).toString("hex");
      const apiDbName = `pawflow_qa_e2e_api_${runSuffix}`;
      const bffDbName = `pawflow_qa_e2e_bff_${runSuffix}`;
      assertSafeQaDbName(apiDbName, "ephemeral API DB");
      assertSafeQaDbName(bffDbName, "ephemeral BFF DB");

      containerName = `pawflow-e2e-pg16-${runSuffix}`;
      log(`Starting ephemeral PG16 container ${containerName} on 127.0.0.1:${pgPort}`);
      execFileSync(
        "docker",
        [
          "run",
          "-d",
          "--rm",
          "--name",
          containerName,
          "-e",
          "POSTGRES_USER=postgres",
          "-e",
          `POSTGRES_PASSWORD=${pgPassword}`,
          "-e",
          "POSTGRES_DB=postgres",
          "-p",
          `127.0.0.1:${pgPort}:5432`,
          "postgres:16-alpine",
        ],
        { stdio: "pipe" },
      );

      await waitForPostgres(PgClient, {
        host: "127.0.0.1",
        port: pgPort,
        user: "postgres",
        password: pgPassword,
        database: "postgres",
      });

      const seedOutDir = path.join(tmpWorkDir, "seed");
      fs.mkdirSync(seedOutDir, { recursive: true });
      log(`Running PawFlow-API migrations & demo-seed into ${apiDbName}`);
      execFileSync(process.execPath, [path.join(apiDir, "test", "qa", "demo-seed.cjs")], {
        cwd: apiDir,
        env: {
          ...process.env,
          QA_DB_HOST: "127.0.0.1",
          QA_DB_PORT: String(pgPort),
          QA_DB_USERNAME: "postgres",
          QA_DB_PASSWORD: pgPassword,
          QA_DB_NAME: apiDbName,
          QA_PORTS: String(seedApiPort),
          QA_OUT_DIR: seedOutDir,
        },
        stdio: "pipe",
      });
      seedInfo = JSON.parse(
        fs.readFileSync(path.join(seedOutDir, "demo-data.json"), "utf8"),
      );

      // Create ephemeral BFF database & apply migrations
      const adminClient = new PgClient({
        host: "127.0.0.1",
        port: pgPort,
        user: "postgres",
        password: pgPassword,
        database: "postgres",
      });
      await adminClient.connect();
      await adminClient.query(`CREATE DATABASE ${bffDbName}`);
      await adminClient.end();

      const bffDbUrl = new URL(`postgres://127.0.0.1:${pgPort}/${bffDbName}`);
      bffDbUrl.username = "postgres";
      bffDbUrl.password = pgPassword;

      log(`Applying BFF schema migrations into ${bffDbName}`);
      execFileSync(process.execPath, [path.join(WEB_DIR, "scripts", "bff-db.mjs"), "migrate"], {
        cwd: WEB_DIR,
        env: {
          ...process.env,
          BFF_DATABASE_URL: bffDbUrl.toString(),
          BFF_MIGRATION_REVIEWED: "yes",
        },
        stdio: "pipe",
      });
      execFileSync(process.execPath, [path.join(WEB_DIR, "scripts", "bff-db.mjs"), "check"], {
        cwd: WEB_DIR,
        env: {
          ...process.env,
          BFF_DATABASE_URL: bffDbUrl.toString(),
        },
        stdio: "pipe",
      });

      webOrigin = `https://localhost:${webHttpsPort}`;
      apiOrigin = `https://localhost:${apiHttpsPort}`;
      const expectedPublicApiUrl = `${apiOrigin}/api`;

      // Reuse .next if built for this API URL (or explicit reuse), otherwise build cleanly.
      if (!opts.reuseBuild || !nextBuildContainsApiUrl(expectedPublicApiUrl)) {
        if (!nextBuildContainsApiUrl(expectedPublicApiUrl)) {
          log(`Building Next.js production bundle for ${expectedPublicApiUrl}`);
          execFileSync("npm", ["run", "build"], {
            cwd: WEB_DIR,
            env: {
              ...process.env,
              NEXT_PUBLIC_API_URL: expectedPublicApiUrl,
              NEXT_PUBLIC_TURNSTILE_SITE_KEY:
                process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ||
                "0x4AAAAAAGCHXGPHfFhiLQ6n",
            },
            stdio: "pipe",
          });
        }
      }

      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
      apiTlsProxy = await startTlsProxy(apiHttpsPort, apiHttpPort, tlsMaterial);
      webTlsProxy = await startTlsProxy(webHttpsPort, webHttpPort, tlsMaterial);

      const jwtSecret = randomBytes(32).toString("hex");
      const bffEncKey = randomBytes(32).toString("base64");

      log(`Starting PawFlow-API (MockPushProvider) on internal :${apiHttpPort} -> ${apiOrigin}`);
      apiProc = spawn(process.execPath, ["dist/main.js"], {
        cwd: apiDir,
        env: {
          ...process.env,
          TZ: "Asia/Ho_Chi_Minh",
          NODE_ENV: "development",
          PORT: String(apiHttpPort),
          FRONTEND_URL: webOrigin,
          DB_HOST: "127.0.0.1",
          DB_PORT: String(pgPort),
          DB_USERNAME: "postgres",
          DB_PASSWORD: pgPassword,
          DB_DATABASE: apiDbName,
          JWT_SECRET: jwtSecret,
          TURNSTILE_MODE: "disabled",
          MAIL_TRANSPORT: "disabled",
          AUTH_RATE_LIMIT: "disabled",
          API_RATE_LIMIT: "disabled",
          PUSH_DELIVERY_MODE: "mock",
          PUSH_WORKER_ENABLED: "true",
          PUSH_WORKER_POLL_MS: "250",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      apiProc.stdout.on("data", (d) => apiLogChunks.push(String(d)));
      apiProc.stderr.on("data", (d) => apiLogChunks.push(String(d)));

      log(`Starting Next.js production server on internal :${webHttpPort} -> ${webOrigin}`);
      webProc = spawn(
        process.execPath,
        [path.join(WEB_DIR, "node_modules", ".bin", "next"), "start", "-H", "127.0.0.1", "-p", String(webHttpPort)],
        {
          cwd: WEB_DIR,
          env: {
            ...process.env,
            NODE_ENV: "production",
            NODE_TLS_REJECT_UNAUTHORIZED: "0",
            NEXT_PUBLIC_API_URL: expectedPublicApiUrl,
            PAWFLOW_API_URL: expectedPublicApiUrl,
            BFF_APP_ORIGIN: webOrigin,
            BFF_DATABASE_URL: bffDbUrl.toString(),
            BFF_TOKEN_ENCRYPTION_KEY: bffEncKey,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      webProc.stdout.on("data", (d) => webLogChunks.push(String(d)));
      webProc.stderr.on("data", (d) => webLogChunks.push(String(d)));

      await waitForUrl(`${apiOrigin}/api`);
      await waitForUrl(`${webOrigin}/discover`);
      log("Ephemeral stack online.");

      apiPgClient = new PgClient({
        host: "127.0.0.1",
        port: pgPort,
        user: "postgres",
        password: pgPassword,
        database: apiDbName,
      });
      await apiPgClient.connect();

      bffPgClient = new PgClient({
        host: "127.0.0.1",
        port: pgPort,
        user: "postgres",
        password: pgPassword,
        database: bffDbName,
      });
      await bffPgClient.connect();
    } else {
      if (process.env.E2E_API_DB_URL) {
        apiPgClient = new PgClient({ connectionString: process.env.E2E_API_DB_URL });
        await apiPgClient.connect();
      }
      if (process.env.E2E_BFF_DB_URL || process.env.BFF_DATABASE_URL) {
        bffPgClient = new PgClient({
          connectionString: process.env.E2E_BFF_DB_URL || process.env.BFF_DATABASE_URL,
        });
        await bffPgClient.connect();
      }
    }

    summary.webOrigin = webOrigin;
    summary.apiOrigin = apiOrigin;

    const chromiumArgs = [
      "--ignore-certificate-errors",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--no-first-run",
      "--disable-extensions",
      `--unsafely-treat-insecure-origin-as-secure=${webOrigin}`,
    ];
    if (spkiHash) {
      chromiumArgs.push(`--ignore-certificate-errors-spki-list=${spkiHash}`);
    }
    browser = await chromium.launch({
      channel: "chromium",
      headless: true,
      args: chromiumArgs,
    });

    const runScenario = async (id, title, fn) => {
      const t0 = Date.now();
      log(`--- Running ${id}: ${title} ---`);
      try {
        const details = await fn();
        summary.scenarios[id] = {
          id,
          title,
          status: "PASS",
          durationMs: Date.now() - t0,
          details,
        };
        summary.totals.passed += 1;
        log(`PASS ${id} (${summary.scenarios[id].durationMs} ms)`);
      } catch (err) {
        summary.scenarios[id] = {
          id,
          title,
          status: "FAIL",
          durationMs: Date.now() - t0,
          error: err instanceof Error ? err.message : String(err),
        };
        summary.totals.failed += 1;
        log(`FAIL ${id}: ${summary.scenarios[id].error}`);
        throw err;
      }
    };

    // Shared journey artifacts across S01..S09
    let pawSpaProviderId = seedInfo ? String(seedInfo.providers.pawSpa) : "1";
    let createdPetId = null;
    let createdBookingId = null;
    let createdReviewId = null;
    let createdComplaintId = null;
    let targetSlotId = null;
    let secondCustomerSlotId = null;

    // =========================================================================
    // S01: Public Discovery & Service Detail + Dynamic Nonce CSP
    // =========================================================================
    await runScenario("S01", "Public Discovery & Service Detail + Dynamic Nonce CSP", async () => {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      try {
        const page = await ctx.newPage();
        const tel = await attachTelemetry(page);

        const res1 = await gotoReady(page, `${webOrigin}/discover`);
        assert.equal(res1?.status(), 200, "/discover should return 200");
        const csp1 = res1?.headers()["content-security-policy"] || "";
        const nonce1Match = csp1.match(/'nonce-([^']+)'/);
        assert.ok(nonce1Match, `Missing dynamic nonce in CSP: ${csp1}`);
        const scriptSrcMatch = csp1.match(/script-src\s+([^;]+)/);
        assert.ok(scriptSrcMatch, "Missing script-src directive");
        assert.ok(
          !scriptSrcMatch[1].includes("'unsafe-inline'") &&
            !scriptSrcMatch[1].includes("'unsafe-eval'"),
          `Unsafe script-src directive in production CSP: ${scriptSrcMatch[1]}`,
        );

        // Second request verifies per-request nonce rotation
        const res2 = await fetch(`${webOrigin}/discover`);
        const csp2 = res2.headers.get("content-security-policy") || "";
        const nonce2Match = csp2.match(/'nonce-([^']+)'/);
        assert.ok(nonce2Match, "Second request missing CSP nonce");
        assert.notEqual(nonce1Match[1], nonce2Match[1], "CSP nonce did not rotate");

        // Search/filter live providers
        const searchInput = page.locator('input[type="search"]').first();
        await searchInput.fill("Paw Spa");
        await page.waitForTimeout(550);
        await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});

        const providerLink = page.locator(`a[href*="/providers/${pawSpaProviderId}"]`).first();
        if ((await providerLink.count()) > 0) {
          await providerLink.click();
          await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
          await page.waitForTimeout(400);
        } else {
          await gotoReady(page, `${webOrigin}/providers/${pawSpaProviderId}`);
        }

        assert.ok(
          page.url().includes(`/providers/${pawSpaProviderId}`),
          `Expected provider detail URL, got ${page.url()}`,
        );
        const bodyText = await page.locator("body").innerText();
        assert.ok(
          bodyText.includes("Paw Spa Sài Gòn"),
          "Provider detail missing live Paw Spa Sài Gòn name",
        );

        const cspViolations = await tel.readCspViolations();
        assert.equal(cspViolations.length, 0, `CSP violations: ${JSON.stringify(cspViolations)}`);
        assert.equal(tel.consoleErrors.length, 0, `consoleErrors: ${tel.consoleErrors}`);
        assert.equal(tel.pageErrors.length, 0, `pageErrors: ${tel.pageErrors}`);

        const shot = await maybeShot(
          page,
          opts.screenshotsDir,
          "s01-public-discovery-detail.png",
          summary.screenshots,
        );
        return {
          providerId: pawSpaProviderId,
          cspNonceRotated: true,
          cspViolationsCount: cspViolations.length,
          screenshot: shot ? path.basename(shot) : null,
        };
      } finally {
        await ctx.close();
      }
    });

    // =========================================================================
    // S02: Customer Auth (HttpOnly Cookie, 0 Storage Tokens) & Pet Lifecycle
    // =========================================================================
    await runScenario("S02", "Customer Auth & Pet Lifecycle (BIGINT string IDs)", async () => {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      await setupTurnstileStub(ctx);
      try {
        const page = await ctx.newPage();
        const tel = await attachTelemetry(page);

        const loginJson = await loginViaUi(
          page,
          webOrigin,
          "lan.customer@pawflow.test",
          DEMO_PASSWORD,
        );
        assert.equal(loginJson.user?.role, "CUSTOMER");
        assert.ok(BIGINT_ID_RE.test(String(loginJson.user?.id)), "User ID must be BIGINT string");

        // Verify HttpOnly session cookie exists and browser storages have ZERO tokens
        const cookies = await ctx.cookies(webOrigin);
        const sessionCookie = cookies.find(
          (c) => c.name === "__Host-pawflow-session" || c.name === "pawflow-session",
        );
        assert.ok(sessionCookie, "BFF session cookie missing");
        assert.equal(sessionCookie.httpOnly, true, "Session cookie must be HttpOnly");

        const storageAudit = await page.evaluate(() => {
          const dump = (st) =>
            Object.fromEntries(
              Array.from({ length: st.length }, (_, i) => {
                const k = st.key(i);
                return [k, st.getItem(k)];
              }),
            );
          const ls = dump(localStorage);
          const ss = dump(sessionStorage);
          const serialized = JSON.stringify({ ls, ss });
          return {
            hasJwt: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(serialized),
            hasTokenKey: /accessToken|refreshToken|authToken/i.test(serialized),
            localStorageKeys: Object.keys(ls),
            sessionStorageKeys: Object.keys(ss),
          };
        });
        assert.equal(storageAudit.hasJwt, false, "JWT leaked into web storage");
        assert.equal(storageAudit.hasTokenKey, false, "Token key leaked into web storage");

        // Navigate to /account/pets, create pet, then update pet
        await gotoReady(page, `${webOrigin}/account/pets`);
        await page.locator("#add-customer-pet").click();
        await page.waitForSelector("dialog[open]", { timeout: 8_000 });

        await page.locator('dialog[open] input[name="name"]').fill("Bánh Mì E2E");
        const firstTypeVal = await page
          .locator('dialog[open] select[name="petTypeId"] option:not([value=""])')
          .first()
          .getAttribute("value");
        assert.ok(firstTypeVal, "No active pet type option available");
        await page.locator('dialog[open] select[name="petTypeId"]').selectOption(firstTypeVal);
        await page.locator('dialog[open] input[name="breed"]').fill("Shiba Inu");
        await page.locator('dialog[open] input[name="weight"]').fill("6.5");
        await page
          .locator('dialog[open] textarea[name="healthNote"]')
          .fill("Khỏe mạnh, thân thiện.");
        const [createPetResp] = await Promise.all([
          page.waitForResponse(
            (r) => r.url().includes("/api/bff/pets") && r.request().method() === "POST",
            { timeout: 15_000 },
          ),
          page.locator('dialog[open] button[type="submit"]').click(),
        ]);
        assert.equal(createPetResp.status(), 201, "POST /api/bff/pets must return 201");
        const createdPet = await createPetResp.json();
        assert.equal(typeof createdPet.id, "string", "Pet ID must be preserved as string");
        assert.ok(BIGINT_ID_RE.test(createdPet.id), `Invalid BIGINT pet id: ${createdPet.id}`);
        createdPetId = createdPet.id;

        await page.waitForTimeout(350);

        // Edit the newly created pet via UI dialog
        const editBtn = page.getByRole("button", { name: /Sửa hồ sơ Bánh Mì E2E/i });
        await editBtn.click();
        await page.waitForSelector("dialog[open]", { timeout: 8_000 });
        await page.locator('dialog[open] input[name="weight"]').fill("7.2");
        const [patchPetResp] = await Promise.all([
          page.waitForResponse(
            (r) =>
              r.url().includes(`/api/bff/pets/${createdPetId}`) &&
              r.request().method() === "PATCH",
            { timeout: 15_000 },
          ),
          page.locator('dialog[open] button[type="submit"]').click(),
        ]);
        assert.equal(patchPetResp.status(), 200, "PATCH /api/bff/pets/:id must return 200");
        const patchedPet = await patchPetResp.json();
        assert.equal(typeof patchedPet.id, "string");
        assert.equal(patchedPet.id, createdPetId);
        await page.waitForTimeout(300);

        assert.equal(tel.consoleErrors.length, 0, `consoleErrors: ${tel.consoleErrors}`);
        assert.equal(tel.pageErrors.length, 0, `pageErrors: ${tel.pageErrors}`);

        const shot = await maybeShot(
          page,
          opts.screenshotsDir,
          "s02-customer-pets.png",
          summary.screenshots,
        );
        return {
          sessionCookieName: sessionCookie.name,
          httpOnly: sessionCookie.httpOnly,
          storageClean: !storageAudit.hasJwt && !storageAudit.hasTokenKey,
          createdPetId,
          petIdType: typeof patchedPet.id,
          screenshot: shot ? path.basename(shot) : null,
        };
      } finally {
        await ctx.close();
      }
    });

    // =========================================================================
    // S03: Customer Booking & Duplicate/Conflict 409 Guard
    // =========================================================================
    await runScenario("S03", "Customer Booking Creation & 409 Conflict Guard", async () => {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      await setupTurnstileStub(ctx);
      try {
        const page = await ctx.newPage();
        const tel = await attachTelemetry(page);

        const auth = await loginViaBff(
          page,
          webOrigin,
          "lan.customer@pawflow.test",
          DEMO_PASSWORD,
          `e2e-s03-cust-${runSuffix}`,
        );

        // Pick a live capacity-1 open slot for Paw Spa (groom 15:00 on day1/day2)
        const slotsRes = await fetch(
          `${apiOrigin}/api/availability/public/search?providerId=${pawSpaProviderId}&page=1&limit=20`,
        );
        assert.equal(slotsRes.status, 200, "Public availability search failed");
        const slotsPage = await slotsRes.json();
        const capOneSlot = slotsPage.items.find(
          (s) => Number(s.capacity) === 1 && Number(s.bookedCount) === 0,
        );
        assert.ok(capOneSlot, "No open capacity-1 slot available for S03");
        targetSlotId = String(capOneSlot.id);
        secondCustomerSlotId = targetSlotId;

        // Open provider detail with serviceId preselected so LiveBookingPanel mounts on real slot
        await gotoReady(
          page,
          `${webOrigin}/providers/${pawSpaProviderId}?serviceId=${capOneSlot.service.id}`,
        );

        // Create booking via live BFF with explicit Idempotency-Key and verify 201 PENDING_CONFIRMATION
        const createResult = await page.evaluate(
          async ({ generation, petId, slotId, idemKey }) => {
            const resp = await fetch("/api/bff/bookings", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-bff-generation": generation,
                "Idempotency-Key": idemKey,
              },
              body: JSON.stringify({
                petId,
                slotId,
                customerNote: "E2E S03 booking note — chải lông nhẹ nhàng.",
              }),
            });
            return {
              status: resp.status,
              body: await resp.json(),
              cacheControl: resp.headers.get("cache-control"),
            };
          },
          {
            generation: auth.generation,
            petId: createdPetId,
            slotId: targetSlotId,
            idemKey: `e2e-s03-book-${runSuffix}-01`,
          },
        );
        assert.equal(createResult.status, 201, `Booking creation failed: ${JSON.stringify(createResult.body)}`);
        assert.equal(createResult.body.status, "PENDING_CONFIRMATION");
        assert.equal(typeof createResult.body.id, "string");
        createdBookingId = createResult.body.id;

        // Conflict guard: fresh Idempotency-Key on the now-full capacity-1 slot MUST return 409
        const conflictResult = await page.evaluate(
          async ({ generation, petId, slotId, idemKey }) => {
            const resp = await fetch("/api/bff/bookings", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-bff-generation": generation,
                "Idempotency-Key": idemKey,
              },
              body: JSON.stringify({
                petId,
                slotId,
                customerNote: "Duplicate/conflict attempt on full slot.",
              }),
            });
            return { status: resp.status, body: await resp.json() };
          },
          {
            generation: auth.generation,
            petId: createdPetId,
            slotId: secondCustomerSlotId,
            idemKey: `e2e-s03-conflict-${runSuffix}-02`,
          },
        );
        assert.equal(
          conflictResult.status,
          409,
          `Expected 409 conflict on full slot, got ${conflictResult.status}: ${JSON.stringify(conflictResult.body)}`,
        );

        // Navigate to /bookings/<createdBookingId> and verify live PENDING_CONFIRMATION renders cleanly
        await gotoReady(page, `${webOrigin}/bookings/${createdBookingId}`);
        const detailText = await page.locator("body").innerText();
        assert.ok(detailText.includes("Chờ xác nhận"), "Booking detail missing Chờ xác nhận status");
        assert.ok(detailText.includes("Bánh Mì E2E"), "Booking detail missing Bánh Mì E2E pet name");

        assert.equal(tel.pageErrors.length, 0, `pageErrors: ${tel.pageErrors}`);
        const shot = await maybeShot(
          page,
          opts.screenshotsDir,
          "s03-customer-booking-pending.png",
          summary.screenshots,
        );
        return {
          bookingId: createdBookingId,
          slotId: targetSlotId,
          initialStatus: createResult.body.status,
          conflictStatus: conflictResult.status,
          conflictCode: conflictResult.body.code ?? null,
          screenshot: shot ? path.basename(shot) : null,
        };
      } finally {
        await ctx.close();
      }
    });

    // =========================================================================
    // S04: Provider Owner Services/Availability & Confirm Booking
    // =========================================================================
    await runScenario("S04", "Provider Owner Services/Availability & Confirm Booking", async () => {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      await setupTurnstileStub(ctx);
      try {
        const page = await ctx.newPage();
        const tel = await attachTelemetry(page);

        await loginViaBff(
          page,
          webOrigin,
          "khoa.owner@pawflow.test",
          DEMO_PASSWORD,
          `e2e-s04-owner-${runSuffix}`,
        );

        // Verify live services & availability pages
        await gotoReady(page, `${webOrigin}/dashboard/services`);
        const servicesText = await page.locator("body").innerText();
        assert.ok(servicesText.includes("Tắm sấy cơ bản"), "Provider services missing live seeded service");

        await gotoReady(page, `${webOrigin}/dashboard/availability`);
        const availText = await page.locator("body").innerText();
        assert.ok(availText.includes("Lịch khả dụng"), "Provider availability heading missing");

        // Confirm Customer's new pending booking on /dashboard/bookings
        await gotoReady(page, `${webOrigin}/dashboard/bookings`);

        // Locate row for createdBookingId (Bánh Mì E2E) and open details dialog
        const targetRow = page.locator("tr", { hasText: `#${createdBookingId}` }).first();
        if ((await targetRow.count()) > 0) {
          await targetRow.getByRole("button").first().click();
        } else {
          await page.locator("tr", { hasText: "Bánh Mì E2E" }).first().getByRole("button").first().click();
        }
        await page.waitForSelector("dialog[open]", { timeout: 8_000 });
        await page.locator("dialog[open]").getByRole("button", { name: /Xác nhận lịch hẹn/i }).click();
        const confirmSubmit = page.locator('dialog[open] form button[type="submit"]').first();
        await confirmSubmit.waitFor({ state: "visible", timeout: 8_000 });
        const [confirmResp] = await Promise.all([
          page.waitForResponse(
            (r) =>
              r.url().includes(`/api/bff/bookings/provider/${createdBookingId}/confirm`) &&
              r.request().method() === "POST",
            { timeout: 15_000 },
          ),
          confirmSubmit.click(),
        ]);
        assert.equal(confirmResp.status(), 201, `Confirm booking failed: ${confirmResp.status()}`);
        const confirmedBody = await confirmResp.json();
        assert.equal(confirmedBody.status, "CONFIRMED");

        await page.waitForTimeout(400);
        assert.equal(tel.consoleErrors.length, 0, `consoleErrors: ${tel.consoleErrors}`);
        assert.equal(tel.pageErrors.length, 0, `pageErrors: ${tel.pageErrors}`);

        const shot = await maybeShot(
          page,
          opts.screenshotsDir,
          "s04-provider-confirm-booking.png",
          summary.screenshots,
        );
        return {
          bookingId: createdBookingId,
          syncedStatus: confirmedBody.status,
          screenshot: shot ? path.basename(shot) : null,
        };
      } finally {
        await ctx.close();
      }
    });

    // =========================================================================
    // S05: Provider Staff Operational Execution & Owner Boundary
    // =========================================================================
    await runScenario("S05", "Provider Staff Execution & Owner-Only RBAC Boundary", async () => {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      await setupTurnstileStub(ctx);
      try {
        const page = await ctx.newPage();
        const tel = await attachTelemetry(page);

        const staffAuth = await loginViaBff(
          page,
          webOrigin,
          "ha.staff@pawflow.test",
          DEMO_PASSWORD,
          `e2e-s05-staff-${runSuffix}`,
        );
        assert.equal(staffAuth.user.role, "PROVIDER_STAFF");

        // Verify Staff is blocked from Owner-only routes & endpoints
        await gotoReady(page, `${webOrigin}/dashboard`);
        const forbiddenText = await page.locator("body").innerText();
        assert.ok(
          /không có quyền|truy cập bị từ chối|403|về trang/i.test(forbiddenText),
          "Staff visiting /dashboard should see route guard forbidden notice",
        );

        const ownerEndpointProbe = await page.evaluate(async (generation) => {
          const r1 = await fetch("/api/bff/services/mine", {
            headers: { "x-bff-generation": generation },
          });
          const r2 = await fetch("/api/bff/providers/me", {
            headers: { "x-bff-generation": generation },
          });
          return { servicesMineStatus: r1.status, providersMeStatus: r2.status };
        }, staffAuth.generation);
        assert.equal(ownerEndpointProbe.servicesMineStatus, 403, "Staff must get 403 on /services/mine");
        assert.equal(ownerEndpointProbe.providersMeStatus, 403, "Staff must get 403 on /providers/me");

        // Operate on /staff/bookings: complete the CONFIRMED booking so S07 can review it
        await gotoReady(page, `${webOrigin}/staff/bookings`);

        const staffRow = page.locator("tr", { hasText: `#${createdBookingId}` }).first();
        if ((await staffRow.count()) > 0) {
          await staffRow.getByRole("button").first().click();
        } else {
          await page.locator("tr", { hasText: "Bánh Mì E2E" }).first().getByRole("button").first().click();
        }
        await page.waitForSelector("dialog[open]", { timeout: 8_000 });
        await page.locator("dialog[open]").getByRole("button", { name: /Đánh dấu hoàn thành/i }).click();
        const confirmBtn = page.locator('dialog[open] form button[type="submit"]').first();
        await confirmBtn.waitFor({ state: "visible", timeout: 8_000 });
        const [completeResp] = await Promise.all([
          page.waitForResponse(
            (r) =>
              r.url().includes(`/api/bff/bookings/provider/${createdBookingId}/complete`) &&
              r.request().method() === "POST",
            { timeout: 15_000 },
          ),
          confirmBtn.click(),
        ]);
        assert.equal(completeResp.status(), 201, `Staff complete failed: ${completeResp.status()}`);
        const completedBody = await completeResp.json();
        assert.equal(completedBody.status, "COMPLETED");

        await page.waitForTimeout(350);
        assert.equal(tel.pageErrors.length, 0, `pageErrors: ${tel.pageErrors}`);

        const shot = await maybeShot(
          page,
          opts.screenshotsDir,
          "s05-staff-complete-booking.png",
          summary.screenshots,
        );
        return {
          bookingId: createdBookingId,
          ownerServicesStatus: ownerEndpointProbe.servicesMineStatus,
          ownerProfileStatus: ownerEndpointProbe.providersMeStatus,
          staffCompletedStatus: completedBody.status,
          screenshot: shot ? path.basename(shot) : null,
        };
      } finally {
        await ctx.close();
      }
    });

    // =========================================================================
    // S06: Cross-Role Live Notification Inbox & Preferences (FE-034A + FE-054)
    // =========================================================================
    await runScenario("S06", "Cross-Role Live Notification Inbox & Preferences", async () => {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
        permissions: ["notifications"],
      });
      await setupTurnstileStub(ctx);
      try {
        const page = await ctx.newPage();
        const tel = await attachTelemetry(page);

        const custAuth = await loginViaBff(
          page,
          webOrigin,
          "lan.customer@pawflow.test",
          DEMO_PASSWORD,
          `e2e-s06-notif-${runSuffix}`,
        );
        const cdp = await ctx.newCDPSession(page);
        const { targetInfo } = await cdp.send("Target.getTargetInfo");
        await cdp.send("Browser.setPermission", {
          permission: { name: "notifications" },
          setting: "granted",
          origin: webOrigin,
          browserContextId: targetInfo.browserContextId,
        });

        // Verify bell badge on /discover shows unread notifications from S04/S05
        await gotoReady(page, `${webOrigin}/discover`);
        const bellLink = page.locator('[data-testid="discovery-notifications-link"]');
        await bellLink.waitFor({ state: "visible", timeout: 8_000 });

        await gotoReady(page, `${webOrigin}/notifications`);
        const listRes = await page.evaluate(async (generation) => {
          const r = await fetch("/api/bff/notifications?page=1&limit=20&status=unread", {
            headers: { "x-bff-generation": generation },
          });
          return { status: r.status, body: await r.json() };
        }, custAuth.generation);
        assert.equal(listRes.status, 200);
        assert.ok(
          Array.isArray(listRes.body.items) && listRes.body.items.length > 0,
          "Customer should have unread live notifications after booking confirm/complete",
        );

        // Mark first unread notification read via BFF
        const firstNotifId = String(listRes.body.items[0].id);
        const markReadRes = await page.evaluate(
          async ({ generation, id }) => {
            const r = await fetch(`/api/bff/notifications/${id}/read`, {
              method: "PATCH",
              headers: { "x-bff-generation": generation },
            });
            return { status: r.status, body: await r.json() };
          },
          { generation: custAuth.generation, id: firstNotifId },
        );
        assert.equal(markReadRes.status, 200);
        assert.ok(markReadRes.body.isRead === true || markReadRes.body.readAt !== null);

        // Toggle push preference ON then OFF via live UI switch (PATCH /api/bff/notification-preferences)
        const prefSwitch = page.locator('[data-testid="push-preference-switch"]');
        await prefSwitch.waitFor({ state: "visible", timeout: 10_000 });

        const [patchOnResp] = await Promise.all([
          page.waitForResponse(
            (r) =>
              r.url().includes("/api/bff/notification-preferences") &&
              r.request().method() === "PATCH",
            { timeout: 15_000 },
          ),
          prefSwitch.click(),
        ]);
        assert.equal(patchOnResp.status(), 200, "PATCH pushEnabled=true failed");
        const onJson = await patchOnResp.json();
        await page.waitForTimeout(300);

        const [patchOffResp] = await Promise.all([
          page.waitForResponse(
            (r) =>
              r.url().includes("/api/bff/notification-preferences") &&
              r.request().method() === "PATCH",
            { timeout: 15_000 },
          ),
          prefSwitch.click(),
        ]);
        assert.equal(patchOffResp.status(), 200, "PATCH pushEnabled=false failed");
        const offJson = await patchOffResp.json();
        assert.notEqual(onJson.pushEnabled, offJson.pushEnabled, "Push preference did not toggle");

        await page.waitForTimeout(250);
        assert.equal(tel.consoleErrors.length, 0, `consoleErrors: ${tel.consoleErrors}`);
        assert.equal(tel.pageErrors.length, 0, `pageErrors: ${tel.pageErrors}`);

        const shot = await maybeShot(
          page,
          opts.screenshotsDir,
          "s06-notifications-preferences.png",
          summary.screenshots,
        );
        return {
          unreadBeforeMark: listRes.body.items.length,
          markedNotificationId: firstNotifId,
          toggledPreferences: [onJson.pushEnabled, offJson.pushEnabled],
          screenshot: shot ? path.basename(shot) : null,
        };
      } finally {
        await ctx.close();
      }
    });

    // =========================================================================
    // S07: Customer Review & Complaint + Data Minimization (FE-034B)
    // =========================================================================
    await runScenario("S07", "Customer Review & Complaint + BFF Data-Minimization", async () => {
      // Part A: Customer submits Review & Complaint and asserts stripped internal fields
      const custCtx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      await setupTurnstileStub(custCtx);
      const reviewComment = `Dịch vụ tuyệt vời cho bé Bánh Mì E2E (${runSuffix}).`;
      const complaintReason = `Cần kiểm tra lại thời gian chờ nhận bé (${runSuffix}).`;
      let dataMinimization;

      try {
        const page = await custCtx.newPage();
        const tel = await attachTelemetry(page);

        const custAuth = await loginViaBff(
          page,
          webOrigin,
          "lan.customer@pawflow.test",
          DEMO_PASSWORD,
          `e2e-s07-cust-${runSuffix}`,
        );

        await gotoReady(page, `${webOrigin}/bookings/${createdBookingId}`);

        // Submit Review & Complaint through live BFF and inspect JSON for data minimization
        const feedbackRes = await page.evaluate(
          async ({ generation, bookingId, comment, reason }) => {
            const postReview = await fetch(`/api/bff/bookings/${bookingId}/reviews`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-bff-generation": generation,
              },
              body: JSON.stringify({ rating: 5, comment }),
            });
            const postReviewJson = await postReview.json();

            const mineReviews = await fetch("/api/bff/reviews/mine", {
              headers: { "x-bff-generation": generation },
            });
            const mineReviewsJson = await mineReviews.json();

            const postComplaint = await fetch(`/api/bff/bookings/${bookingId}/complaints`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-bff-generation": generation,
              },
              body: JSON.stringify({ reason }),
            });
            const postComplaintJson = await postComplaint.json();

            const mineComplaints = await fetch("/api/bff/complaints/mine", {
              headers: { "x-bff-generation": generation },
            });
            const mineComplaintsJson = await mineComplaints.json();

            return {
              postReviewStatus: postReview.status,
              postReviewJson,
              mineReviewsStatus: mineReviews.status,
              mineReviewsJson,
              postComplaintStatus: postComplaint.status,
              postComplaintJson,
              mineComplaintsStatus: mineComplaints.status,
              mineComplaintsJson,
            };
          },
          {
            generation: custAuth.generation,
            bookingId: createdBookingId,
            comment: reviewComment,
            reason: complaintReason,
          },
        );

        assert.equal(feedbackRes.postReviewStatus, 201, "POST review must return 201");
        assert.equal(feedbackRes.postComplaintStatus, 201, "POST complaint must return 201");
        createdReviewId = String(feedbackRes.postReviewJson.id);
        createdComplaintId = String(feedbackRes.postComplaintJson.id);

        const matchedReview = feedbackRes.mineReviewsJson.find(
          (r) => String(r.id) === createdReviewId,
        );
        const matchedComplaint = feedbackRes.mineComplaintsJson.find(
          (c) => String(c.id) === createdComplaintId,
        );
        assert.ok(matchedReview, "Created review not returned in /reviews/mine");
        assert.ok(matchedComplaint, "Created complaint not returned in /complaints/mine");

        dataMinimization = {
          postReviewHasRespondedBy: "respondedBy" in feedbackRes.postReviewJson,
          mineReviewHasRespondedBy: "respondedBy" in matchedReview,
          postComplaintHasCreatedBy: "createdBy" in feedbackRes.postComplaintJson,
          postComplaintHasResolvedBy: "resolvedBy" in feedbackRes.postComplaintJson,
          mineComplaintHasCreatedBy: "createdBy" in matchedComplaint,
          mineComplaintHasResolvedBy: "resolvedBy" in matchedComplaint,
        };
        assert.equal(dataMinimization.postReviewHasRespondedBy, false);
        assert.equal(dataMinimization.mineReviewHasRespondedBy, false);
        assert.equal(dataMinimization.postComplaintHasCreatedBy, false);
        assert.equal(dataMinimization.postComplaintHasResolvedBy, false);
        assert.equal(dataMinimization.mineComplaintHasCreatedBy, false);
        assert.equal(dataMinimization.mineComplaintHasResolvedBy, false);

        // Reload booking detail to confirm both review & complaint render live on UI
        await gotoReady(page, `${webOrigin}/bookings/${createdBookingId}`);
        const pageText = await page.locator("body").innerText();
        assert.ok(pageText.includes(reviewComment), "Review comment not visible on booking detail");
        assert.ok(pageText.includes(complaintReason), "Complaint reason not visible on booking detail");
        assert.equal(tel.pageErrors.length, 0);
      } finally {
        await custCtx.close();
      }

      // Part B: Provider Owner sees the review live on /dashboard/reviews
      const provCtx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      await setupTurnstileStub(provCtx);
      try {
        const provPage = await provCtx.newPage();
        const provTel = await attachTelemetry(provPage);
        await loginViaBff(
          provPage,
          webOrigin,
          "khoa.owner@pawflow.test",
          DEMO_PASSWORD,
          `e2e-s07-prov-${runSuffix}`,
        );
        await gotoReady(provPage, `${webOrigin}/dashboard/reviews`);
        const reviewsPageText = await provPage.locator("body").innerText();
        assert.ok(
          reviewsPageText.includes(reviewComment),
          "Provider /dashboard/reviews did not show newly submitted customer review",
        );
        assert.equal(provTel.consoleErrors.length, 0);
        assert.equal(provTel.pageErrors.length, 0);

        const shot = await maybeShot(
          provPage,
          opts.screenshotsDir,
          "s07-provider-reviews-live.png",
          summary.screenshots,
        );
        return {
          reviewId: createdReviewId,
          complaintId: createdComplaintId,
          dataMinimization,
          providerSeesReviewLive: true,
          screenshot: shot ? path.basename(shot) : null,
        };
      } finally {
        await provCtx.close();
      }
    });

    // =========================================================================
    // S08: Admin Governance, Complaint Moderation & Correlation-ID Audit
    // =========================================================================
    await runScenario("S08", "Admin Governance, Complaint Moderation & Correlation-ID Audit", async () => {
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      await setupTurnstileStub(ctx);
      try {
        const page = await ctx.newPage();
        const tel = await attachTelemetry(page);

        const adminAuth = await loginViaBff(
          page,
          webOrigin,
          "admin@pawflow.test",
          DEMO_PASSWORD,
          `e2e-s08-admin-${runSuffix}`,
        );
        assert.equal(adminAuth.user.role, "ADMIN");

        const auditCorrelationId = `e2e-cum10-audit-${runSuffix}`;

        // Moderate complaint OPEN -> IN_REVIEW -> RESOLVED via live BFF with explicit correlation ID
        const modRes = await page.evaluate(
          async ({ generation, complaintId, cid }) => {
            const reviewResp = await fetch(`/api/bff/admin/complaints/${complaintId}/review`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "x-bff-generation": generation,
                "X-Correlation-Id": cid,
              },
              body: JSON.stringify({ adminNote: "Đã tiếp nhận xác minh E2E." }),
            });
            const reviewJson = await reviewResp.json();

            const resolveResp = await fetch(`/api/bff/admin/complaints/${complaintId}/resolve`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "x-bff-generation": generation,
                "X-Correlation-Id": cid,
              },
              body: JSON.stringify({ adminNote: "Đã giải quyết và phản hồi khách hàng." }),
            });
            const resolveJson = await resolveResp.json();
            return {
              reviewStatus: reviewResp.status,
              reviewJson,
              resolveStatus: resolveResp.status,
              resolveJson,
              echoedCorrelationId: resolveResp.headers.get("x-correlation-id"),
              echoedRequestId: resolveResp.headers.get("x-request-id"),
            };
          },
          {
            generation: adminAuth.generation,
            complaintId: createdComplaintId,
            cid: auditCorrelationId,
          },
        );

        assert.equal(modRes.reviewStatus, 200);
        assert.equal(modRes.reviewJson.status, "IN_REVIEW");
        assert.equal(modRes.resolveStatus, 200);
        assert.equal(modRes.resolveJson.status, "RESOLVED");
        assert.equal(modRes.echoedCorrelationId, auditCorrelationId);
        assert.equal(modRes.echoedRequestId, auditCorrelationId);
        assert.ok("createdBy" in modRes.resolveJson, "Admin complaint must retain createdBy");
        assert.ok("resolvedBy" in modRes.resolveJson, "Admin complaint must retain resolvedBy");

        // Verify correlation ID bridge recorded in PG16 admin_activity_logs
        let pgAuditMatchedCount = null;
        if (apiPgClient) {
          const auditRows = await apiPgClient.query(
            `SELECT id, action, target_type, target_id, metadata->>'requestId' AS request_id
               FROM admin_activity_logs
              WHERE metadata->>'requestId' = $1
              ORDER BY id ASC`,
            [auditCorrelationId],
          );
          pgAuditMatchedCount = auditRows.rows.length;
          assert.ok(
            pgAuditMatchedCount >= 2,
            `Expected >=2 admin_activity_logs rows with requestId=${auditCorrelationId}, got ${pgAuditMatchedCount}`,
          );
        }

        // Open /admin/complaints UI and confirm RESOLVED status renders live
        await gotoReady(page, `${webOrigin}/admin/complaints`);
        const complaintsText = await page.locator("body").innerText();
        assert.ok(
          complaintsText.includes("Đã giải quyết"),
          "Admin complaints screen missing resolved complaint status",
        );

        assert.equal(tel.consoleErrors.length, 0, `consoleErrors: ${tel.consoleErrors}`);
        assert.equal(tel.pageErrors.length, 0, `pageErrors: ${tel.pageErrors}`);

        const shot = await maybeShot(
          page,
          opts.screenshotsDir,
          "s08-admin-complaints-governance.png",
          summary.screenshots,
        );
        return {
          complaintId: createdComplaintId,
          finalComplaintStatus: modRes.resolveJson.status,
          correlationId: auditCorrelationId,
          echoedHeaderMatched:
            modRes.echoedCorrelationId === auditCorrelationId &&
            modRes.echoedRequestId === auditCorrelationId,
          pgAdminActivityLogMatches: pgAuditMatchedCount,
          screenshot: shot ? path.basename(shot) : null,
        };
      } finally {
        await ctx.close();
      }
    });

    // =========================================================================
    // S09: Negative RBAC, Session Isolation (No Refresh on 403) & Logout Cleanup
    // =========================================================================
    await runScenario("S09", "Negative RBAC, No-Refresh-on-403 & Logout Cleanup", async () => {
      // Part A: CUSTOMER blocked on /dashboard, /staff, /admin + Logout cleanup
      const custCtx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      await setupTurnstileStub(custCtx);
      const blockedRoutes = {};
      let logoutRedirectUrl = "";
      let bffSessionsActiveAfterLogout = null;

      try {
        const page = await custCtx.newPage();
        const tel = await attachTelemetry(page);

        const custAuth = await loginViaBff(
          page,
          webOrigin,
          "lan.customer@pawflow.test",
          DEMO_PASSWORD,
          `e2e-s09-cust-${runSuffix}`,
        );

        for (const forbiddenPath of ["/dashboard", "/staff/bookings", "/admin"]) {
          await gotoReady(page, `${webOrigin}${forbiddenPath}`);
          const text = await page.locator("body").innerText();
          const blocked = /không có quyền|truy cập bị từ chối|403|về trang/i.test(text);
          assert.ok(blocked, `CUSTOMER was not blocked on ${forbiddenPath}`);
          blockedRoutes[forbiddenPath] = blocked;
        }

        // Capture screenshot of customer forbidden guard on /admin
        const shot = await maybeShot(
          page,
          opts.screenshotsDir,
          "s09-negative-rbac-logout.png",
          summary.screenshots,
        );

        // Logout via BFF and verify session cookie removed & protected route redirects to /login
        const logoutRes = await page.evaluate(async (generation) => {
          const r = await fetch("/api/bff/auth/logout", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-bff-generation": generation,
            },
            body: "{}",
          });
          return { status: r.status, body: await r.json() };
        }, custAuth.generation);
        assert.equal(logoutRes.status, 200);
        assert.equal(logoutRes.body.revoked, true);

        const cookiesAfter = await custCtx.cookies(webOrigin);
        const remainingSessionCookie = cookiesAfter.find(
          (c) => (c.name === "__Host-pawflow-session" || c.name === "pawflow-session") && c.value,
        );
        assert.equal(remainingSessionCookie, undefined, "Session cookie not cleared on logout");

        if (bffPgClient) {
          const rows = await bffPgClient.query(
            `SELECT state, (tokens IS NULL) AS tokens_cleared
               FROM pawflow_bff.sessions
              WHERE generation = $1`,
            [String(custAuth.generation)],
          );
          assert.equal(rows.rows.length, 1, "Logged-out BFF session row not found");
          assert.equal(rows.rows[0].state, "revoked", "Logged-out BFF session not revoked");
          assert.equal(rows.rows[0].tokens_cleared, true, "Logged-out BFF session tokens not wiped");
          bffSessionsActiveAfterLogout = 0;
        }

        // Navigating to protected /bookings must redirect cleanly to /login with zero stale leak
        await gotoReady(page, `${webOrigin}/bookings`);
        logoutRedirectUrl = page.url();
        assert.ok(logoutRedirectUrl.includes("/login"), `Expected /login redirect after logout, got ${logoutRedirectUrl}`);
        assert.equal(tel.pageErrors.length, 0);

        // Part B: PROVIDER_STAFF calling ADMIN API gets 403 and does NOT trigger /auth/refresh or lose session
        const staffCtx = await browser.newContext({
          ignoreHTTPSErrors: true,
          viewport: { width: 1440, height: 900 },
        });
        await setupTurnstileStub(staffCtx);
        try {
          const staffPage = await staffCtx.newPage();
          const staffAuth = await loginViaBff(
            staffPage,
            webOrigin,
            "ha.staff@pawflow.test",
            DEMO_PASSWORD,
            `e2e-s09-staff-${runSuffix}`,
          );
          const apiLogLenBefore = apiLogChunks.length;
          const staffProbe = await staffPage.evaluate(async (generation) => {
            const adminRes = await fetch("/api/bff/admin/statistics", {
              headers: { "x-bff-generation": generation },
            });
            const afterRes = await fetch("/api/bff/bookings/provider", {
              headers: { "x-bff-generation": generation },
            });
            return {
              adminStatus: adminRes.status,
              sessionStillValidStatus: afterRes.status,
            };
          }, staffAuth.generation);
          assert.equal(staffProbe.adminStatus, 403, "Staff calling /admin/statistics must get 403");
          assert.equal(
            staffProbe.sessionStillValidStatus,
            200,
            "403 must not revoke valid session",
          );
          const recentApiLogs = apiLogChunks.slice(apiLogLenBefore).join("");
          assert.ok(
            !recentApiLogs.includes("/auth/refresh"),
            "403 response unexpectedly triggered /auth/refresh",
          );

          return {
            customerBlockedRoutes: blockedRoutes,
            staffAdminApiStatus: staffProbe.adminStatus,
            staffSessionRetainedAfter403: staffProbe.sessionStillValidStatus === 200,
            refreshTriggeredOn403: false,
            logoutRevoked: logoutRes.body.revoked,
            bffActiveSessionsAfterLogout: bffSessionsActiveAfterLogout,
            postLogoutProtectedRedirect: logoutRedirectUrl,
            screenshot: shot ? path.basename(shot) : null,
          };
        } finally {
          await staffCtx.close();
        }
      } finally {
        await custCtx.close();
      }
    });

    summary.status = "PASS";
    log("ALL 9 E2E SCENARIOS (S01..S09) PASSED!");
  } catch (err) {
    summary.status = "FAIL";
    summary.error = err instanceof Error ? err.stack || err.message : String(err);
    log(`E2E SUITE FAILED: ${summary.error}`);
    process.exitCode = 1;
  } finally {
    summary.finishedAt = new Date().toISOString();

    if (browser) await browser.close().catch(() => {});
    if (apiPgClient) await apiPgClient.end().catch(() => {});
    if (bffPgClient) await bffPgClient.end().catch(() => {});

    if (apiTlsProxy) {
      await new Promise((r) => apiTlsProxy.close(r));
    }
    if (webTlsProxy) {
      await new Promise((r) => webTlsProxy.close(r));
    }
    await stopProcess(webProc);
    await stopProcess(apiProc);

    if (containerName) {
      log(`Removing ephemeral PG16 container ${containerName}`);
      try {
        execFileSync("docker", ["rm", "-f", containerName], { stdio: "pipe" });
      } catch {
        /* container already stopped/removed */
      }
    }
    if (tmpWorkDir) {
      fs.rmSync(tmpWorkDir, { recursive: true, force: true });
    }

    if (opts.runtimeDir) {
      fs.writeFileSync(
        path.join(opts.runtimeDir, "be-api.log"),
        sanitizeLogText(apiLogChunks.join("")),
      );
      fs.writeFileSync(
        path.join(opts.runtimeDir, "fe-web.log"),
        sanitizeLogText(webLogChunks.join("")),
      );
      fs.writeFileSync(
        path.join(opts.runtimeDir, "e2e-runner.log"),
        logs.join("\n") + "\n",
      );
    }
    if (opts.outputJson) {
      fs.writeFileSync(opts.outputJson, JSON.stringify(summary, null, 2) + "\n");
    }
  }
}

await main();
