import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptSession,
  apiMessage,
  bffRequest,
  clearClient,
  privateCache,
  snapshot,
} from "./client";
import { ApiError } from "../../lib/api/errors";
import type { SessionView } from "./model";
const view = (id: string): SessionView => ({
  generation: `generation-${id}`,
  user: {
    id,
    role: "CUSTOMER",
    status: "ACTIVE",
    email: "qa@example.test",
    fullName: "QA",
    phone: null,
    emailVerified: false,
  },
});
test("client drops late private response and cache after account switch; no mutation replay", async () => {
  const oldFetch = globalThis.fetch,
    oldWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin: "https://app.example" } },
  });
  let release: (response: Response) => void = () => {},
    calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Promise<Response>((resolve) => {
      release = resolve;
    });
  };
  try {
    acceptSession(view("1"));
    const ticket = privateCache.ticket(["account"]);
    privateCache.write(ticket, { private: "old" }, 30000);
    const pending = bffRequest("/users/me", {
      method: "PATCH",
      body: { fullName: "New" },
    });
    await Promise.resolve();
    acceptSession(view("2"));
    release(Response.json({ id: "1" }));
    await assert.rejects(
      pending,
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
    assert.equal(calls, 1);
    assert.equal(privateCache.read(["account"]), undefined);
    assert.equal(snapshot().session?.user?.id, "2");
    const epoch = snapshot().epoch;
    acceptSession(view("2"));
    assert.equal(
      snapshot().epoch,
      epoch,
      "same identity bootstrap preserves draft mount",
    );
  } finally {
    globalThis.fetch = oldFetch;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: oldWindow,
    });
    clearClient();
  }
});

test("uncertain logout fences bootstrap and persists a non-credential retry marker", async () => {
  const { logout, bootstrap, hasPendingLogout, connectSessionEvents } =
    await import("./client");
  const oldFetch = globalThis.fetch,
    oldWindow = globalThis.window;
  const values = new Map<string, string>(),
    reads: string[] = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "https://app.example" },
      localStorage: {
        getItem: (key: string) => {
          reads.push(key);
          return values.get(key) ?? null;
        },
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
      sessionStorage: { removeItem: () => {} },
    },
  });
  let disconnect = connectSessionEvents(),
    calls = 0;
  try {
    acceptSession(view("3"));
    globalThis.fetch = async () => {
      calls++;
      throw new Error("offline");
    };
    await assert.rejects(logout());
    assert.equal(snapshot().status, "error");
    assert(hasPendingLogout());
    await bootstrap();
    assert.equal(calls, 1, "no automatic retry or old-session bootstrap");
    disconnect();
    disconnect = connectSessionEvents();
    await bootstrap();
    assert.equal(calls, 1);
    assert(
      reads.every((key) => key === "pawflow.pending-logout"),
      "legacy token is not read",
    );
    globalThis.fetch = async () => {
      calls++;
      return Response.json({ revoked: true });
    };
    assert.equal(await logout(), true);
    assert.equal(calls, 2);
    assert.equal(values.size, 0);
    assert(!hasPendingLogout());
    acceptSession(view("4"));
    globalThis.fetch = async () =>
      Response.json({ code: "SESSION_ENDED" }, { status: 401 });
    assert.equal(
      await logout(),
      false,
      "an already-ended BFF does not prove backend revocation",
    );
    assert(!hasPendingLogout());
  } finally {
    disconnect();
    globalThis.fetch = oldFetch;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: oldWindow,
    });
    clearClient();
  }
});

test("backend role change invalidates the private scope even with the same user and generation", () => {
  const customer = view("9");
  acceptSession(customer);
  const epoch = snapshot().epoch;
  privateCache.write(
    privateCache.ticket(["private"]),
    { value: "customer" },
    30000,
  );
  acceptSession({
    ...customer,
    user: { ...customer.user!, role: "PROVIDER_OWNER" },
  });
  assert(snapshot().epoch > epoch);
  assert.equal(privateCache.read(["private"]), undefined);
  clearClient();
});

test("a new identity epoch supersedes a pending bootstrap instead of waiting forever", async () => {
  const { bootstrap } = await import("./client");
  const oldFetch = globalThis.fetch,
    oldWindow = globalThis.window,
    descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin: "https://app.example" } },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {},
  });
  const releases: ((response: Response) => void)[] = [];
  globalThis.fetch = async () =>
    new Promise<Response>((resolve) => releases.push(resolve));
  try {
    clearClient("pending");
    const first = bootstrap();
    await Promise.resolve();
    clearClient("pending");
    const second = bootstrap();
    await Promise.resolve();
    assert.equal(releases.length, 2);
    releases[0](Response.json(view("1")));
    await first;
    assert.equal(snapshot().status, "pending");
    releases[1](Response.json(view("2")));
    await second;
    assert.equal(snapshot().session?.user?.id, "2");
  } finally {
    globalThis.fetch = oldFetch;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: oldWindow,
    });
    if (descriptor) Object.defineProperty(globalThis, "navigator", descriptor);
    clearClient();
  }
});

