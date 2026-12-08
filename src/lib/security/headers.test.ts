import test from "node:test";
import assert from "node:assert/strict";
import {
  API_SECURITY_CSP,
  buildApiSecurityHeaders,
  buildDocumentCsp,
  buildDocumentSecurityHeaders,
  buildServiceWorkerSecurityHeaders,
  extractApiOrigin,
  generateCspNonce,
  HSTS_HEADER_VALUE,
  isHttpsRequest,
  PERMISSIONS_POLICY,
  SW_SECURITY_CSP,
} from "./headers";

test("generateCspNonce emits unique base64 cryptographic nonces per call", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 32; i += 1) {
    const nonce = generateCspNonce();
    assert.ok(nonce.length >= 22);
    assert.match(nonce, /^[A-Za-z0-9+/=]+$/);
    assert.equal(seen.has(nonce), false, "nonce must not repeat");
    seen.add(nonce);
  }
});

test("extractApiOrigin accepts valid HTTP(S) URLs and rejects invalid or credentialed values", () => {
  assert.equal(
    extractApiOrigin("https://api.pawflow.example/api/v1"),
    "https://api.pawflow.example",
  );
  assert.equal(
    extractApiOrigin("http://localhost:8000/api"),
    "http://localhost:8000",
  );
  assert.equal(extractApiOrigin("https://user:pass@api.example/api"), null);
  assert.equal(extractApiOrigin("ftp://api.example/api"), null);
  assert.equal(extractApiOrigin("not-a-url"), null);
  assert.equal(extractApiOrigin(""), null);
  assert.equal(extractApiOrigin(null), null);
});

test("buildDocumentCsp enforces strict production nonce policy without unsafe-inline, unsafe-eval, or strict-dynamic", () => {
  const nonce = "dGVzdC1ub25jZS0xMjM0";
  const prodHttpsCsp = buildDocumentCsp({
    nonce,
    isProd: true,
    isHttps: true,
    apiUrl: "https://api.pawflow.test/api",
  });

  assert.ok(
    prodHttpsCsp.includes(
      `script-src 'self' 'nonce-${nonce}' https://challenges.cloudflare.com`,
    ),
  );
  assert.equal(prodHttpsCsp.includes("'unsafe-eval'"), false);
  assert.equal(prodHttpsCsp.includes("'strict-dynamic'"), false);
  assert.ok(prodHttpsCsp.includes("style-src 'self' 'unsafe-inline'"));
  assert.ok(prodHttpsCsp.includes("img-src 'self' data: blob:"));
  assert.ok(prodHttpsCsp.includes("font-src 'self' data:"));
  assert.ok(
    prodHttpsCsp.includes(
      "connect-src 'self' https://api.pawflow.test https://firebaseinstallations.googleapis.com https://fcmregistrations.googleapis.com https://challenges.cloudflare.com",
    ),
  );
  assert.ok(prodHttpsCsp.includes("frame-src https://challenges.cloudflare.com"));
  assert.ok(prodHttpsCsp.includes("worker-src 'self'"));
  assert.ok(prodHttpsCsp.includes("object-src 'none'"));
  assert.ok(prodHttpsCsp.includes("base-uri 'self'"));
  assert.ok(prodHttpsCsp.includes("form-action 'self'"));
  assert.ok(prodHttpsCsp.includes("frame-ancestors 'none'"));
  assert.ok(prodHttpsCsp.includes("upgrade-insecure-requests"));

  // Production over plain HTTP localhost omits upgrade-insecure-requests so local HTTP stays unbroken
  const prodHttpCsp = buildDocumentCsp({
    nonce,
    isProd: true,
    isHttps: false,
    apiUrl: "http://localhost:8000/api",
  });
  assert.equal(prodHttpCsp.includes("upgrade-insecure-requests"), false);
  assert.ok(prodHttpCsp.includes("http://localhost:8000"));
  assert.equal(prodHttpCsp.includes("'unsafe-eval'"), false);

  // Development includes 'unsafe-eval' for Next.js dev runtime only
  const devCsp = buildDocumentCsp({
    nonce,
    isProd: false,
    isHttps: false,
    apiUrl: "http://localhost:8000/api",
  });
  assert.ok(devCsp.includes("'unsafe-eval'"));
  assert.equal(devCsp.includes("upgrade-insecure-requests"), false);
});

test("buildDocumentSecurityHeaders gates HSTS strictly to production HTTPS", () => {
  const prodHttps = buildDocumentSecurityHeaders({
    nonce: "bm9uY2Ux",
    isProd: true,
    isHttps: true,
    apiUrl: "https://api.pawflow.test/api",
  });
  assert.equal(prodHttps["Strict-Transport-Security"], HSTS_HEADER_VALUE);
  assert.equal(prodHttps["X-Content-Type-Options"], "nosniff");
  assert.equal(prodHttps["X-Frame-Options"], "DENY");
  assert.equal(
    prodHttps["Referrer-Policy"],
    "strict-origin-when-cross-origin",
  );
  assert.equal(prodHttps["Permissions-Policy"], PERMISSIONS_POLICY);
  assert.equal(prodHttps["Cross-Origin-Opener-Policy"], "same-origin");

  const prodHttp = buildDocumentSecurityHeaders({
    nonce: "bm9uY2Uy",
    isProd: true,
    isHttps: false,
  });
  assert.equal(prodHttp["Strict-Transport-Security"], undefined);

  const devHttps = buildDocumentSecurityHeaders({
    nonce: "bm9uY2Uz",
    isProd: false,
    isHttps: true,
  });
  assert.equal(devHttps["Strict-Transport-Security"], undefined);
});

test("isHttpsRequest never trusts spoofed X-Forwarded-Proto unless proxy headers are opted in", () => {
  const spoofedHeaders = new Headers({ "x-forwarded-proto": "https" });
  assert.equal(
    isHttpsRequest(
      { url: "http://localhost:3000/discover", headers: spoofedHeaders },
      { appOrigin: "http://localhost:3000", trustProxyHeaders: false },
    ),
    false,
  );
  assert.equal(
    isHttpsRequest(
      { url: "http://localhost:3000/discover", headers: spoofedHeaders },
      { appOrigin: "http://localhost:3000", trustProxyHeaders: true },
    ),
    true,
  );
  assert.equal(
    isHttpsRequest(
      { url: "https://localhost:3000/discover" },
      { appOrigin: "", trustProxyHeaders: false },
    ),
    true,
  );
});

test("API and Service Worker security headers enforce strict isolation defaults", () => {
  const apiHeaders = buildApiSecurityHeaders();
  assert.equal(apiHeaders["Content-Security-Policy"], API_SECURITY_CSP);
  assert.equal(apiHeaders["X-Content-Type-Options"], "nosniff");
  assert.equal(apiHeaders["X-Frame-Options"], "DENY");
  assert.equal(apiHeaders["Referrer-Policy"], "no-referrer");
  assert.equal(apiHeaders["Cross-Origin-Opener-Policy"], "same-origin");

  const swHeaders = buildServiceWorkerSecurityHeaders();
  assert.equal(swHeaders["Cache-Control"], "no-cache, no-store, must-revalidate");
  assert.equal(swHeaders["Content-Security-Policy"], SW_SECURITY_CSP);
  assert.equal(swHeaders["X-Content-Type-Options"], "nosniff");
});