test("transient revalidation keeps the draft epoch hidden until verification; 401 discards it", async () => {
  const { bootstrap } = await import("./client");
  const oldFetch = globalThis.fetch, oldWindow = globalThis.window;
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "https://app.example" } } });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  try {
    acceptSession(view("12"));
    const epoch = snapshot().epoch;
    globalThis.fetch = async () => { throw new Error("offline"); };
    await bootstrap();
    assert.equal(snapshot().status, "error");
    assert.equal(snapshot().epoch, epoch);
    globalThis.fetch = async () => Response.json(view("12"));
    await bootstrap();
    assert.equal(snapshot().status, "authenticated");
    assert.equal(snapshot().epoch, epoch);
    globalThis.fetch = async () => Response.json({}, { status: 401 });
    await bootstrap();
    assert.equal(snapshot().session, null);
    assert(snapshot().epoch > epoch);
  } finally {
    globalThis.fetch = oldFetch;
    Object.defineProperty(globalThis, "window", { configurable: true, value: oldWindow });
    if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    clearClient();
  }
});

test("manualLogout flag is set on explicit logout and cleared by 401, acceptSession, or consumeManualLogout", async () => {
  const { logout, isManualLogout, consumeManualLogout } = await import(
    "./client"
  );
  const oldFetch = globalThis.fetch;
  const oldWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "https://app.example" },
      localStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      sessionStorage: { removeItem: () => {} },
    },
  });
  try {
    acceptSession(view("21"));
    assert.equal(isManualLogout(), false);

    // Explicit logout sets manualLogout=true
    globalThis.fetch = async () => Response.json({ revoked: true });
    await logout();
    assert.equal(snapshot().status, "anonymous");
    assert.equal(isManualLogout(), true);

    // Consuming clears the flag immediately
    consumeManualLogout();
    assert.equal(isManualLogout(), false);

    // Explicit clearClient({ manualLogout: true }) sets flag, while bare clearClient() resets it to false
    clearClient("anonymous", { manualLogout: true });
    assert.equal(isManualLogout(), true);
    clearClient();
    assert.equal(isManualLogout(), false);

    // Mid-session 401 clears client with manualLogout=false (never treated as explicit logout)
    clearClient("anonymous", { manualLogout: true });
    assert.equal(isManualLogout(), true);
    acceptSession(view("22"));
    assert.equal(isManualLogout(), false);
    globalThis.fetch = async () =>
      Response.json({ code: "SESSION_ENDED" }, { status: 401 });
    await assert.rejects(bffRequest("/users/me"));
    assert.equal(snapshot().status, "anonymous");
    assert.equal(isManualLogout(), false);
  } finally {
    globalThis.fetch = oldFetch;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: oldWindow,
    });
    clearClient();
  }
});

test("Firefox LSNG race: logout-cleared BroadcastChannel clears session and bootstraps unauthenticated even while localStorage still returns stale logout marker", async () => {
  const { logout, hasPendingLogout, connectSessionEvents } = await import(
    "./client"
  );
  const oldFetch = globalThis.fetch;
  const oldWindow = globalThis.window;
  const oldBroadcastChannel = globalThis.BroadcastChannel;
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator",
  );

  const postedMessages: unknown[] = [];
  const channels: MockBroadcastChannel[] = [];

  class MockBroadcastChannel {
    name: string;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor(name: string) {
      this.name = name;
      channels.push(this);
    }
    postMessage(msg: unknown) {
      postedMessages.push(msg);
    }
    close() {
      const idx = channels.indexOf(this);
      if (idx !== -1) channels.splice(idx, 1);
    }
  }

  const storageListeners = new Set<(event: StorageEvent) => void>();
  let staleMarker: string | null = null;
  let bootstrapCalls = 0;

  Object.defineProperty(globalThis, "BroadcastChannel", {
    configurable: true,
    value: MockBroadcastChannel,
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {},
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "https://app.example" },
      localStorage: {
        getItem: (key: string) =>
          key === "pawflow.pending-logout" ? staleMarker : null,
        setItem: (key: string, value: string) => {
          if (key === "pawflow.pending-logout") staleMarker = value;
        },
        removeItem: (key: string) => {
          if (key === "pawflow.pending-logout") staleMarker = null;
        },
      },
      sessionStorage: { removeItem: () => {} },
      addEventListener: (
        type: string,
        fn: (event: StorageEvent) => void,
      ) => {
        if (type === "storage") storageListeners.add(fn);
      },
      removeEventListener: (
        type: string,
        fn: (event: StorageEvent) => void,
      ) => {
        if (type === "storage") storageListeners.delete(fn);
      },
    },
  });

  const disconnect = connectSessionEvents();
  try {
    const channel = channels[0];
    assert.ok(channel, "BroadcastChannel should be connected");
    assert.equal(storageListeners.size, 1, "storage listener should be attached");

    // 1. Verify successful logout() posts "ending" then dedicated "logout-cleared" (not generic "changed")
    acceptSession(view("30"));
    globalThis.fetch = async () => Response.json({ revoked: true });
    assert.equal(await logout(), true);
    assert.deepEqual(postedMessages, ["ending", "logout-cleared"]);

    // 2. Simulate Tab 2 receiving "ending" while Tab 1's logout is in flight and localStorage holds stale generation
    acceptSession(view("31"));
    staleMarker = "generation-31";
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/api/bff/session")) {
        bootstrapCalls++;
        return Response.json({ generation: "generation-anon", user: null });
      }
      throw new Error(`Unexpected fetch: ${String(url)}`);
    };

    channel.onmessage?.({ data: "ending" });
    assert.equal(hasPendingLogout(), true);
    assert.equal(snapshot().status, "error");
    assert.equal(bootstrapCalls, 0);

    // 3. Uncertain-logout protection: generic "changed" while marker is still in localStorage MUST stay fenced
    channel.onmessage?.({ data: "changed" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(hasPendingLogout(), true);
    assert.equal(snapshot().status, "error");
    assert.equal(bootstrapCalls, 0);

    // 4. Firefox LSNG race: Tab 2 receives "logout-cleared" while localStorage.getItem still returns staleMarker
    channel.onmessage?.({ data: "logout-cleared" });
    assert.equal(hasPendingLogout(), false);
    assert.equal(snapshot().status, "pending");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(bootstrapCalls, 1);
    assert.equal(snapshot().status, "anonymous");
    assert.equal(snapshot().session?.user, null);

    // 5. Fallback storage listener: when ending=true and storage removal arrives, Tab 2 clears ending and bootstraps
    acceptSession(view("32"));
    staleMarker = "generation-32";
    channel.onmessage?.({ data: "ending" });
    assert.equal(hasPendingLogout(), true);
    assert.equal(snapshot().status, "error");
    staleMarker = null;
    for (const listener of storageListeners) {
      listener({
        key: "pawflow.pending-logout",
        newValue: null,
      } as StorageEvent);
    }
    assert.equal(hasPendingLogout(), false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(bootstrapCalls, 2);
    assert.equal(snapshot().status, "anonymous");
    assert.equal(snapshot().session?.user, null);
  } finally {
    disconnect();
    assert.equal(
      storageListeners.size,
      0,
      "disconnect should remove storage listener cleanly",
    );
    globalThis.fetch = oldFetch;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: oldWindow,
    });
    Object.defineProperty(globalThis, "BroadcastChannel", {
      configurable: true,
      value: oldBroadcastChannel,
    });
    if (navigatorDescriptor) {
      Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    }
    clearClient();
  }
});


test("FE-057: apiMessage distinguishes 400/401/403/404/409/422/429 (with & without Retry-After)/5xx/network and quotes correlationId on 5xx/network", () => {
  const corr = "corr-client-test-1";
  assert.match(apiMessage(new ApiError("http", 400, "INVALID_REQUEST", null, null, corr)), /chưa hợp lệ/i);
  assert.match(apiMessage(new ApiError("http", 422, "UNPROCESSABLE_ENTITY", null, null, corr)), /định dạng|điều kiện/i);
  assert.match(apiMessage(new ApiError("http", 401, "SESSION_ENDED", null, null, corr)), /kết thúc/);
  assert.match(apiMessage(new ApiError("http", 403, "FORBIDDEN", null, null, corr)), /không có quyền/);
  assert.match(apiMessage(new ApiError("http", 404, "NOT_FOUND", null, null, corr)), /không tồn tại/);
  assert.match(apiMessage(new ApiError("http", 409, "CONFLICT", null, null, corr)), /thay đổi/);
  assert.match(apiMessage(new ApiError("http", 429, "RATE_LIMITED", null, 30, corr)), /30 giây/);
  assert.match(apiMessage(new ApiError("http", 429, "RATE_LIMITED", null, null, corr)), /ít phút/);
  const serverMsg = apiMessage(new ApiError("http", 502, "SERVER_ERROR", null, null, corr));
  assert.ok(serverMsg.includes(`Mã tham chiếu: ${corr}`));
  const netMsg = apiMessage(new ApiError("network", null, null, null, null, corr));
  assert.ok(netMsg.includes(`Mã tham chiếu: ${corr}`));
});
