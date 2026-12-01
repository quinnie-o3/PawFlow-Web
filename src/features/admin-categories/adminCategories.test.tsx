import { describe, it, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { isValidElement, type ReactElement } from "react";
import jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { formatMessage, vi } from "../../lib/locale";
import { createApiClient } from "../../lib/api/transport";
import { QueryCache, queryKeys } from "../../lib/api/queryCache";
import {
  getPendingUncertain,
  listPendingUncertain,
  type RoleSessionSnapshot,
} from "../../lib/auth/roleBoundary";
import {
  AdminWorkspaceApiError,
  createAdminWorkspaceApi,
  type AdminApiErrorCode,
  type AdminPetType,
  type AdminServiceCategory,
} from "../admin-workspace/liveApi";
import {
  buildPetTypeCreatePayload,
  buildPetTypeUpdatePayload,
  buildServiceCategoryCreatePayload,
  buildServiceCategoryUpdatePayload,
  createAdminCategoriesController,
  masterDataKindLabel,
  masterDataRecordKey,
  validateMasterDataNameDraft,
  type AdminCategoriesControllerApi,
  type MasterDataKind,
} from "./adminCategoriesLogic";
import * as categoriesHook from "./useAdminCategories";
import AdminCategoriesPage from "./components/AdminCategoriesPage";
import AdminMasterDataDetails from "./components/AdminMasterDataDetails";

const BFF_ORIGIN = "https://app.example";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function whenController(
  controller: ReturnType<typeof createAdminCategoriesController>,
  predicate: (
    state: ReturnType<typeof controller.getSnapshot>,
  ) => boolean,
) {
  if (predicate(controller.getSnapshot())) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsubscribe = controller.subscribe(() => {
      if (predicate(controller.getSnapshot())) {
        unsubscribe();
        resolve();
      }
    });
  });
}

const ADMIN_SESSION: RoleSessionSnapshot = {
  status: "authenticated",
  session: {
    generation: "gen-admin-cat-1",
    user: {
      id: "9001",
      role: "ADMIN",
      fullName: "Admin QA",
      email: "admin@pawflow.test",
      phone: null,
    },
  },
};

const ADMIN_SESSION_2: RoleSessionSnapshot = {
  status: "authenticated",
  session: {
    generation: "gen-admin-cat-2",
    user: {
      id: "9002",
      role: "ADMIN",
      fullName: "Admin QA 2",
      email: "admin2@pawflow.test",
      phone: null,
    },
  },
};

function makeCategory(
  id: string,
  name: string,
  description: string | null = "Mô tả mặc định",
  status: "ACTIVE" | "INACTIVE" = "ACTIVE",
): AdminServiceCategory {
  return {
    id,
    name,
    description,
    status,
    createdAt: "2026-10-01T02:00:00.000Z",
    updatedAt: "2026-10-02T03:00:00.000Z",
  };
}

function makePetType(
  id: string,
  name: string,
  status: "ACTIVE" | "INACTIVE" = "ACTIVE",
): AdminPetType {
  return {
    id,
    name,
    status,
    createdAt: "2026-10-01T02:00:00.000Z",
    updatedAt: "2026-10-02T03:00:00.000Z",
  };
}

function apiError(
  code: AdminApiErrorCode,
  status: number | null,
  outcome:
    | "definite-failure"
    | "unknown"
    | "rate-limited"
    | "session-ended" = "definite-failure",
  retryAfterSeconds: number | null = null,
): AdminWorkspaceApiError {
  return new AdminWorkspaceApiError({
    code,
    category:
      outcome === "unknown"
        ? "uncertain"
        : code === "SESSION_ENDED"
          ? "auth"
          : code === "FORBIDDEN_ROLE"
            ? "permission"
            : code === "RATE_LIMITED"
              ? "rate-limit"
              : status === 404
                ? "not-found"
                : status === 409
                  ? "conflict"
                  : "transient",
    outcome,
    status,
    retryAfterSeconds,
    shouldReconcile: outcome === "unknown",
  });
}

function realTransportHarness() {
  const cache = new QueryCache();
  cache.changeSession("admin:9001");
  type CapturedRequest = {
    url: string;
    method: string;
    body: string | undefined;
    signal: AbortSignal | null | undefined;
    response: ReturnType<typeof deferred<Response>>;
    settled: Promise<void>;
  };
  const requests: CapturedRequest[] = [];
  const requestListeners = new Set<
    (req: CapturedRequest, index: number) => void
  >();
  let pendingSettled: ReturnType<typeof deferred<void>> | null = null;
  const transport = createApiClient({
    apiUrl: `${BFF_ORIGIN}/api/bff`,
    fetchImpl: (url, init) => {
      const response = deferred<Response>();
      const settled = pendingSettled ?? deferred<void>();
      pendingSettled = null;
      const captured: CapturedRequest = {
        url: String(url),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
        signal: init?.signal,
        response,
        settled: settled.promise,
      };
      const index = requests.push(captured) - 1;
      for (const listener of requestListeners) {
        listener(captured, index);
      }
      return response.promise;
    },
  });
  const api = createAdminWorkspaceApi({
    cache,
    bffRequestImpl: (path, options, decode) => {
      const done = deferred<void>();
      pendingSettled = done;
      const reqPromise = decode
        ? transport.request(path, { ...options, decode })
        : transport.request(path, options);
      return reqPromise.finally(() => {
        done.resolve();
      });
    },
  });
  let bootstraps = 0;
  const controller = createAdminCategoriesController({
    api,
    runBootstrap: async () => {
      bootstraps++;
    },
    onInvalidateCache: (kind, id) => {
      if (!kind || kind === "service-category") {
        cache.invalidate(queryKeys.admin.serviceCategories());
        if (kind === "service-category" && id) {
          cache.invalidate(queryKeys.admin.serviceCategoryDetail(id));
        }
      }
      if (!kind || kind === "pet-type") {
        cache.invalidate(queryKeys.admin.petTypes());
        if (kind === "pet-type" && id) {
          cache.invalidate(queryKeys.admin.petTypeDetail(id));
        }
      }
      cache.invalidate(queryKeys.admin.activityLogs());
    },
  });
  return {
    cache,
    api,
    requests,
    onRequest: (listener: (req: CapturedRequest, index: number) => void) => {
      requestListeners.add(listener);
      return () => {
        requestListeners.delete(listener);
      };
    },
    controller,
    bootstraps: () => bootstraps,
  };
}

function renderCategoriesPage(
  controller: ReturnType<typeof createAdminCategoriesController>,
  t: TestContext,
) {
  const state = controller.getSnapshot();
  const pendingRecordList = listPendingUncertain(
    state.pendingRecordUncertain,
    state.boundary.identity,
  );
  const pendingCreateList = [
    state.pendingCreates["service-category"],
    state.pendingCreates["pet-type"],
  ].filter(
    (entry): entry is NonNullable<typeof entry> =>
      entry !== null && entry.identity === state.boundary.identity,
  );
  const summaryRecord = state.selectedTarget
    ? state.selectedTarget.kind === "service-category"
      ? (() => {
          const found = state.serviceCategoriesState.data?.find(
            (i) => i.id === state.selectedTarget?.id,
          );
          return found ? { kind: "service-category" as const, item: found } : null;
        })()
      : (() => {
          const found = state.petTypesState.data?.find(
            (i) => i.id === state.selectedTarget?.id,
          );
          return found ? { kind: "pet-type" as const, item: found } : null;
        })()
    : null;

  t.mock.method(categoriesHook, "useAdminCategories", () => ({
    ...state,
    ...controller,
    summaryRecord,
    pendingRecordUncertainMap: state.pendingRecordUncertain,
    pendingRecordList,
    pendingRecordKeys: new Set(pendingRecordList.map((e) => e.key)),
    pendingCreateList,
    getCandidateIds: (kind: MasterDataKind) => {
      const entry = state.pendingCreates[kind];
      return entry && entry.identity === state.boundary.identity
        ? entry.candidateIds
        : new Set<string>();
    },
    cooldownSeconds: 0,
    retryingSession: false,
    retrySession: async () => {},
  }));

  const buttons: Array<{
    children: unknown;
    disabled?: boolean;
    onClick?: () => void;
  }> = [];
  const inputs: Array<{
    type?: string;
    maxLength?: number;
    value?: unknown;
  }> = [];
  const originalJsx = jsxRuntime.jsx;
  const capture = t.mock.method(
    jsxRuntime,
    "jsx",
    (...[type, props, key]: Parameters<typeof originalJsx>) => {
      if (type === "button") buttons.push(props as (typeof buttons)[number]);
      if (type === "input") inputs.push(props as (typeof inputs)[number]);
      return originalJsx(type, props, key);
    },
  );
  const originalJsxs = jsxRuntime.jsxs;
  const captureMultiple = t.mock.method(
    jsxRuntime,
    "jsxs",
    (...[type, props, key]: Parameters<typeof originalJsxs>) => {
      if (type === "button") buttons.push(props as (typeof buttons)[number]);
      if (type === "input") inputs.push(props as (typeof inputs)[number]);
      return originalJsxs(type, props, key);
    },
  );
  const html = renderToStaticMarkup(<AdminCategoriesPage />);
  capture.mock.restore();
  captureMultiple.mock.restore();
  return { html, buttons, inputs };
}

describe("Admin Categories payload builders & Unicode name validation", () => {
  it("distinguishes omitted description vs description:null, blocks unchanged PATCH, and never sends status or pet-type description", () => {
    // Create payloads never include status; blank description is omitted
    assert.deepEqual(
      buildServiceCategoryCreatePayload("  Grooming  ", "   "),
      { ok: true, payload: { name: "Grooming" } },
    );
    assert.deepEqual(
      buildServiceCategoryCreatePayload("  Grooming  ", "  Tắm rửa  "),
      { ok: true, payload: { name: "Grooming", description: "Tắm rửa" } },
    );
    assert.deepEqual(buildPetTypeCreatePayload("  Chó  "), {
      ok: true,
      payload: { name: "Chó" },
    });

    const cat = makeCategory("3", "Grooming", "Mô tả cũ");
    // Unchanged -> no-changes (no PATCH)
    assert.equal(
      buildServiceCategoryUpdatePayload(cat, "  Grooming ", "  Mô tả cũ  ").ok,
      false,
    );
    // Only name changed -> description omitted!
    const nameOnly = buildServiceCategoryUpdatePayload(
      cat,
      "Grooming Pro",
      "Mô tả cũ",
    );
    assert.deepEqual(nameOnly, { ok: true, payload: { name: "Grooming Pro" } });
    assert.equal(
      Object.hasOwn(nameOnly.payload, "description"),
      false,
      "unchanged description must be omitted",
    );
    // Clearing non-null description -> explicit description: null
    const clearedDesc = buildServiceCategoryUpdatePayload(
      cat,
      "Grooming",
      "   ",
    );
    assert.deepEqual(clearedDesc, { ok: true, payload: { description: null } });
    assert.equal(Object.hasOwn(clearedDesc.payload, "name"), false);

    // Pet type update never includes description and rejects unchanged
    const pet = makePetType("5", "Dog");
    assert.equal(buildPetTypeUpdatePayload(pet, "  Dog  ").ok, false);
    const petUpdated = buildPetTypeUpdatePayload(pet, "  Mèo  ");
    assert.deepEqual(petUpdated, { ok: true, payload: { name: "Mèo" } });
    assert.equal(Object.hasOwn(petUpdated.payload, "description"), false);
  });

  it("counts code points for surrogate pairs, combining marks, and variation selectors without slicing or UTF-16 maxLength", (t) => {
    const petAt100 = `${"a".repeat(99)}🐾`;
    const petOver100 = `${"a".repeat(99)}❤️`; // 101 code points (stricter than DTO)
    const catAt150 = `${"a".repeat(149)}🐾`;
    const catOver150 = `${"a".repeat(149)}e\u0301`; // 151 code points

    assert.equal(validateMasterDataNameDraft("pet-type", petAt100).valid, true);
    const petOver = validateMasterDataNameDraft("pet-type", petOver100);
    assert.equal(petOver.valid, false);
    assert.equal(petOver.message, "Tên vượt giới hạn 100 ký tự.");

    assert.equal(
      validateMasterDataNameDraft("service-category", catAt150).valid,
      true,
    );
    const catOver = validateMasterDataNameDraft("service-category", catOver150);
    assert.equal(catOver.valid, false);
    assert.equal(catOver.message, "Tên vượt giới hạn 150 ký tự.");

    // Rendered create input must NOT set UTF-16 HTML maxLength
    const h = realTransportHarness();
    h.controller.syncBoundary(ADMIN_SESSION);
    h.controller.openCreateDialog("pet-type");
    h.controller.updateCreateDraftField("pet-type", "name", petOver100);
    const rendered = renderCategoriesPage(h.controller, t);
    const textInputs = rendered.inputs.filter((i) => i.type === "text");
    assert.equal(textInputs.length, 1);
    assert.equal(textInputs[0].maxLength, undefined);
    assert.equal(textInputs[0].value, petOver100, "must not slice input");
    assert.ok(rendered.html.includes("Tên vượt giới hạn 100 ký tự."));
  });
});

describe("Admin Categories pre-submit unfiltered snapshot & prep GET guards", () => {
  it("fetches unfiltered list before POST when filtered ACTIVE/INACTIVE and blocks POST if prep GET fails or is QUERY_SUPERSEDED", async () => {
    const h = realTransportHarness();
    h.controller.syncBoundary(ADMIN_SESSION);
    // Initial unfiltered loads for categories & pet types
    assert.equal(h.requests.length, 2);
    h.requests[0].response.resolve(
      Response.json([
        makeCategory("1", "Grooming", null, "ACTIVE"),
        makeCategory("2", "Boarding", null, "INACTIVE"),
      ]),
    );
    h.requests[1].response.resolve(Response.json([makePetType("5", "Dog")]));
    await whenController(
      h.controller,
      (s) =>
        s.serviceCategoriesState.status === "ready" &&
        s.petTypesState.status === "ready",
    );

    // Switch categories filter to ACTIVE -> list only contains #1 (hides INACTIVE #2)
    h.controller.setStatusFilter("service-category", "ACTIVE");
    assert.equal(h.requests.length, 3);
    assert.ok(h.requests[2].url.endsWith("/admin/service-categories?status=ACTIVE"));
    h.requests[2].response.resolve(
      Response.json([makeCategory("1", "Grooming", null, "ACTIVE")]),
    );
    await whenController(
      h.controller,
      (s) => s.serviceCategoriesState.status === "ready",
    );

    // Open create dialog and submit while filtered ACTIVE -> must perform unfiltered GET first
    h.controller.openCreateDialog("service-category");
    h.controller.updateCreateDraftField("service-category", "name", "Boarding");
    const attempt1 = h.controller.submitCreate("service-category");
    assert.equal(h.requests.length, 4);
    assert.equal(h.requests[3].method, "GET");
    assert.ok(h.requests[3].url.endsWith("/admin/service-categories"));
    assert.equal(
      h.controller.getSnapshot().createDrafts["service-category"].phase,
      "preparing",
    );

    // Invalidate cache while prep GET is in-flight -> QUERY_SUPERSEDED -> POST MUST NOT BE SENT!
    h.cache.invalidate(queryKeys.admin.statistics());
    h.requests[3].response.resolve(
      Response.json([
        makeCategory("1", "Grooming", null, "ACTIVE"),
        makeCategory("2", "Boarding", null, "INACTIVE"),
      ]),
    );
    await attempt1;
    assert.equal(
      h.requests.filter((r) => r.method === "POST").length,
      0,
      "QUERY_SUPERSEDED prep GET must block POST",
    );
    assert.equal(
      h.controller.getSnapshot().pendingCreates["service-category"],
      null,
      "prep GET failure must not create uncertain POST lock",
    );
    assert.equal(
      h.controller.getSnapshot().createDrafts["service-category"].error?.code,
      "QUERY_SUPERSEDED",
    );

    // Retry submit: prep GET succeeds returning BOTH #1 and INACTIVE #2 -> then POST runs and fails uncertain
    const attempt2 = h.controller.submitCreate("service-category");
    assert.equal(h.requests.length, 5);
    assert.equal(h.requests[4].method, "GET");
    h.requests[4].response.resolve(
      Response.json([
        makeCategory("1", "Grooming", null, "ACTIVE"),
        makeCategory("2", "Boarding", null, "INACTIVE"),
      ]),
    );
    await whenController(
      h.controller,
      (s) =>
        s.createDrafts["service-category"].phase === "submitting",
    );
    assert.equal(h.requests.length, 6);
    assert.equal(h.requests[5].method, "POST");
    h.requests[5].response.reject(new TypeError("network drop"));
    await attempt2;

    const pendingCreate =
      h.controller.getSnapshot().pendingCreates["service-category"];
    assert.ok(pendingCreate);
    assert.equal(
      pendingCreate.preSubmitIds.has("2"),
      true,
      "preSubmitIds must include INACTIVE #2 from unfiltered prep GET",
    );
    assert.equal(
      pendingCreate.candidateIds.has("2"),
      false,
      "pre-existing INACTIVE #2 with same name must NOT be misidentified as a new candidate",
    );
  });

  it("blocks POST after prep GET resolves if identity switched or 503 occurred during prep GET", async () => {
    const h = realTransportHarness();
    h.controller.syncBoundary(ADMIN_SESSION);
    h.requests[0].response.resolve(Response.json([makeCategory("1", "A")]));
    h.requests[1].response.resolve(Response.json([makePetType("5", "Dog")]));
    await whenController(
      h.controller,
      (s) =>
        s.serviceCategoriesState.status === "ready" &&
        s.petTypesState.status === "ready",
    );
    h.controller.setStatusFilter("service-category", "INACTIVE");
    h.requests[2].response.resolve(Response.json([]));
    await whenController(
      h.controller,
      (s) => s.serviceCategoriesState.status === "ready",
    );

    h.controller.openCreateDialog("service-category");
    h.controller.updateCreateDraftField("service-category", "name", "Dental");
    const submitPromise = h.controller.submitCreate("service-category");
    assert.equal(h.requests.length, 4);

    // 503 during prep GET aborts prep without promoting to pendingCreate
    h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    assert.equal(h.requests[3].signal?.aborted, true);
    h.requests[3].response.resolve(Response.json([makeCategory("1", "A")]));
    await submitPromise;
    assert.equal(h.requests.filter((r) => r.method === "POST").length, 0);
    assert.equal(
      h.controller.getSnapshot().pendingCreates["service-category"],
      null,
      "503 during prep GET must NOT create a pendingCreate lock",
    );
    // Draft text survives same-identity 503!
    assert.equal(
      h.controller.getSnapshot().createDrafts["service-category"].name,
      "Dental",
    );
  });
});

describe("Admin Categories uncertain POST candidate locks, late commit, stale callbacks & isolation", () => {
  it("handles POST committing after first GET, another-admin candidate with different description, list/detail/stale-callback write guards, and unrelated CRUD remaining open", async (t) => {
    let categories: AdminServiceCategory[] = [
      makeCategory("1", "Grooming", "Bath", "ACTIVE"),
    ];
    let petTypes: AdminPetType[] = [makePetType("5", "Dog", "ACTIVE")];
    const mutations: string[] = [];
    const postCommit = deferred<void>();
    const committed = postCommit.promise.then(() => {
      categories = [
        ...categories,
        makeCategory("11", "Spa Cao Cấp", "Mô tả do admin khác sửa", "ACTIVE"),
      ];
    });

    const api: AdminCategoriesControllerApi = {
      listAdminServiceCategories: async (q) =>
        q?.status
          ? categories.filter((c) => c.status === q.status)
          : [...categories],
      getAdminServiceCategory: async (id) => {
        const found = categories.find((c) => c.id === id);
        if (!found) throw apiError("SERVICE_CATEGORY_NOT_FOUND", 404);
        return found;
      },
      createAdminServiceCategory: async () => {
        mutations.push("POST:cat");
        throw apiError("NETWORK_ERROR", null, "unknown");
      },
      updateAdminServiceCategory: async (id, input) => {
        mutations.push(`PATCH:cat:${id}`);
        categories = categories.map((c) =>
          c.id === id
            ? {
                ...c,
                name: input.name ?? c.name,
                description:
                  input.description !== undefined
                    ? input.description
                    : c.description,
              }
            : c,
        );
        return categories.find((c) => c.id === id)!;
      },
      activateAdminServiceCategory: async (id) => {
        mutations.push(`ACTIVATE:cat:${id}`);
        categories = categories.map((c) =>
          c.id === id ? { ...c, status: "ACTIVE" } : c,
        );
        return categories.find((c) => c.id === id)!;
      },
      deactivateAdminServiceCategory: async (id) => {
        mutations.push(`DEACTIVATE:cat:${id}`);
        categories = categories.map((c) =>
          c.id === id ? { ...c, status: "INACTIVE" } : c,
        );
        return categories.find((c) => c.id === id)!;
      },
      listAdminPetTypes: async (q) =>
        q?.status ? petTypes.filter((p) => p.status === q.status) : [...petTypes],
      getAdminPetType: async (id) => {
        const found = petTypes.find((p) => p.id === id);
        if (!found) throw apiError("PET_TYPE_NOT_FOUND", 404);
        return found;
      },
      createAdminPetType: async (input) => {
        mutations.push("POST:pet");
        const next = makePetType("6", input.name, "ACTIVE");
        petTypes = [...petTypes, next];
        return next;
      },
      updateAdminPetType: async (id, input) => {
        mutations.push(`PATCH:pet:${id}`);
        petTypes = petTypes.map((p) =>
          p.id === id ? { ...p, name: input.name ?? p.name } : p,
        );
        return petTypes.find((p) => p.id === id)!;
      },
      activateAdminPetType: async (id) => {
        mutations.push(`ACTIVATE:pet:${id}`);
        return petTypes.find((p) => p.id === id)!;
      },
      deactivateAdminPetType: async (id) => {
        mutations.push(`DEACTIVATE:pet:${id}`);
        return petTypes.find((p) => p.id === id)!;
      },
    };

    const controller = createAdminCategoriesController({
      api,
      runBootstrap: async () => {},
    });
    controller.syncBoundary(ADMIN_SESSION);
    await whenController(
      controller,
      (s) =>
        s.serviceCategoriesState.status === "ready" &&
        s.petTypesState.status === "ready",
    );

    // Trigger uncertain POST for service-category
    controller.openCreateDialog("service-category");
    controller.updateCreateDraftField("service-category", "name", "Spa Cao Cấp");
    controller.updateCreateDraftField(
      "service-category",
      "description",
      "Mô tả ban đầu",
    );
    await controller.submitCreate("service-category");
    assert.ok(controller.getSnapshot().pendingCreates["service-category"]);

    // Reconcile 1 BEFORE late POST commit -> no-candidate-observed, still locked!
    await controller.reconcileCreateUnknown("service-category");
    assert.equal(
      controller.getSnapshot().pendingCreates["service-category"]
        ?.lastReconcileOutcome,
      "no-candidate-observed",
    );
    assert.ok(controller.getSnapshot().pendingCreates["service-category"]);

    // Second POST on service-category is blocked
    await controller.submitCreate("service-category");
    assert.deepEqual(mutations, ["POST:cat"]);

    // Meanwhile: Pet Type POST works!
    controller.openCreateDialog("pet-type");
    controller.updateCreateDraftField("pet-type", "name", "Mèo");
    await controller.submitCreate("pet-type");
    assert.deepEqual(mutations, ["POST:cat", "POST:pet"]);

    // Meanwhile: Unrelated service-category #1 edit & deactivate STILL work!
    controller.openRecord("service-category", "1");
    await whenController(controller, (s) => s.detailState.status === "ready");
    controller.beginEdit("service-category", "1");
    controller.updateEditDraftField("service-category", "name", "Grooming Plus");
    await controller.submitUpdate("service-category", "1");
    assert.deepEqual(mutations, ["POST:cat", "POST:pet", "PATCH:cat:1"]);
    controller.closeRecord();

    // Now POST commits late (or another admin creates #11 with same name & DIFFERENT description)
    postCommit.resolve();
    await committed;

    // Track every published snapshot during reloadList to prove candidate #11 is locked BEFORE publish!
    let sawUnlockedCandidate = false;
    const unsub = controller.subscribe(() => {
      const s = controller.getSnapshot();
      const has11InList =
        s.serviceCategoriesState.data?.some((c) => c.id === "11") ?? false;
      const locked11 =
        s.pendingCreates["service-category"]?.candidateIds.has("11") ?? false;
      if (has11InList && !locked11) {
        sawUnlockedCandidate = true;
      }
    });
    await controller.reloadList("service-category");
    unsub();
    assert.equal(
      sawUnlockedCandidate,
      false,
      "candidate #11 must be identified BEFORE publishing list snapshot",
    );
    assert.equal(
      controller.getRecordWriteLock("service-category", "11"),
      "pending-create-candidate",
    );
    assert.equal(
      controller.getSnapshot().pendingCreates["service-category"]
        ?.observedCandidates["11"]?.descriptionMatches,
      false,
      "description mismatch is observation-only, candidate remains locked",
    );

    // Open candidate #11 from main list -> view-only UI & direct controller calls all blocked!
    controller.openRecord("service-category", "11");
    await whenController(controller, (s) => s.detailState.status === "ready");
    const page = renderCategoriesPage(controller, t);
    assert.ok(
      page.html.includes(
        vi.admin.categories.live.uncertain.candidateReadOnlyTitle,
      ),
    );
    assert.equal(
      page.html.includes(vi.admin.categories.live.form.editButton),
      false,
      "candidate detail must be view-only",
    );

    const beforeBlocked = [...mutations];
    controller.beginEdit("service-category", "11");
    await controller.submitUpdate("service-category", "11");
    controller.beginStatusAction("service-category", "11", "deactivate");
    await controller.submitStatusAction("service-category", "11", "deactivate");
    assert.deepEqual(mutations, beforeBlocked, "all write entry points blocked on candidate");

    // Rename, change status, hide from filter, or 404 on #11 -> lock STILL persists!
    categories = [
      makeCategory("1", "Grooming Plus", "Bath", "ACTIVE"),
      makeCategory("11", "Đã Đổi Tên Khác", "Mô tả mới", "INACTIVE"),
    ];
    await controller.reloadList("service-category");
    assert.equal(
      controller.getRecordWriteLock("service-category", "11"),
      "pending-create-candidate",
      "renaming/deactivating candidate must NOT unlock it",
    );

    categories = [makeCategory("1", "Grooming Plus", "Bath", "ACTIVE")];
    await controller.retryDetail();
    assert.equal(controller.getSnapshot().detailState.status, "not-found");
    assert.equal(
      controller.getRecordWriteLock("service-category", "11"),
      "pending-create-candidate",
      "404 on candidate must NOT unlock it",
    );
  });

  it("rescans snapshots received while POST was in-flight and blocks stale callbacks immediately when POST turns uncertain", async () => {
    const postDeferred = deferred<AdminServiceCategory>();
    let categories: AdminServiceCategory[] = [makeCategory("1", "Existing")];
    const mutations: string[] = [];

    const controller = createAdminCategoriesController({
      api: {
        listAdminServiceCategories: async () => [...categories],
        getAdminServiceCategory: async (id) => {
          const found = categories.find((c) => c.id === id);
          if (!found) throw apiError("SERVICE_CATEGORY_NOT_FOUND", 404);
          return found;
        },
        createAdminServiceCategory: () => {
          mutations.push("POST:cat");
          return postDeferred.promise;
        },
        updateAdminServiceCategory: async (id) => {
          mutations.push(`PATCH:cat:${id}`);
          return makeCategory(id, "Mutated");
        },
        activateAdminServiceCategory: async (id) => {
          mutations.push(`ACTIVATE:cat:${id}`);
          return makeCategory(id, "A", null, "ACTIVE");
        },
        deactivateAdminServiceCategory: async (id) => {
          mutations.push(`DEACTIVATE:cat:${id}`);
          return makeCategory(id, "A", null, "INACTIVE");
        },
        listAdminPetTypes: async () => [],
        getAdminPetType: async () => {
          throw apiError("PET_TYPE_NOT_FOUND", 404);
        },
        createAdminPetType: async (input) => makePetType("9", input.name),
        updateAdminPetType: async (id, input) =>
          makePetType(id, input.name ?? "X"),
        activateAdminPetType: async (id) => makePetType(id, "X", "ACTIVE"),
        deactivateAdminPetType: async (id) => makePetType(id, "X", "INACTIVE"),
      },
      runBootstrap: async () => {},
    });

    controller.syncBoundary(ADMIN_SESSION);
    await whenController(
      controller,
      (s) => s.serviceCategoriesState.status === "ready",
    );

    // Start POST (remains in-flight)
    controller.openCreateDialog("service-category");
    controller.updateCreateDraftField("service-category", "name", "Dental Care");
    const postPromise = controller.submitCreate("service-category");
    assert.equal(
      controller.getSnapshot().createDrafts["service-category"].phase,
      "submitting",
    );

    // While POST is STILL in-flight, list receives new item #21 matching "Dental Care"
    categories = [
      makeCategory("1", "Existing"),
      makeCategory("21", "Dental Care", null, "ACTIVE"),
    ];
    await controller.reloadList("service-category");

    // Suppose a stale UI callback captured submitUpdate / submitStatusAction for #21
    const staleSubmitUpdate = () =>
      controller.submitUpdate("service-category", "21");
    const staleDeactivate = () =>
      controller.submitStatusAction("service-category", "21", "deactivate");

    // Now POST fails uncertain -> controller must rescan in-flight buffer BEFORE emitting!
    let sawUncertainWithout21Locked = false;
    const unsub = controller.subscribe(() => {
      const s = controller.getSnapshot();
      const pc = s.pendingCreates["service-category"];
      if (pc && !pc.candidateIds.has("21")) {
        sawUncertainWithout21Locked = true;
      }
    });
    postDeferred.reject(apiError("SERVER_ERROR", 502, "unknown"));
    await postPromise;
    unsub();

    assert.equal(
      sawUncertainWithout21Locked,
      false,
      "snapshot received during POST must be rescanned before emitting uncertain state",
    );
    assert.equal(
      controller.getRecordWriteLock("service-category", "21"),
      "pending-create-candidate",
    );

    // Stale callbacks firing right after lock are blocked with zero mutation calls
    await staleSubmitUpdate();
    await staleDeactivate();
    assert.deepEqual(mutations, ["POST:cat"]);
  });
});

describe("Admin Categories uncertain update/status, 404 recovery & session/identity boundaries", () => {
  it("preserves immutable submitted payload, handles 404 with failed list refresh without stale summary, and reopens from banner", async (t) => {
    let cat = makeCategory("3", "Grooming", "Mô tả cũ", "ACTIVE");
    let detailRead = async () => cat;
    let listRead = async () => [cat];
    let patches = 0;

    const controller = createAdminCategoriesController({
      api: {
        listAdminServiceCategories: () => listRead(),
        getAdminServiceCategory: () => detailRead(),
        createAdminServiceCategory: async () => cat,
        updateAdminServiceCategory: async () => {
          patches++;
          throw apiError("NETWORK_ERROR", null, "unknown");
        },
        activateAdminServiceCategory: async () => {
          patches++;
          return cat;
        },
        deactivateAdminServiceCategory: async () => {
          patches++;
          return cat;
        },
        listAdminPetTypes: async () => [],
        getAdminPetType: async () => {
          throw apiError("PET_TYPE_NOT_FOUND", 404);
        },
        createAdminPetType: async (input) => makePetType("5", input.name),
        updateAdminPetType: async (id, input) =>
          makePetType(id, input.name ?? "X"),
        activateAdminPetType: async (id) => makePetType(id, "X", "ACTIVE"),
        deactivateAdminPetType: async (id) => makePetType(id, "X", "INACTIVE"),
      },
      runBootstrap: async () => {},
    });

    controller.syncBoundary(ADMIN_SESSION);
    await whenController(
      controller,
      (s) => s.serviceCategoriesState.status === "ready",
    );
    controller.openRecord("service-category", "3");
    await whenController(controller, (s) => s.detailState.status === "ready");
    controller.beginEdit("service-category", "3");
    controller.updateEditDraftField("service-category", "name", "Grooming VIP");
    controller.updateEditDraftField("service-category", "description", "");
    await controller.submitUpdate("service-category", "3");

    const identity = controller.getSnapshot().boundary.identity!;
    const key = masterDataRecordKey("service-category", "3");
    const pendingBefore = getPendingUncertain(
      controller.getSnapshot().pendingRecordUncertain,
      identity,
      key,
    );
    assert.ok(pendingBefore);
    assert.equal(pendingBefore.metadata.operationType, "update");
    if (pendingBefore.metadata.operationType === "update") {
      assert.deepEqual(pendingBefore.metadata.submittedPayload, {
        name: "Grooming VIP",
        description: null,
      });
    }

    // Reconcile 1: source-observed -> keeps pending & immutable payload
    await controller.reconcileRecordUnknown("service-category", "3");
    assert.equal(
      controller.getSnapshot().recordObservations[key]?.outcome,
      "source-observed",
    );
    assert.equal(
      getPendingUncertain(
        controller.getSnapshot().pendingRecordUncertain,
        identity,
        key,
      ),
      pendingBefore,
    );

    // Reconcile 2: target-observed -> still keeps pending & blocks reverse/edit writes
    cat = makeCategory("3", "Grooming VIP", null, "ACTIVE");
    await controller.reconcileRecordUnknown("service-category", "3");
    assert.equal(
      controller.getSnapshot().recordObservations[key]?.outcome,
      "target-observed",
    );
    assert.equal(controller.getSnapshot().feedback?.tone, "warning");
    await controller.submitStatusAction("service-category", "3", "deactivate");
    assert.equal(patches, 1, "must not unlock writes after target-observed");

    // Reconcile 3: GET 404 WITH list refresh failing -> NO stale summary rendered!
    detailRead = async () => {
      throw apiError("SERVICE_CATEGORY_NOT_FOUND", 404);
    };
    listRead = async () => {
      throw apiError("NETWORK_ERROR", null);
    };
    await controller.reconcileRecordUnknown("service-category", "3");
    assert.equal(controller.getSnapshot().detailState.status, "not-found");
    assert.equal(controller.getSnapshot().detailState.data, null);
    assert.equal(controller.getSnapshot().serviceCategoriesState.status, "error");
    assert.equal(
      controller.getSnapshot().serviceCategoriesState.data?.length,
      1,
      "stale list snapshot remains from before failed refresh",
    );

    const rendered404 = renderCategoriesPage(controller, t);
    const dialogHtml = rendered404.html.split("<dialog")[1].split("</dialog>")[0];
    assert.ok(
      dialogHtml.includes(
        vi.admin.categories.live.serviceCategories.detailNotFoundTitle,
      ),
    );
    assert.equal(
      dialogHtml.includes("Mô tả cũ"),
      false,
      "404 detail dialog must NEVER reuse stale list summary",
    );
    assert.ok(
      dialogHtml.includes(vi.admin.categories.live.uncertain.reconcileButton),
    );

    // Close dialog & empty list -> banner still provides live reopen button!
    listRead = async () => [];
    await controller.reloadList("service-category");
    controller.closeRecord();
    assert.equal(controller.getSnapshot().selectedTarget, null);
    const bannerPage = renderCategoriesPage(controller, t);
    const expectedLabel = formatMessage(
      vi.admin.categories.live.uncertain.openPendingRecord,
      {
        kind: masterDataKindLabel("service-category"),
        id: "3",
        name: "Grooming",
      },
    );
    const reopenBtn = bannerPage.buttons.find(
      (b) => b.children === expectedLabel,
    );
    assert.ok(reopenBtn?.onClick, "banner must expose reopen button outside list");
    assert.equal(reopenBtn.disabled, false);
    reopenBtn.onClick();
    assert.deepEqual(controller.getSnapshot().selectedTarget, {
      kind: "service-category",
      id: "3",
    });
  });

  for (const rejectOld of [false, true]) {
    it(`ignores old identity reconcile ${rejectOld ? "rejection" : "resolution"} and its finally while a new identity owns reconcile`, async () => {
      const oldReconcile = deferred<AdminServiceCategory[]>();
      const newReconcile = deferred<AdminServiceCategory[]>();
      let mode: "instant" | "old" | "new" = "instant";
      let listCalls = 0;
      const categories = [makeCategory("1", "Base")];

      const controller = createAdminCategoriesController({
        api: {
          listAdminServiceCategories: async () => {
            listCalls++;
            if (mode === "old") return oldReconcile.promise;
            if (mode === "new") return newReconcile.promise;
            return [...categories];
          },
          getAdminServiceCategory: async (id) => makeCategory(id, "Base"),
          createAdminServiceCategory: async () => {
            throw apiError("NETWORK_ERROR", null, "unknown");
          },
          updateAdminServiceCategory: async (id) => makeCategory(id, "Updated"),
          activateAdminServiceCategory: async (id) => makeCategory(id, "Base"),
          deactivateAdminServiceCategory: async (id) => makeCategory(id, "Base"),
          listAdminPetTypes: async () => [],
          getAdminPetType: async (id) => makePetType(id, "Dog"),
          createAdminPetType: async (input) => makePetType("5", input.name),
          updateAdminPetType: async (id, input) =>
            makePetType(id, input.name ?? "Dog"),
          activateAdminPetType: async (id) => makePetType(id, "Dog"),
          deactivateAdminPetType: async (id) => makePetType(id, "Dog"),
        },
        runBootstrap: async () => {},
      });

      // Identity 1 creates uncertain POST and starts reconcile
      controller.syncBoundary(ADMIN_SESSION);
      await whenController(
        controller,
        (s) => s.serviceCategoriesState.status === "ready",
      );
      controller.openCreateDialog("service-category");
      controller.updateCreateDraftField("service-category", "name", "Spa 1");
      await controller.submitCreate("service-category");

      mode = "old";
      const oldReconcilePromise =
        controller.reconcileCreateUnknown("service-category");

      // Switch to Identity 2 -> purges all Identity 1 state & loads Identity 2
      mode = "instant";
      controller.syncBoundary(ADMIN_SESSION_2);
      await whenController(
        controller,
        (s) => s.serviceCategoriesState.status === "ready",
      );
      assert.equal(
        controller.getSnapshot().pendingCreates["service-category"],
        null,
      );

      // Identity 2 creates its OWN uncertain POST and starts its OWN reconcile
      controller.openCreateDialog("service-category");
      controller.updateCreateDraftField("service-category", "name", "Spa 1");
      await controller.submitCreate("service-category");
      mode = "new";
      const newReconcilePromise =
        controller.reconcileCreateUnknown("service-category");
      const id2Snapshot = controller.getSnapshot();
      const callsBeforeOld = listCalls;

      // Old Identity 1 reconcile finishes late by resolve OR reject -> must NOT affect Identity 2 or unlock its finally!
      if (rejectOld) {
        oldReconcile.reject(apiError("FORBIDDEN_ROLE", 403));
      } else {
        oldReconcile.resolve([
          makeCategory("1", "Base"),
          makeCategory("99", "Spa 1"),
        ]);
      }
      await oldReconcilePromise;
      assert.equal(
        controller.getSnapshot(),
        id2Snapshot,
        "late old-identity callback must not emit, purge, or add candidate locks to new identity",
      );
      assert.equal(
        controller.getSnapshot().pendingCreates["service-category"]?.candidateIds
          .has("99"),
        false,
      );
      // Duplicate reconcile call while newReconcile still pending must stay blocked (old finally did not clear lock!)
      await controller.reconcileCreateUnknown("service-category");
      assert.equal(listCalls, callsBeforeOld);

      mode = "instant";
      newReconcile.resolve([makeCategory("1", "Base")]);
      await newReconcilePromise;
      assert.equal(
        controller.getSnapshot().createDrafts["service-category"].phase,
        "unknown",
      );

      // Logout purges 100%
      controller.syncBoundary({ status: "anonymous", session: null });
      assert.equal(
        controller.getSnapshot().pendingCreates["service-category"],
        null,
      );
      assert.equal(controller.getSnapshot().serviceCategoriesState.data, null);
      assert.equal(controller.getSnapshot().petTypesState.data, null);
    });
  }

  it("aborts in-flight list loads on same-identity 503 and recovers cleanly on authorized return", async () => {
    const h = realTransportHarness();
    h.controller.syncBoundary(ADMIN_SESSION);
    assert.equal(h.requests.length, 2);
    // 503 while initial loads are in-flight
    h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    assert.equal(h.requests[0].signal?.aborted, true);
    assert.equal(h.requests[1].signal?.aborted, true);
    assert.equal(h.controller.getSnapshot().serviceCategoriesState.status, "idle");
    assert.equal(h.controller.getSnapshot().petTypesState.status, "idle");
    // Late old responses cannot populate while hidden
    h.requests[0].response.resolve(Response.json([makeCategory("1", "Stale")]));
    h.requests[1].response.reject(new TypeError("aborted"));
    await Promise.resolve();
    assert.equal(h.controller.getSnapshot().serviceCategoriesState.data, null);
    // Recovery triggers 1 clean reload each
    h.controller.syncBoundary(ADMIN_SESSION);
    assert.equal(h.requests.length, 4);
    h.requests[2].response.resolve(Response.json([makeCategory("1", "Fresh")]));
    h.requests[3].response.resolve(Response.json([makePetType("5", "Dog")]));
    await whenController(
      h.controller,
      (s) =>
        s.serviceCategoriesState.status === "ready" &&
        s.petTypesState.status === "ready",
    );
    assert.equal(
      h.controller.getSnapshot().serviceCategoriesState.data?.[0]?.name,
      "Fresh",
    );
  });

  it("handles 503 during in-flight POST by promoting to uncertain without replay and restores read snapshots on recovery", async () => {
    const h = realTransportHarness();
    h.controller.syncBoundary(ADMIN_SESSION);
    h.requests[0].response.resolve(Response.json([makeCategory("1", "Bath")]));
    h.requests[1].response.resolve(Response.json([makePetType("5", "Dog")]));
    await whenController(
      h.controller,
      (s) =>
        s.serviceCategoriesState.status === "ready" &&
        s.petTypesState.status === "ready",
    );

    // Start POST on pet-type (in-flight)
    h.controller.openCreateDialog("pet-type");
    h.controller.updateCreateDraftField("pet-type", "name", "Rabbit");
    const submitPromise = h.controller.submitCreate("pet-type");
    assert.equal(h.requests.length, 3);
    assert.equal(h.requests[2].method, "POST");

    // Same-identity 503 hides UI & promotes in-flight POST to pendingCreates["pet-type"]
    h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    assert.equal(h.requests[2].signal?.aborted, true);
    h.requests[2].response.reject(new DOMException("Aborted", "AbortError"));
    await submitPromise;

    assert.ok(h.controller.getSnapshot().pendingCreates["pet-type"]);
    assert.equal(
      h.controller.getSnapshot().pendingCreates["pet-type"]?.payload.name,
      "Rabbit",
    );

    // Return to authorized -> NO automatic replay of POST!
    h.controller.syncBoundary(ADMIN_SESSION);
    assert.equal(
      h.requests.filter((r) => r.method === "POST").length,
      1,
      "503 recovery must NEVER replay aborted POST",
    );
    assert.ok(h.controller.getSnapshot().pendingCreates["pet-type"]);
  });

  it("handles 403 FORBIDDEN_ROLE with single-shot bootstrap guard and no loop", async () => {
    const h = realTransportHarness();
    h.controller.syncBoundary(ADMIN_SESSION);
    assert.equal(h.requests.length, 2);
    h.requests[0].response.resolve(
      Response.json({ code: "FORBIDDEN_ROLE" }, { status: 403 }),
    );
    h.requests[1].response.resolve(
      Response.json({ code: "FORBIDDEN_ROLE" }, { status: 403 }),
    );
    await whenController(h.controller, (s) => s.forbiddenRoleState === "stuck");
    assert.equal(h.bootstraps(), 1, "single-shot bootstrap guard");
    assert.equal(h.controller.getSnapshot().serviceCategoriesState.data, null);
    assert.equal(h.controller.getSnapshot().petTypesState.data, null);

    // Repeated syncBoundary must not refetch while stuck
    const count = h.requests.length;
    h.controller.syncBoundary(ADMIN_SESSION);
    assert.equal(h.requests.length, count);
  });

  it("handles uncertain status deactivate across source/target/other/404, 503 during load/edit/reconcile, and detail GET candidate discovery", async () => {
    let pet = makePetType("5", "Dog", "ACTIVE");
    let detailRead: (id: string) => Promise<AdminPetType> = async () => pet;
    let statusMutations = 0;

    const controller = createAdminCategoriesController({
      api: {
        listAdminServiceCategories: async () => [makeCategory("1", "Spa")],
        getAdminServiceCategory: async (id) => makeCategory(id, "Spa"),
        createAdminServiceCategory: async () => {
          throw apiError("NETWORK_ERROR", null, "unknown");
        },
        updateAdminServiceCategory: async (id) => makeCategory(id, "Spa"),
        activateAdminServiceCategory: async (id) => makeCategory(id, "Spa"),
        deactivateAdminServiceCategory: async (id) => makeCategory(id, "Spa"),
        listAdminPetTypes: async () => [pet],
        getAdminPetType: (id) => detailRead(id),
        createAdminPetType: async () => {
          throw apiError("NETWORK_ERROR", null, "unknown");
        },
        updateAdminPetType: async (id, input) =>
          makePetType(id, input.name ?? "Dog"),
        activateAdminPetType: async () => {
          statusMutations++;
          return pet;
        },
        deactivateAdminPetType: async () => {
          statusMutations++;
          throw apiError("SERVER_ERROR", 500, "unknown");
        },
      },
      runBootstrap: async () => {},
    });

    controller.syncBoundary(ADMIN_SESSION);
    await whenController(
      controller,
      (s) =>
        s.serviceCategoriesState.status === "ready" &&
        s.petTypesState.status === "ready",
    );

    // 503 during edit preserves edit draft text
    controller.openRecord("pet-type", "5");
    await whenController(controller, (s) => s.detailState.status === "ready");
    controller.beginEdit("pet-type", "5");
    controller.updateEditDraftField("pet-type", "name", "Chó Cảnh Draft");
    controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    assert.equal(
      controller.getSnapshot().recordDrafts["pet-type"].name,
      "Chó Cảnh Draft",
      "edit draft must survive same-identity 503",
    );
    controller.syncBoundary(ADMIN_SESSION);
    assert.equal(
      controller.getSnapshot().recordDrafts["pet-type"].name,
      "Chó Cảnh Draft",
    );
    controller.cancelRecordDraft("pet-type");

    // Uncertain deactivate on pet-type #5
    controller.beginStatusAction("pet-type", "5", "deactivate");
    await controller.submitStatusAction("pet-type", "5", "deactivate");
    const key = masterDataRecordKey("pet-type", "5");
    const identity = controller.getSnapshot().boundary.identity!;
    assert.ok(
      getPendingUncertain(
        controller.getSnapshot().pendingRecordUncertain,
        identity,
        key,
      ),
    );

    // 503 during reconcile aborts reconcile and resets phase to unknown while preserving pending
    const recDeferred = deferred<AdminPetType>();
    detailRead = () => recDeferred.promise;
    const recPromise = controller.reconcileRecordUnknown("pet-type", "5");
    assert.equal(
      controller.getSnapshot().recordDrafts["pet-type"].phase,
      "reconciling",
    );
    controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
    assert.equal(
      controller.getSnapshot().recordDrafts["pet-type"].phase,
      "unknown",
    );
    recDeferred.resolve(makePetType("5", "Dog", "INACTIVE"));
    await recPromise;
    assert.ok(
      getPendingUncertain(
        controller.getSnapshot().pendingRecordUncertain,
        identity,
        key,
      ),
    );
    controller.syncBoundary(ADMIN_SESSION);

    // Reconcile source-observed then target-observed -> never clears pending, never unlocks activate
    detailRead = async () => pet;
    await controller.reconcileRecordUnknown("pet-type", "5");
    assert.equal(
      controller.getSnapshot().recordObservations[key]?.outcome,
      "source-observed",
    );
    pet = makePetType("5", "Dog", "INACTIVE");
    await controller.reconcileRecordUnknown("pet-type", "5");
    assert.equal(
      controller.getSnapshot().recordObservations[key]?.outcome,
      "target-observed",
    );
    await controller.submitStatusAction("pet-type", "5", "activate");
    assert.equal(statusMutations, 1, "reverse action remains locked");
    controller.closeRecord();

    // Detail GET candidate discovery BEFORE snapshot publish
    controller.openCreateDialog("pet-type");
    controller.updateCreateDraftField("pet-type", "name", "Hamster");
    await controller.submitCreate("pet-type");
    controller.closeCreateDialog();
    detailRead = async (id) => makePetType(id, "Hamster", "ACTIVE");
    let sawUnlockedDetailCandidate = false;
    const unsub = controller.subscribe(() => {
      const s = controller.getSnapshot();
      const is77Ready =
        s.detailState.status === "ready" &&
        s.detailState.data?.kind === "pet-type" &&
        s.detailState.data.item.id === "77";
      const is77Locked =
        s.pendingCreates["pet-type"]?.candidateIds.has("77") ?? false;
      if (is77Ready && !is77Locked) sawUnlockedDetailCandidate = true;
    });
    controller.openRecord("pet-type", "77");
    await whenController(controller, (s) => s.detailState.status === "ready");
    unsub();
    assert.equal(
      sawUnlockedDetailCandidate,
      false,
      "detail GET must lock candidate BEFORE publishing ready detail snapshot",
    );
    assert.equal(
      controller.getRecordWriteLock("pet-type", "77"),
      "pending-create-candidate",
    );
  });
});

describe("I-01 / I-02 / I-03 Admin Categories concurrency regression suite", () => {
  for (const kind of ["service-category", "pet-type"] as const) {
    const makeItem = (id: string, name: string) =>
      kind === "service-category"
        ? makeCategory(id, name, null, "ACTIVE")
        : makePetType(id, name, "ACTIVE");

    for (const recoveryOutcome of ["resolve", "reject"] as const) {
      it(`I-01 (${kind}, recovery ${recoveryOutcome}): merges concurrent list candidate with create recovery without stranding reconciling phase or losing IDs`, async () => {
        const h = realTransportHarness();
        h.controller.syncBoundary(ADMIN_SESSION);
        h.requests[0].response.resolve(
          Response.json([makeCategory("1", "Existing")]),
        );
        h.requests[1].response.resolve(
          Response.json([makePetType("1", "Existing")]),
        );
        await whenController(
          h.controller,
          (s) =>
            s.serviceCategoriesState.status === "ready" &&
            s.petTypesState.status === "ready",
        );

        // Trigger uncertain POST
        h.controller.openCreateDialog(kind);
        h.controller.updateCreateDraftField(kind, "name", "Dental");
        const post = h.controller.submitCreate(kind);
        assert.equal(h.requests[2].method, "POST");
        h.requests[2].response.reject(new TypeError("simulated network drop"));
        await post;
        assert.ok(h.controller.getSnapshot().pendingCreates[kind]);

        // Start a concurrent list reload AND create recovery while list GET is in-flight
        h.controller.closeCreateDialog();
        const listReload = h.controller.reloadList(kind);
        h.controller.openCreateDialog(kind);
        const recovery = h.controller.reconcileCreateUnknown(kind);
        const entryBeforeList = h.controller.getSnapshot().pendingCreates[kind];
        assert.ok(entryBeforeList);
        assert.equal(
          h.controller.getSnapshot().createDrafts[kind].phase,
          "reconciling",
        );

        // Concurrent list GET resolves first and adds candidate "2" -> replaces pendingCreates[kind] reference
        h.requests[3].response.resolve(
          Response.json([makeItem("1", "Existing"), makeItem("2", "Dental")]),
        );
        await listReload;
        assert.notEqual(
          h.controller.getSnapshot().pendingCreates[kind],
          entryBeforeList,
          "concurrent list candidate must update pending entry",
        );
        assert.equal(
          h.controller.getSnapshot().pendingCreates[kind]?.candidateIds.has("2"),
          true,
        );

        // Now create recovery settles (resolve with recovery-only candidate "3" OR reject with network error)
        if (recoveryOutcome === "resolve") {
          const off = h.onRequest((req, index) => {
            if (index === 5) {
              req.response.resolve(
                Response.json([
                  makeItem("1", "Existing"),
                  makeItem("2", "Dental"),
                  makeItem("3", "Dental"),
                ]),
              );
            }
          });
          h.requests[4].response.resolve(
            Response.json([makeItem("1", "Existing"), makeItem("3", "Dental")]),
          );
          await recovery;
          off();
        } else {
          h.requests[4].response.reject(new TypeError("recovery transport fail"));
          await recovery;
        }

        const afterRecovery = h.controller.getSnapshot();
        assert.equal(
          afterRecovery.createDrafts[kind].phase,
          "unknown",
          "settled recovery must exit reconciling phase",
        );
        assert.ok(
          afterRecovery.pendingCreates[kind],
          "uncertain create lock must remain intact",
        );
        assert.equal(
          afterRecovery.pendingCreates[kind]?.candidateIds.has("2"),
          true,
          "candidate '2' from concurrent list GET must not be lost",
        );
        assert.equal(
          h.controller.getRecordWriteLock(kind, "2"),
          "pending-create-candidate",
        );
        if (recoveryOutcome === "resolve") {
          assert.equal(
            afterRecovery.pendingCreates[kind]?.candidateIds.has("3"),
            true,
            "recovery-only candidate '3' must be merged and locked",
          );
          assert.equal(
            h.controller.getRecordWriteLock(kind, "3"),
            "pending-create-candidate",
          );
          assert.equal(afterRecovery.createDrafts[kind].reconcileError, null);
        } else {
          assert.equal(
            afterRecovery.createDrafts[kind].reconcileError?.code,
            "NETWORK_ERROR",
          );
        }
        assert.equal(
          h.requests.filter((r) => r.method === "POST").length,
          1,
          "recovery must never replay POST",
        );

        // Dialog must be closeable AND subsequent manual reconcile must work
        h.controller.closeCreateDialog();
        assert.equal(
          h.controller.getSnapshot().activeCreateDialogKind,
          null,
          "dialog must close after recovery exits reconciling",
        );
        h.controller.openCreateDialog(kind);
        const beforeNextReconcile = h.requests.length;
        const nextReconcile = h.controller.reconcileCreateUnknown(kind);
        assert.equal(
          h.requests.length,
          beforeNextReconcile + 1,
          "next manual reconcile must be allowed",
        );
        h.requests[beforeNextReconcile].response.reject(
          new TypeError("done"),
        );
        await nextReconcile;
      });
    }

    it(`I-01 (${kind}, concurrent detail candidate): merges detail-observed candidate arriving during create recovery without stranding phase`, async () => {
      const h = realTransportHarness();
      h.controller.syncBoundary(ADMIN_SESSION);
      h.requests[0].response.resolve(
        Response.json([makeCategory("1", "Existing")]),
      );
      h.requests[1].response.resolve(
        Response.json([makePetType("1", "Existing")]),
      );
      await whenController(
        h.controller,
        (s) =>
          s.serviceCategoriesState.status === "ready" &&
          s.petTypesState.status === "ready",
      );

      // Uncertain POST
      h.controller.openCreateDialog(kind);
      h.controller.updateCreateDraftField(kind, "name", "Dental");
      const post = h.controller.submitCreate(kind);
      h.requests[2].response.reject(new TypeError("network drop"));
      await post;
      h.controller.closeCreateDialog();

      // Open record #20 (starts detail GET requests[3]) AND start create recovery (requests[4]) while detail GET is still in-flight
      h.controller.openRecord(kind, "20");
      assert.equal(h.requests[3].method, "GET");
      const recovery = h.controller.reconcileCreateUnknown(kind);
      assert.equal(h.requests[4].method, "GET");
      assert.equal(
        h.controller.getSnapshot().createDrafts[kind].phase,
        "reconciling",
      );
      const entryBeforeDetail = h.controller.getSnapshot().pendingCreates[kind];
      assert.ok(entryBeforeDetail);

      // Detail GET #20 resolves FIRST while create recovery is waiting -> replaces pendingCreates[kind]
      h.requests[3].response.resolve(Response.json(makeItem("20", "Dental")));
      await whenController(h.controller, (s) => s.detailState.status === "ready");
      assert.notEqual(
        h.controller.getSnapshot().pendingCreates[kind],
        entryBeforeDetail,
        "detail GET candidate must replace pending entry while recovery waits",
      );
      assert.equal(
        h.controller.getSnapshot().pendingCreates[kind]?.candidateIds.has("20"),
        true,
      );

      // Now recovery resolves with candidate #22 -> must merge #20 + #22 and exit reconciling
      const off = h.onRequest((req, index) => {
        if (index === 5) {
          req.response.resolve(Response.json([makeItem("1", "Existing")]));
        }
      });
      h.requests[4].response.resolve(
        Response.json([makeItem("1", "Existing"), makeItem("22", "Dental")]),
      );
      await recovery;
      off();
      const ids = h.controller.getSnapshot().pendingCreates[kind]?.candidateIds;
      assert.equal(ids?.has("20"), true);
      assert.equal(ids?.has("22"), true);
      assert.equal(h.controller.getSnapshot().createDrafts[kind].phase, "unknown");
      assert.equal(
        h.requests.filter((r) => r.method === "POST").length,
        1,
        "recovery must never replay POST",
      );
    });

    for (const oldPrepSettlement of ["resolve", "reject"] as const) {
      it(`I-02 (${kind}, old prep ${oldPrepSettlement}): aborted old prep callback never resets newer prep phase, unlocks form/dialog, or alters POST payload`, async () => {
        const h = realTransportHarness();
        h.controller.syncBoundary(ADMIN_SESSION);
        h.requests[0].response.resolve(
          Response.json([makeCategory("1", "Existing")]),
        );
        h.requests[1].response.resolve(
          Response.json([makePetType("1", "Existing")]),
        );
        await whenController(
          h.controller,
          (s) =>
            s.serviceCategoriesState.status === "ready" &&
            s.petTypesState.status === "ready",
        );

        // Switch filter to INACTIVE so submitCreate must perform an unfiltered prep GET
        h.controller.setStatusFilter(kind, "INACTIVE");
        h.requests[2].response.resolve(Response.json([]));
        await whenController(
          h.controller,
          (s) =>
            (kind === "service-category"
              ? s.serviceCategoriesState.status
              : s.petTypesState.status) === "ready",
        );

        // Start old prep #1 ("Dental Old")
        h.controller.openCreateDialog(kind);
        h.controller.updateCreateDraftField(kind, "name", "Dental Old");
        if (kind === "service-category") {
          h.controller.updateCreateDraftField(kind, "description", "Desc Old");
        }
        const oldPrep = h.controller.submitCreate(kind);
        assert.equal(h.requests[3].method, "GET");
        assert.equal(
          h.controller.getSnapshot().createDrafts[kind].phase,
          "preparing",
        );

        // Same-identity 503 aborts old prep #1 and returns phase to idle; then session recovers
        h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
        assert.equal(h.requests[3].signal?.aborted, true);
        h.controller.syncBoundary(ADMIN_SESSION);

        // User edits fields to "Dental New" / "Desc New" and starts newer prep #2
        h.controller.updateCreateDraftField(kind, "name", "Dental New");
        if (kind === "service-category") {
          h.controller.updateCreateDraftField(kind, "description", "Desc New");
        }
        const newPrep = h.controller.submitCreate(kind);
        assert.equal(h.requests[4].method, "GET");
        assert.equal(
          h.controller.getSnapshot().createDrafts[kind].phase,
          "preparing",
        );

        // Old prep #1 settles late (resolve or reject) while prep #2 is active
        if (oldPrepSettlement === "resolve") {
          h.requests[3].response.resolve(
            Response.json([makeItem("1", "Existing")]),
          );
        } else {
          h.requests[3].response.reject(new TypeError("late old prep failure"));
        }
        await oldPrep;

        // New prep #2 MUST still own preparing phase, locking form edits and dialog close!
        assert.equal(
          h.controller.getSnapshot().createDrafts[kind].phase,
          "preparing",
          "old prep settlement must not reset newer prep phase to idle",
        );
        assert.equal(h.controller.getSnapshot().createDrafts[kind].error, null);
        h.controller.updateCreateDraftField(kind, "name", "Tampered");
        assert.equal(
          h.controller.getSnapshot().createDrafts[kind].name,
          "Dental New",
          "form input must stay locked while newer prep is active",
        );
        h.controller.closeCreateDialog();
        assert.equal(
          h.controller.getSnapshot().activeCreateDialogKind,
          kind,
          "dialog close must stay blocked while newer prep is active",
        );

        // Now newer prep #2 resolves -> POST must dispatch with current attempt's payload
        const off = h.onRequest((req, index) => {
          if (index === 6) {
            req.response.resolve(Response.json([]));
          }
        });
        h.requests[4].response.resolve(
          Response.json([makeItem("1", "Existing")]),
        );
        await whenController(
          h.controller,
          (s) => s.createDrafts[kind].phase === "submitting",
        );
        assert.equal(h.requests[5].method, "POST");
        const sentBody = JSON.parse(h.requests[5].body ?? "{}");
        assert.equal(
          sentBody.name,
          "Dental New",
          "POST must send the current attempt's name",
        );
        if (kind === "service-category") {
          assert.equal(
            sentBody.description,
            "Desc New",
            "POST must send the current attempt's description",
          );
        }
        h.requests[5].response.resolve(
          Response.json(makeItem("9", "Dental New"), { status: 201 }),
        );
        await newPrep;
        off();
        assert.equal(
          h.requests.filter((r) => r.method === "POST").length,
          1,
        );
      });
    }

    for (const boundaryLoss of ["identity-switch", "lost-fetch-503"] as const) {
      it(`I-02 (${kind}, ${boundaryLoss}): late prep resolution never dispatches old POST even if transport ignores abort`, async () => {
        const oldPrepDeferred = deferred<AdminServiceCategory[] | AdminPetType[]>();
        let captureNextUnfiltered = false;
        let postCalls = 0;

        const controller = createAdminCategoriesController({
          api: {
            listAdminServiceCategories: async (q) => {
              if (!q?.status && kind === "service-category" && captureNextUnfiltered) {
                captureNextUnfiltered = false;
                return oldPrepDeferred.promise as Promise<AdminServiceCategory[]>;
              }
              return [];
            },
            getAdminServiceCategory: async (id) => makeCategory(id, "A"),
            createAdminServiceCategory: async () => {
              postCalls++;
              return makeCategory("9", "Dental");
            },
            updateAdminServiceCategory: async (id) => makeCategory(id, "A"),
            activateAdminServiceCategory: async (id) => makeCategory(id, "A"),
            deactivateAdminServiceCategory: async (id) => makeCategory(id, "A"),
            listAdminPetTypes: async (q) => {
              if (!q?.status && kind === "pet-type" && captureNextUnfiltered) {
                captureNextUnfiltered = false;
                return oldPrepDeferred.promise as Promise<AdminPetType[]>;
              }
              return [];
            },
            getAdminPetType: async (id) => makePetType(id, "Dog"),
            createAdminPetType: async () => {
              postCalls++;
              return makePetType("9", "Hamster");
            },
            updateAdminPetType: async (id) => makePetType(id, "Dog"),
            activateAdminPetType: async (id) => makePetType(id, "Dog"),
            deactivateAdminPetType: async (id) => makePetType(id, "Dog"),
          },
          runBootstrap: async () => {},
        });

        controller.syncBoundary(ADMIN_SESSION);
        controller.setStatusFilter(kind, "INACTIVE");
        await whenController(
          controller,
          (s) =>
            (kind === "service-category"
              ? s.serviceCategoriesState.status
              : s.petTypesState.status) === "ready",
        );

        controller.openCreateDialog(kind);
        controller.updateCreateDraftField(kind, "name", "ShouldNotPost");
        captureNextUnfiltered = true;
        const prepPromise = controller.submitCreate(kind);
        assert.equal(controller.getSnapshot().createDrafts[kind].phase, "preparing");

        if (boundaryLoss === "identity-switch") {
          controller.syncBoundary(ADMIN_SESSION_2);
          await whenController(
            controller,
            (s) =>
              s.serviceCategoriesState.status === "ready" &&
              s.petTypesState.status === "ready",
          );
        } else {
          controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
        }
        const beforeLatePrep = controller.getSnapshot();

        // Old prep resolves late despite abort -> must NOT dispatch POST or alter state!
        oldPrepDeferred.resolve([]);
        await prepPromise;

        assert.equal(postCalls, 0, `${boundaryLoss} during prep must block POST`);
        assert.equal(
          controller.getSnapshot(),
          beforeLatePrep,
          "late prep callback must not emit or alter state",
        );
      });
    }
  }

  for (const oldDetailOutcome of ["resolve", "reject"] as const) {
    it(`I-03 (404 recovery + failed list refresh, old detail ${oldDetailOutcome}): older detail GET never overwrites recovery 404 or restores stale summary`, async (t) => {
      const h = realTransportHarness();
      h.controller.syncBoundary(ADMIN_SESSION);
      h.requests[0].response.resolve(
        Response.json([makeCategory("1", "Existing", "Old Secret Desc")]),
      );
      h.requests[1].response.resolve(Response.json([]));
      await whenController(
        h.controller,
        (s) =>
          s.serviceCategoriesState.status === "ready" &&
          s.petTypesState.status === "ready",
      );

      // Make service-category:1 pending uncertain via update
      h.controller.openRecord("service-category", "1");
      h.requests[2].response.resolve(
        Response.json(makeCategory("1", "Existing", "Old Secret Desc")),
      );
      await whenController(h.controller, (s) => s.detailState.status === "ready");
      h.controller.beginEdit("service-category", "1");
      h.controller.updateEditDraftField("service-category", "name", "Renamed");
      const patch = h.controller.submitUpdate("service-category", "1");
      h.requests[3].response.reject(new TypeError("simulated network drop"));
      await patch;

      // Close and reopen uncertain record -> launches older detail GET (requests[4])
      h.controller.closeRecord();
      h.controller.openRecord("service-category", "1");
      assert.equal(h.requests[4].method, "GET");

      // Start recovery (requests[5]) while requests[4] is still pending
      const off = h.onRequest((req, index) => {
        if (index === 6) {
          // List refresh fails, leaving stale "Existing" row in serviceCategoriesState.data
          req.response.reject(new TypeError("list unavailable"));
        }
      });
      const recovery = h.controller.reconcileRecordUnknown("service-category", "1");
      assert.equal(h.requests[5].method, "GET");
      h.requests[5].response.resolve(
        Response.json({ code: "SERVICE_CATEGORY_NOT_FOUND" }, { status: 404 }),
      );
      await recovery;
      off();
      assert.equal(h.controller.getSnapshot().detailState.status, "not-found");
      assert.equal(h.controller.getSnapshot().detailState.data, null);
      assert.equal(
        h.controller.getSnapshot().serviceCategoriesState.status,
        "error",
      );
      assert.equal(
        h.controller.getSnapshot().serviceCategoriesState.data?.length,
        1,
        "stale list snapshot remains from before failed refresh",
      );

      // Older detail GET (requests[4]) settles AFTER recovery 404
      if (oldDetailOutcome === "resolve") {
        h.requests[4].response.resolve(
          Response.json(makeCategory("1", "Existing", "Old Secret Desc")),
        );
      } else {
        h.requests[4].response.reject(new TypeError("old detail failed"));
      }
      await h.requests[4].settled;
      await new Promise<void>((resolve) => setImmediate(resolve));

      const finalState = h.controller.getSnapshot();
      assert.equal(
        finalState.detailState.status,
        "not-found",
        "older detail GET must never overwrite newer recovery 404",
      );
      assert.equal(finalState.detailState.data, null);
      assert.equal(
        h.controller.getRecordWriteLock("service-category", "1"),
        "pending-record-uncertain",
        "uncertain lock must remain active",
      );

      // Render actual page UI and verify stale summary is NOT rendered
      const rendered = renderCategoriesPage(h.controller, t);
      const dialogHtml = rendered.html.split("<dialog")[1].split("</dialog>")[0];
      assert.ok(
        dialogHtml.includes(
          vi.admin.categories.live.serviceCategories.detailNotFoundTitle,
        ),
      );
      assert.equal(
        dialogHtml.includes("Old Secret Desc"),
        false,
        "stale summary description must not appear after recovery 404",
      );
      assert.equal(
        dialogHtml.includes(">Existing<"),
        false,
        "stale summary name must not appear after recovery 404",
      );
      assert.ok(
        dialogHtml.includes(vi.admin.categories.live.uncertain.reconcileButton),
      );
    });
  }

  for (const observedKind of ["source-observed", "target-observed"] as const) {
    for (const oldDetailOutcome of ["resolve", "reject"] as const) {
      it(`I-03 (${observedKind}, old detail ${oldDetailOutcome}): older detail GET settling late never overwrites newer recovery observation`, async () => {
        const h = realTransportHarness();
        h.controller.syncBoundary(ADMIN_SESSION);
        h.requests[0].response.resolve(Response.json([]));
        h.requests[1].response.resolve(
          Response.json([makePetType("5", "Dog", "ACTIVE")]),
        );
        await whenController(
          h.controller,
          (s) =>
            s.serviceCategoriesState.status === "ready" &&
            s.petTypesState.status === "ready",
        );

        // Make pet-type:5 pending uncertain via deactivate
        h.controller.openRecord("pet-type", "5");
        h.requests[2].response.resolve(
          Response.json(makePetType("5", "Dog", "ACTIVE")),
        );
        await whenController(h.controller, (s) => s.detailState.status === "ready");
        h.controller.beginStatusAction("pet-type", "5", "deactivate");
        const patch = h.controller.submitStatusAction(
          "pet-type",
          "5",
          "deactivate",
        );
        h.requests[3].response.reject(new TypeError("network drop"));
        await patch;

        // Reopen -> older detail GET requests[4] in-flight
        h.controller.closeRecord();
        h.controller.openRecord("pet-type", "5");
        assert.equal(h.requests[4].method, "GET");

        // Recovery requests[5] returns source (ACTIVE) or target (INACTIVE)
        const observedStatus =
          observedKind === "source-observed" ? "ACTIVE" : "INACTIVE";
        const observedName =
          observedKind === "source-observed" ? "Dog Source" : "Dog Target";
        const off = h.onRequest((req, index) => {
          if (index === 6) {
            req.response.resolve(
              Response.json([makePetType("5", observedName, observedStatus)]),
            );
          }
        });
        const recovery = h.controller.reconcileRecordUnknown("pet-type", "5");
        h.requests[5].response.resolve(
          Response.json(makePetType("5", observedName, observedStatus)),
        );
        await recovery;
        off();
        assert.equal(
          h.controller.getSnapshot().recordObservations["pet-type:5"]?.outcome,
          observedKind,
        );

        // Older detail GET settles late -> must NOT overwrite recovery observation
        if (oldDetailOutcome === "resolve") {
          h.requests[4].response.resolve(
            Response.json(makePetType("5", "Stale Dog", "ACTIVE")),
          );
        } else {
          h.requests[4].response.reject(new TypeError("old detail failed"));
        }
        await h.requests[4].settled;
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(h.controller.getSnapshot().detailState.status, "ready");
        assert.equal(
          h.controller.getSnapshot().detailState.data?.item.name,
          observedName,
          "older detail GET must not overwrite newer recovery observation",
        );
        assert.equal(
          h.controller.getRecordWriteLock("pet-type", "5"),
          "pending-record-uncertain",
        );
      });
    }
  }

  it("I-03 (old target & old identity detail GET): late old detail GET never affects new target or new identity", async () => {
    const h = realTransportHarness();
    h.controller.syncBoundary(ADMIN_SESSION);
    h.requests[0].response.resolve(
      Response.json([
        makeCategory("1", "Cat One"),
        makeCategory("2", "Cat Two"),
      ]),
    );
    h.requests[1].response.resolve(Response.json([]));
    await whenController(
      h.controller,
      (s) =>
        s.serviceCategoriesState.status === "ready" &&
        s.petTypesState.status === "ready",
    );

    // Open target #1 -> switch to target #2 before #1 resolves
    h.controller.openRecord("service-category", "1");
    assert.equal(h.requests[2].method, "GET");
    h.controller.openRecord("service-category", "2");
    assert.equal(h.requests[2].signal?.aborted, true);
    assert.equal(h.requests[3].method, "GET");
    h.requests[3].response.resolve(Response.json(makeCategory("2", "Cat Two")));
    await whenController(h.controller, (s) => s.detailState.status === "ready");
    const target2Snapshot = h.controller.getSnapshot();

    // Old target #1 rejects late -> must not alter target #2
    h.requests[2].response.reject(new TypeError("old target fail"));
    await h.requests[2].settled;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(h.controller.getSnapshot(), target2Snapshot);

    // Now open target #1 again, then switch identity to ADMIN_SESSION_2
    h.controller.openRecord("service-category", "1");
    const oldIdentityDetailReq = h.requests[4];
    h.cache.changeSession("admin:9002");
    h.controller.syncBoundary(ADMIN_SESSION_2);
    assert.equal(oldIdentityDetailReq.signal?.aborted, true);
    // Resolve identity 2 initial list loads
    h.requests[5].response.resolve(Response.json([makeCategory("9", "ID2 Cat")]));
    h.requests[6].response.resolve(Response.json([]));
    await whenController(
      h.controller,
      (s) =>
        s.serviceCategoriesState.status === "ready" &&
        s.petTypesState.status === "ready",
    );
    const id2Snapshot = h.controller.getSnapshot();

    // Old identity detail GET resolves late -> must not populate identity 2 detailState
    oldIdentityDetailReq.response.resolve(
      Response.json(makeCategory("1", "Leaked ID1 Cat")),
    );
    await oldIdentityDetailReq.settled;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(h.controller.getSnapshot(), id2Snapshot);
    assert.equal(h.controller.getSnapshot().detailState.data, null);
  });
});

describe("R-01 Admin Categories detail recovery after 503 during uncertain reconcile", () => {
  const STAFF_SESSION: RoleSessionSnapshot = {
    status: "authenticated",
    session: {
      generation: "gen-staff-r01",
      user: {
        id: "9001",
        role: "PROVIDER_STAFF",
        fullName: "Staff QA",
        email: "staff@pawflow.test",
        phone: null,
      },
    },
  };

  for (const kind of ["service-category", "pet-type"] as const) {
    const makeItem = (
      id: string,
      name: string,
      status: "ACTIVE" | "INACTIVE" = "ACTIVE",
    ) =>
      kind === "service-category"
        ? makeCategory(id, name, "Mô tả ban đầu", status)
        : makePetType(id, name, status);

    async function setupInterruptedDetailRecovery(
      mode: "update" | "status" = "update",
    ) {
      const h = realTransportHarness();
      h.controller.syncBoundary(ADMIN_SESSION);
      h.requests[0].response.resolve(
        Response.json([
          makeCategory("1", "Existing", "Mô tả ban đầu", "ACTIVE"),
          makeCategory("2", "Second", "Mô tả 2", "ACTIVE"),
        ]),
      );
      h.requests[1].response.resolve(
        Response.json([
          makePetType("1", "Existing", "ACTIVE"),
          makePetType("2", "Second", "ACTIVE"),
        ]),
      );
      await whenController(
        h.controller,
        (s) =>
          s.serviceCategoriesState.status === "ready" &&
          s.petTypesState.status === "ready",
      );

      // 1. Open record #1 and create an uncertain mutation (PATCH update or status deactivate)
      h.controller.openRecord(kind, "1");
      h.requests[2].response.resolve(Response.json(makeItem("1", "Existing")));
      await whenController(h.controller, (s) => s.detailState.status === "ready");
      if (mode === "update") {
        h.controller.beginEdit(kind, "1");
        h.controller.updateEditDraftField(kind, "name", "Renamed");
        const patch = h.controller.submitUpdate(kind, "1");
        assert.equal(h.requests[3].method, "PATCH");
        h.requests[3].response.reject(new TypeError("simulated network drop"));
        await patch;
      } else {
        h.controller.beginStatusAction(kind, "1", "deactivate");
        const patch = h.controller.submitStatusAction(kind, "1", "deactivate");
        assert.equal(h.requests[3].method, "PATCH");
        h.requests[3].response.reject(new TypeError("simulated network drop"));
        await patch;
      }
      assert.equal(
        h.controller.getRecordWriteLock(kind, "1"),
        "pending-record-uncertain",
      );

      // 2. Close & reopen record #1 -> older detail GET (requests[4]) is in-flight
      h.controller.closeRecord();
      h.controller.openRecord(kind, "1");
      const oldDetailReq = h.requests[4];
      assert.equal(oldDetailReq.method, "GET");
      assert.equal(h.controller.getSnapshot().detailState.status, "loading");
      assert.equal(h.controller.getSnapshot().detailState.data, null);

      // 3. Start recovery -> cancels older detail GET (requests[4]) and starts recovery GET (requests[5])
      const recoveryPromise = h.controller.reconcileRecordUnknown(kind, "1");
      const oldRecoveryReq = h.requests[5];
      assert.equal(
        oldDetailReq.signal?.aborted,
        true,
        "starting recovery must abort the superseded detail GET",
      );
      assert.equal(oldRecoveryReq.method, "GET");

      return { h, oldDetailReq, oldRecoveryReq, recoveryPromise };
    }

    for (const lateOldSettlement of ["resolve", "reject"] as const) {
      it(`R-01 (${kind}, late old callbacks ${lateOldSettlement}): 503 during recovery auto-resumes detail GET on same-identity return without replay, stale overwrite, or sync loop`, async (t) => {
        const { h, oldDetailReq, oldRecoveryReq, recoveryPromise } =
          await setupInterruptedDetailRecovery("update");

        // 4. Same-identity 503 interrupts recovery -> uncertain lock stays, no PATCH replay
        h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
        assert.equal(oldRecoveryReq.signal?.aborted, true);
        assert.equal(h.controller.getSnapshot().detailState.status, "idle");
        assert.equal(h.controller.getSnapshot().detailState.data, null);
        assert.equal(
          h.controller.getRecordWriteLock(kind, "1"),
          "pending-record-uncertain",
          "503 must preserve uncertain record lock",
        );
        assert.equal(
          h.requests.filter((r) => r.method === "PATCH").length,
          1,
          "503 must never replay uncertain PATCH",
        );

        // 5. Same identity becomes authorized again while target #1 is still selected -> MUST auto-resume 1 new detail GET
        const countBeforeReturn = h.requests.length;
        h.controller.syncBoundary(ADMIN_SESSION);
        assert.equal(
          h.requests.length - countBeforeReturn,
          1,
          "authorized same-identity return must automatically dispatch 1 new detail GET",
        );
        const resumedDetailReq = h.requests[countBeforeReturn];
        assert.equal(resumedDetailReq.method, "GET");
        assert.equal(
          h.requests.filter((r) => r.method === "PATCH").length,
          1,
          "authorized return must never replay uncertain PATCH",
        );
        assert.equal(h.controller.getSnapshot().detailState.status, "loading");

        // Repeated identical syncBoundary calls while resumed GET is in-flight must NOT duplicate requests or loop
        h.controller.syncBoundary(ADMIN_SESSION);
        h.controller.syncBoundary(ADMIN_SESSION);
        assert.equal(
          h.requests.length,
          countBeforeReturn + 1,
          "repeated syncBoundary calls must not dispatch duplicate detail GETs",
        );

        // Old cancelled detail GET and old aborted recovery GET settle late -> must NOT overwrite or clear resumed request
        if (lateOldSettlement === "resolve") {
          oldDetailReq.response.resolve(
            Response.json(makeItem("1", "Late Stale Detail")),
          );
          oldRecoveryReq.response.resolve(
            Response.json(makeItem("1", "Late Stale Recovery")),
          );
        } else {
          oldDetailReq.response.reject(new TypeError("late old detail fail"));
          oldRecoveryReq.response.reject(
            new TypeError("late old recovery fail"),
          );
        }
        await Promise.all([
          oldDetailReq.settled,
          oldRecoveryReq.settled,
          recoveryPromise,
        ]);
        await new Promise<void>((resolve) => setImmediate(resolve));

        assert.equal(
          h.controller.getSnapshot().detailState.status,
          "loading",
          "late old callbacks must not disturb resumed loading detail GET",
        );
        assert.equal(h.controller.getSnapshot().detailState.data, null);

        // UI while resumed GET is loading shows loading indicator & keeps manual reconcile + uncertain lock
        const loadingPage = renderCategoriesPage(h.controller, t);
        const loadingDialogHtml = loadingPage.html
          .split("<dialog")[1]
          .split("</dialog>")[0];
        assert.ok(
          loadingDialogHtml.includes(vi.admin.categories.live.detailLoading),
          "UI must show detail loading state after 503 recovery",
        );
        assert.ok(
          loadingDialogHtml.includes(
            vi.admin.categories.live.uncertain.reconcileButton,
          ),
        );

        // Resumed detail GET succeeds -> updates detailState accurately while preserving uncertain lock
        resumedDetailReq.response.resolve(
          Response.json(makeItem("1", "Fresh Detail After 503")),
        );
        await whenController(
          h.controller,
          (s) => s.detailState.status === "ready",
        );
        assert.equal(
          h.controller.getSnapshot().detailState.data?.item.name,
          "Fresh Detail After 503",
        );
        assert.equal(
          h.controller.getRecordWriteLock(kind, "1"),
          "pending-record-uncertain",
        );

        // Further syncBoundary calls after ready must NOT re-trigger GET
        const countAfterReady = h.requests.length;
        h.controller.syncBoundary(ADMIN_SESSION);
        h.controller.syncBoundary(ADMIN_SESSION);
        assert.equal(h.requests.length, countAfterReady);
      });
    }

    it(`R-01 (${kind}, interruptForHide + error & manual retry): old callbacks during 503 never wipe recovery state, failed resumed GET exits loading without loop and allows retryDetail`, async (t) => {
      const { h, oldDetailReq, oldRecoveryReq, recoveryPromise } =
        await setupInterruptedDetailRecovery("status");

      // Simulate React <Activity mode="hidden"> hide effect followed by same-identity 503 boundary
      h.controller.interruptForHide();
      h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
      assert.equal(oldRecoveryReq.signal?.aborted, true);
      assert.equal(h.controller.getSnapshot().detailState.status, "idle");

      // Old callbacks/finally finish WHILE STILL IN 503 -> must NOT erase pending recovery info!
      oldDetailReq.response.reject(new TypeError("old detail aborted"));
      oldRecoveryReq.response.resolve(
        Response.json(makeItem("1", "Late Recovery During 503")),
      );
      await Promise.all([
        oldDetailReq.settled,
        oldRecoveryReq.settled,
        recoveryPromise,
      ]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(h.controller.getSnapshot().detailState.status, "idle");
      assert.equal(h.controller.getSnapshot().detailState.data, null);

      // Same-identity authorized return still resumes 1 new detail GET
      const countBeforeReturn = h.requests.length;
      h.controller.syncBoundary(ADMIN_SESSION);
      assert.equal(
        h.requests.length - countBeforeReturn,
        1,
        "old callbacks settling during 503 must not erase detail recovery",
      );
      const resumedReq = h.requests[countBeforeReturn];
      assert.equal(resumedReq.method, "GET");

      // New detail GET fails -> exits loading to error, does NOT auto-loop on syncBoundary, allows manual retryDetail()
      resumedReq.response.reject(new TypeError("resumed detail network fail"));
      await resumedReq.settled;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(h.controller.getSnapshot().detailState.status, "error");
      assert.equal(
        h.controller.getSnapshot().detailState.error?.code,
        "NETWORK_ERROR",
      );

      const errorPage = renderCategoriesPage(h.controller, t);
      const errorDialogHtml = errorPage.html
        .split("<dialog")[1]
        .split("</dialog>")[0];
      assert.ok(
        errorDialogHtml.includes(vi.admin.categories.live.retryDetail),
        "failed resumed detail GET must expose retryDetail button",
      );

      // Repeated syncBoundary on error must NOT auto-refetch / loop
      const countAtError = h.requests.length;
      h.controller.syncBoundary(ADMIN_SESSION);
      h.controller.syncBoundary(ADMIN_SESSION);
      assert.equal(h.requests.length, countAtError);

      // Manual retryDetail works and populates ready detail
      const retryPromise = h.controller.retryDetail();
      assert.equal(h.requests.length, countAtError + 1);
      h.requests[countAtError].response.resolve(
        Response.json(makeItem("1", "Recovered On Manual Retry")),
      );
      await retryPromise;
      assert.equal(h.controller.getSnapshot().detailState.status, "ready");
      assert.equal(
        h.controller.getSnapshot().detailState.data?.item.name,
        "Recovered On Manual Retry",
      );
      assert.equal(h.requests.filter((r) => r.method === "PATCH").length, 1);
    });

    it(`R-01 (${kind}, close/identity/logout/role/target changes during or after 503): never reloads closed or stale target`, async () => {
      // Case 1: closeRecord() during 503 -> authorized return does NOT reload old target #1
      {
        const { h, oldDetailReq, oldRecoveryReq, recoveryPromise } =
          await setupInterruptedDetailRecovery("update");
        h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
        h.controller.closeRecord();
        assert.equal(h.controller.getSnapshot().selectedTarget, null);
        const beforeReturn = h.requests.length;
        h.controller.syncBoundary(ADMIN_SESSION);
        assert.equal(
          h.requests.length,
          beforeReturn,
          "closing target during 503 must cancel pending detail recovery",
        );
        oldDetailReq.response.reject(new TypeError("aborted"));
        oldRecoveryReq.response.reject(new TypeError("aborted"));
        await Promise.all([
          oldDetailReq.settled,
          oldRecoveryReq.settled,
          recoveryPromise,
        ]);
      }

      // Case 2: identity switch during 503 -> Identity 2 loads only its own lists (no detail GET for old #1)
      {
        const { h, oldDetailReq, oldRecoveryReq, recoveryPromise } =
          await setupInterruptedDetailRecovery("update");
        h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
        const beforeSwitch = h.requests.length;
        h.cache.changeSession("admin:9002");
        h.controller.syncBoundary(ADMIN_SESSION_2);
        const newReqs = h.requests.slice(beforeSwitch);
        assert.equal(
          newReqs.length,
          2,
          "identity switch during 503 must only fetch Identity 2 lists, never old target detail",
        );
        assert.equal(
          newReqs.some((r) => r.url.endsWith("/1")),
          false,
        );
        assert.equal(h.controller.getSnapshot().selectedTarget, null);
        assert.equal(h.controller.getSnapshot().detailState.data, null);
        newReqs[0].response.resolve(Response.json([]));
        newReqs[1].response.resolve(Response.json([]));
        oldDetailReq.response.reject(new TypeError("aborted"));
        oldRecoveryReq.response.reject(new TypeError("aborted"));
        await Promise.all([
          oldDetailReq.settled,
          oldRecoveryReq.settled,
          recoveryPromise,
        ]);
      }

      // Case 3: logout during 503 -> re-login as same admin loads only lists (no detail GET for old #1)
      {
        const { h, oldDetailReq, oldRecoveryReq, recoveryPromise } =
          await setupInterruptedDetailRecovery("update");
        h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
        h.controller.syncBoundary({ status: "anonymous", session: null });
        const beforeRelogin = h.requests.length;
        h.controller.syncBoundary(ADMIN_SESSION);
        const reloginReqs = h.requests.slice(beforeRelogin);
        assert.equal(reloginReqs.length, 2);
        assert.equal(
          reloginReqs.some((r) => r.url.endsWith("/1")),
          false,
          "logout during 503 must clear pending detail recovery",
        );
        reloginReqs[0].response.resolve(Response.json([]));
        reloginReqs[1].response.resolve(Response.json([]));
        oldDetailReq.response.reject(new TypeError("aborted"));
        oldRecoveryReq.response.reject(new TypeError("aborted"));
        await Promise.all([
          oldDetailReq.settled,
          oldRecoveryReq.settled,
          recoveryPromise,
        ]);
      }

      // Case 4: wrong role during 503 -> returning to ADMIN loads only lists (no detail GET for old #1)
      {
        const { h, oldDetailReq, oldRecoveryReq, recoveryPromise } =
          await setupInterruptedDetailRecovery("update");
        h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
        h.controller.syncBoundary(STAFF_SESSION);
        const beforeAdminReturn = h.requests.length;
        h.controller.syncBoundary(ADMIN_SESSION);
        const adminReqs = h.requests.slice(beforeAdminReturn);
        assert.equal(adminReqs.length, 2);
        assert.equal(
          adminReqs.some((r) => r.url.endsWith("/1")),
          false,
          "wrong role during 503 must clear pending detail recovery",
        );
        adminReqs[0].response.resolve(Response.json([]));
        adminReqs[1].response.resolve(Response.json([]));
        oldDetailReq.response.reject(new TypeError("aborted"));
        oldRecoveryReq.response.reject(new TypeError("aborted"));
        await Promise.all([
          oldDetailReq.settled,
          oldRecoveryReq.settled,
          recoveryPromise,
        ]);
      }

      // Case 5: switching to target #2 right after return aborts #1's resumed GET and prevents #1 from overwriting #2
      {
        const { h, oldDetailReq, oldRecoveryReq, recoveryPromise } =
          await setupInterruptedDetailRecovery("update");
        h.controller.syncBoundary({ ...ADMIN_SESSION, status: "error" });
        const beforeReturn = h.requests.length;
        h.controller.syncBoundary(ADMIN_SESSION);
        const resumedReq1 = h.requests[beforeReturn];
        assert.ok(resumedReq1, "expected resumed GET for #1 before target switch");

        h.controller.openRecord(kind, "2");
        assert.equal(
          resumedReq1.signal?.aborted,
          true,
          "switching to target #2 must abort resumed GET for #1",
        );
        const req2 = h.requests[beforeReturn + 1];
        assert.ok(req2.url.endsWith("/2"));
        req2.response.resolve(Response.json(makeItem("2", "Target Two Ready")));
        await whenController(h.controller, (s) => s.detailState.status === "ready");

        // Late resolution of #1's aborted GET must not overwrite #2
        resumedReq1.response.resolve(Response.json(makeItem("1", "Stale One")));
        oldDetailReq.response.reject(new TypeError("aborted"));
        oldRecoveryReq.response.reject(new TypeError("aborted"));
        await Promise.all([
          resumedReq1.settled,
          oldDetailReq.settled,
          oldRecoveryReq.settled,
          recoveryPromise,
        ]);
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(
          h.controller.getSnapshot().detailState.data?.item.id,
          "2",
        );
        assert.equal(
          h.controller.getSnapshot().detailState.data?.item.name,
          "Target Two Ready",
        );
      }
    });
  }
});

describe("PROD-02 IME composition guards on Admin Master-Data Create/Edit forms", () => {
  type CapturedEl = ReactElement<Record<string, unknown>>;

  function collectElements(node: unknown, out: CapturedEl[] = []): CapturedEl[] {
    if (Array.isArray(node)) {
      for (const child of node) collectElements(child, out);
      return out;
    }
    if (isValidElement(node)) {
      const el = node as CapturedEl;
      out.push(el);
      if (el.props && "children" in el.props) {
        collectElements(el.props.children, out);
      }
    }
    return out;
  }

  function createStatefulHookHarness(t: TestContext) {
    const reactMod = createRequire(__filename)("react") as {
      useRef: <T>(initial: T) => { current: T };
      useState: <T>(initial: T | (() => T)) => [T, (next: T | ((prev: T) => T)) => void];
      useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => void;
      useId: () => string;
    };
    const slots: unknown[] = [];
    let cursor = 0;
    let idSeq = 0;
    const pendingEffects: Array<{
      slotIdx: number;
      effect: () => void | (() => void);
      deps: readonly unknown[] | undefined;
    }> = [];

    t.mock.method(reactMod, "useId", () => {
      const idx = cursor++;
      if (idx >= slots.length) slots[idx] = `test-id-${++idSeq}`;
      return slots[idx] as string;
    });
    t.mock.method(reactMod, "useRef", <T,>(initial: T) => {
      const idx = cursor++;
      if (idx >= slots.length) slots[idx] = { current: initial };
      return slots[idx] as { current: T };
    });
    t.mock.method(reactMod, "useState", <T,>(initial: T | (() => T)) => {
      const idx = cursor++;
      if (idx >= slots.length) {
        slots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        slots[idx] =
          typeof next === "function"
            ? (next as (prev: T) => T)(slots[idx] as T)
            : next;
      };
      return [slots[idx] as T, setState] as [T, (next: T | ((prev: T) => T)) => void];
    });
    t.mock.method(
      reactMod,
      "useEffect",
      (effect: () => void | (() => void), deps?: readonly unknown[]) => {
        const idx = cursor++;
        const prev = slots[idx] as
          | { deps?: readonly unknown[]; cleanup?: void | (() => void) }
          | undefined;
        const depsChanged =
          !prev ||
          deps === undefined ||
          prev.deps === undefined ||
          deps.length !== prev.deps.length ||
          deps.some((d, i) => !Object.is(d, prev.deps![i]));
        if (depsChanged) {
          pendingEffects.push({ slotIdx: idx, effect, deps });
        }
      },
    );

    function flushEffects() {
      while (pendingEffects.length > 0) {
        const item = pendingEffects.shift()!;
        const prev = slots[item.slotIdx] as
          | { deps?: readonly unknown[]; cleanup?: void | (() => void) }
          | undefined;
        if (typeof prev?.cleanup === "function") prev.cleanup();
        const cleanup = item.effect();
        slots[item.slotIdx] = { deps: item.deps, cleanup };
      }
    }

    return {
      render<T>(fn: () => T): { tree: T; elements: CapturedEl[] } {
        cursor = 0;
        const tree = fn();
        flushEffects();
        return { tree, elements: collectElements(tree) };
      },
    };
  }

  function makeKeyEvent(
    key: string,
    opts?: { isComposing?: boolean; keyCode?: number; shiftKey?: boolean },
  ) {
    let defaultPrevented = false;
    const keyCode = opts?.keyCode ?? (key === "Enter" ? 13 : 0);
    return {
      key,
      keyCode,
      shiftKey: Boolean(opts?.shiftKey),
      nativeEvent: {
        isComposing: Boolean(opts?.isComposing),
        keyCode,
      },
      preventDefault() {
        defaultPrevented = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
    };
  }

  function makeSubmitEvent() {
    let defaultPrevented = false;
    return {
      preventDefault() {
        defaultPrevented = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
    };
  }

  function bindControllerHook(
    controller: ReturnType<typeof createAdminCategoriesController>,
    t: TestContext,
  ) {
    t.mock.method(categoriesHook, "useAdminCategories", () => {
      const state = controller.getSnapshot();
      const pendingRecordList = listPendingUncertain(
        state.pendingRecordUncertain,
        state.boundary.identity,
      );
      const pendingCreateList = [
        state.pendingCreates["service-category"],
        state.pendingCreates["pet-type"],
      ].filter(
        (entry): entry is NonNullable<typeof entry> =>
          entry !== null && entry.identity === state.boundary.identity,
      );
      return {
        ...state,
        ...controller,
        summaryRecord: null,
        pendingRecordUncertainMap: state.pendingRecordUncertain,
        pendingRecordList,
        pendingRecordKeys: new Set(pendingRecordList.map((e) => e.key)),
        pendingCreateList,
        getCandidateIds: () => new Set<string>(),
        cooldownSeconds: 0,
        retryingSession: false,
        retrySession: async () => {},
      };
    });
  }

  for (const kind of ["service-category", "pet-type"] as const) {
    it(`Create ${kind}: guards composing Enter + submit (incl. unit compatibility keyCode=229 fallback, non-blocking Process/navigation, search ref isolation, button submit after compositionend, and stuck-composition lifecycle reset)`, async (t) => {
      const h = realTransportHarness();
      h.controller.syncBoundary(ADMIN_SESSION);
      h.requests[0].response.resolve(
        Response.json([makeCategory("1", "Existing Cat", "Desc")]),
      );
      h.requests[1].response.resolve(
        Response.json([makePetType("1", "Existing Pet")]),
      );
      await whenController(
        h.controller,
        (s) =>
          s.serviceCategoriesState.status === "ready" &&
          s.petTypesState.status === "ready",
      );

      bindControllerHook(h.controller, t);
      const harness = createStatefulHookHarness(t);

      h.controller.openCreateDialog(kind);
      h.controller.updateCreateDraftField(kind, "name", "Tên hợp lệ");
      if (kind === "service-category") {
        h.controller.updateCreateDraftField(kind, "description", "Mô tả ban đầu");
      }

      const renderForm = () => {
        const { elements } = harness.render(() => AdminCategoriesPage());
        const form = elements.find((e) => e.type === "form");
        const nameInput = elements.find(
          (e) => e.type === "input" && e.props.type === "text",
        );
        const searchInputs = elements.filter(
          (e) => e.type === "input" && e.props.type === "search",
        );
        const descTextarea = elements.find((e) => e.type === "textarea");
        const submitBtn = elements.find(
          (e) => e.type === "button" && e.props.type === "submit",
        );
        return { form, nameInput, searchInputs, descTextarea, submitBtn };
      };

      const f1 = renderForm();
      assert.ok(f1.form && f1.nameInput && f1.submitBtn);

      // Search input composition must NOT share ref or block Create form submit
      assert.ok(f1.searchInputs.length >= 2);
      (f1.searchInputs[0].props.onCompositionStart as () => void)();
      (f1.searchInputs[1].props.onCompositionStart as () => void)();
      const enterAfterSearchComp = makeKeyEvent("Enter", {
        isComposing: false,
        keyCode: 13,
      });
      (f1.nameInput.props.onKeyDown as (e: unknown) => void)(enterAfterSearchComp);
      assert.equal(
        enterAfterSearchComp.defaultPrevented,
        false,
        "search input composition must not block Create form Enter",
      );

      // 1. Keyboard guard during active composition
      (f1.nameInput.props.onCompositionStart as () => void)();
      const enterWhileComp = makeKeyEvent("Enter", {
        isComposing: true,
        keyCode: 13,
      });
      (f1.nameInput.props.onKeyDown as (e: unknown) => void)(enterWhileComp);
      assert.equal(
        enterWhileComp.defaultPrevented,
        true,
        "Enter during composition must be prevented",
      );

      // Non-blocking of IME typing Process/229 and navigation keys (Tab, Shift+Tab, Escape)
      const processKey = makeKeyEvent("Process", {
        isComposing: true,
        keyCode: 229,
      });
      (f1.nameInput.props.onKeyDown as (e: unknown) => void)(processKey);
      assert.equal(
        processKey.defaultPrevented,
        false,
        "Process/229 typing key must not be broadly blocked",
      );
      for (const navEvt of [
        makeKeyEvent("Tab", { isComposing: true }),
        makeKeyEvent("Tab", { isComposing: true, shiftKey: true }),
        makeKeyEvent("Escape", { isComposing: true }),
      ]) {
        (f1.nameInput.props.onKeyDown as (e: unknown) => void)(navEvt);
        assert.equal(navEvt.defaultPrevented, false);
      }

      // 2. Submit guard while composing -> 0 POST dispatched
      const postsBefore = h.requests.filter((r) => r.method === "POST").length;
      const blockedSubmit = makeSubmitEvent();
      (f1.form.props.onSubmit as (e: unknown) => void)(blockedSubmit);
      assert.equal(blockedSubmit.defaultPrevented, true);
      assert.equal(
        h.requests.filter((r) => r.method === "POST").length,
        postsBefore,
        "form onSubmit during active composition must not dispatch POST",
      );

      // 3. Re-render on draft update while composing must NOT reset composition ref
      h.controller.updateCreateDraftField(kind, "name", "Tên đang gõ");
      const f1b = renderForm();
      assert.ok(f1b.form && f1b.nameInput);
      (f1b.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
      assert.equal(
        h.requests.filter((r) => r.method === "POST").length,
        postsBefore,
        "draft re-render must not clear active composition guard",
      );

      // 4. End composition -> unit compatibility fallback (keyCode=229) vs valid Enter & button submit
      (f1b.nameInput.props.onCompositionEnd as () => void)();
      const legacyKeyCode229Enter = makeKeyEvent("Enter", {
        isComposing: false,
        keyCode: 229,
      });
      (f1b.nameInput.props.onKeyDown as (e: unknown) => void)(
        legacyKeyCode229Enter,
      );
      assert.equal(
        legacyKeyCode229Enter.defaultPrevented,
        true,
        "unit compatibility fallback: Enter with keyCode=229 must be prevented",
      );

      // Description textarea composition guard (service-category only) + no newline blocking
      if (kind === "service-category") {
        assert.ok(f1b.descTextarea);
        assert.equal(
          f1b.descTextarea.props.onKeyDown,
          undefined,
          "textarea must not intercept Enter/newlines via onKeyDown",
        );
        (f1b.descTextarea.props.onCompositionStart as () => void)();
        (f1b.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
        assert.equal(
          h.requests.filter((r) => r.method === "POST").length,
          postsBefore,
          "composing in description textarea must block form onSubmit",
        );
        (f1b.descTextarea.props.onCompositionEnd as () => void)();
      }

      // Valid Enter after compositionend is NOT blocked
      const validEnter = makeKeyEvent("Enter", {
        isComposing: false,
        keyCode: 13,
      });
      (f1b.nameInput.props.onKeyDown as (e: unknown) => void)(validEnter);
      assert.equal(validEnter.defaultPrevented, false);

      // Lifecycle check: stuck composition (no compositionend) MUST reset when dialog closes or switches kind/identity
      (f1b.nameInput.props.onCompositionStart as () => void)();
      h.controller.closeCreateDialog();
      harness.render(() => AdminCategoriesPage());
      h.controller.openCreateDialog(kind);
      h.controller.updateCreateDraftField(kind, "name", "Tên sau reopen");
      const f2 = renderForm();
      assert.ok(f2.form && f2.submitBtn);
      assert.equal(f2.submitBtn.props.disabled, false);

      // Normal button submit after lifecycle reset (and post-compositionend) dispatches exactly 1 POST
      (f2.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
      const postReqs = h.requests.filter((r) => r.method === "POST");
      assert.equal(
        postReqs.length,
        postsBefore + 1,
        "submit must succeed after dialog close/reopen without stuck composition",
      );
      assert.deepEqual(JSON.parse(postReqs[postReqs.length - 1].body!), {
        name: "Tên sau reopen",
        ...(kind === "service-category" ? { description: "Mô tả ban đầu" } : {}),
      });

      // Settle POST + list reload cleanly
      const createdPayload =
        kind === "service-category"
          ? makeCategory("99", "Tên sau reopen", "Mô tả ban đầu")
          : makePetType("99", "Tên sau reopen");
      postReqs[postReqs.length - 1].response.resolve(
        Response.json(createdPayload, { status: 201 }),
      );
      await whenController(
        h.controller,
        (s) => s.activeCreateDialogKind === null,
      );
      const reloadReq = h.requests[h.requests.length - 1];
      if (reloadReq?.method === "GET") {
        reloadReq.response.resolve(Response.json([createdPayload]));
      }
      await Promise.resolve();

      // Lifecycle check 2: stuck composition resets on kind switch and identity switch
      const otherKind: MasterDataKind =
        kind === "service-category" ? "pet-type" : "service-category";
      h.controller.openCreateDialog(kind);
      h.controller.updateCreateDraftField(kind, "name", "Before switch");
      const f3 = renderForm();
      assert.ok(f3.nameInput);
      (f3.nameInput.props.onCompositionStart as () => void)();
      h.controller.openCreateDialog(otherKind);
      h.controller.updateCreateDraftField(otherKind, "name", "Other kind name");
      const f4 = renderForm();
      assert.ok(f4.form);
      const postsBeforeOther = h.requests.filter((r) => r.method === "POST").length;
      (f4.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
      const postReqsOther = h.requests.filter((r) => r.method === "POST");
      assert.equal(
        postReqsOther.length,
        postsBeforeOther + 1,
        "switching create kind must reset stuck composition ref",
      );
      const otherCreated =
        otherKind === "service-category"
          ? makeCategory("100", "Other kind name", null)
          : makePetType("100", "Other kind name");
      postReqsOther[postReqsOther.length - 1].response.resolve(
        Response.json(otherCreated, { status: 201 }),
      );
      await whenController(
        h.controller,
        (s) => s.activeCreateDialogKind === null,
      );
      const otherReload = h.requests[h.requests.length - 1];
      if (otherReload?.method === "GET") {
        otherReload.response.resolve(Response.json([otherCreated]));
      }
      await Promise.resolve();

      // Lifecycle check 3: stuck composition resets on identity switch
      h.controller.openCreateDialog(kind);
      h.controller.updateCreateDraftField(kind, "name", "Admin 1 composing");
      const f5 = renderForm();
      assert.ok(f5.nameInput);
      (f5.nameInput.props.onCompositionStart as () => void)();
      const reqsBeforeId2 = h.requests.length;
      h.cache.changeSession("admin:9002");
      h.controller.syncBoundary(ADMIN_SESSION_2);
      harness.render(() => AdminCategoriesPage());
      h.controller.syncBoundary(ADMIN_SESSION_2);
      h.requests[reqsBeforeId2].response.resolve(
        Response.json([makeCategory("1", "Existing Cat", "Desc")]),
      );
      h.requests[reqsBeforeId2 + 1].response.resolve(
        Response.json([makePetType("1", "Existing Pet")]),
      );
      await whenController(
        h.controller,
        (s) =>
          s.serviceCategoriesState.status === "ready" &&
          s.petTypesState.status === "ready",
      );
      h.controller.openCreateDialog(kind);
      h.controller.updateCreateDraftField(kind, "name", "Admin 2 submit");
      const f6 = renderForm();
      assert.ok(f6.form);
      const postsBeforeId2 = h.requests.filter((r) => r.method === "POST").length;
      (f6.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
      assert.equal(
        h.requests.filter((r) => r.method === "POST").length,
        postsBeforeId2 + 1,
        "switching admin identity must reset stuck create composition ref",
      );
    });

    it(`Edit ${kind}: guards composing Enter + submit (incl. unit compatibility keyCode=229 fallback, non-blocking Process/navigation, button submit after compositionend, non-reset on record updates, and reset on cancel/target/identity change)`, (t) => {
      const harness = createStatefulHookHarness(t);
      const item1 =
        kind === "service-category"
          ? ({
              kind: "service-category" as const,
              item: makeCategory("10", "Original Cat", "Original desc"),
            })
          : ({
              kind: "pet-type" as const,
              item: makePetType("10", "Original Pet"),
            });
      const item1Refreshed =
        kind === "service-category"
          ? ({
              kind: "service-category" as const,
              item: makeCategory("10", "Original Cat", "Original desc"),
            })
          : ({
              kind: "pet-type" as const,
              item: makePetType("10", "Original Pet"),
            });
      const item2 =
        kind === "service-category"
          ? ({
              kind: "service-category" as const,
              item: makeCategory("20", "Second Cat", "Second desc"),
            })
          : ({
              kind: "pet-type" as const,
              item: makePetType("20", "Second Pet"),
            });

      let submitCalls = 0;
      const baseProps = (overrides?: Partial<Parameters<typeof AdminMasterDataDetails>[0]>) => ({
        kind,
        recordId: "10",
        summaryRecord: item1,
        detailState: {
          identity: "gen-admin-cat-1:9001:ADMIN",
          targetKey: `${kind}:10`,
          status: "ready" as const,
          data: item1,
          error: null,
        },
        draftState: {
          identity: "gen-admin-cat-1:9001:ADMIN",
          recordId: "10",
          phase: "editing" as const,
          name: "Updated Name",
          description: kind === "service-category" ? "Original desc" : "",
          statusAction: null,
          validationError: null,
          error: null,
          reconcileError: null,
        },
        pendingUncertainEntry: null,
        pendingCreateForCandidate: null,
        writeLockReason: null,
        feedback: null,
        cooldownSeconds: 0,
        locked: false,
        onRetryDetail: () => {},
        onBeginEdit: () => {},
        onUpdateEditField: () => {},
        onCancelDraft: () => {},
        onSubmitUpdate: () => {
          submitCalls += 1;
        },
        onBeginStatusAction: () => {},
        onSubmitStatusAction: () => {},
        onReconcileUnknown: () => {},
        ...overrides,
      });

      const renderEdit = (
        overrides?: Partial<Parameters<typeof AdminMasterDataDetails>[0]>,
      ) => {
        const { elements } = harness.render(() =>
          AdminMasterDataDetails(baseProps(overrides)),
        );
        const form = elements.find((e) => e.type === "form");
        const nameInput = elements.find(
          (e) => e.type === "input" && e.props.type === "text",
        );
        const descTextarea = elements.find((e) => e.type === "textarea");
        const submitBtn = elements.find(
          (e) => e.type === "button" && e.props.type === "submit",
        );
        return { form, nameInput, descTextarea, submitBtn };
      };

      const e1 = renderEdit();
      assert.ok(e1.form && e1.nameInput && e1.submitBtn);

      // 1. Keyboard guard during composition
      (e1.nameInput.props.onCompositionStart as () => void)();
      const enterComp = makeKeyEvent("Enter", {
        isComposing: true,
        keyCode: 13,
      });
      (e1.nameInput.props.onKeyDown as (e: unknown) => void)(enterComp);
      assert.equal(enterComp.defaultPrevented, true);

      // Process/229 & navigation keys are NOT blocked
      const processKey = makeKeyEvent("Process", {
        isComposing: true,
        keyCode: 229,
      });
      (e1.nameInput.props.onKeyDown as (e: unknown) => void)(processKey);
      assert.equal(processKey.defaultPrevented, false);
      for (const navEvt of [
        makeKeyEvent("Tab", { isComposing: true }),
        makeKeyEvent("Tab", { isComposing: true, shiftKey: true }),
        makeKeyEvent("Escape", { isComposing: true }),
      ]) {
        (e1.nameInput.props.onKeyDown as (e: unknown) => void)(navEvt);
        assert.equal(navEvt.defaultPrevented, false);
      }

      // 2. Submit guard while composing
      const blockedSubmit = makeSubmitEvent();
      (e1.form.props.onSubmit as (e: unknown) => void)(blockedSubmit);
      assert.equal(blockedSubmit.defaultPrevented, true);
      assert.equal(submitCalls, 0);

      // 3. Re-render with updated draft & refreshed record object MUST NOT clear active composition ref
      const e1b = renderEdit({
        summaryRecord: item1Refreshed,
        detailState: {
          identity: "gen-admin-cat-1:9001:ADMIN",
          targetKey: `${kind}:10`,
          status: "ready",
          data: item1Refreshed,
          error: null,
        },
        draftState: {
          identity: "gen-admin-cat-1:9001:ADMIN",
          recordId: "10",
          phase: "editing",
          name: "Updated Name Draft 2",
          description: kind === "service-category" ? "Original desc" : "",
          statusAction: null,
          validationError: null,
          error: null,
          reconcileError: null,
        },
      });
      assert.ok(e1b.form && e1b.nameInput && e1b.submitBtn);
      (e1b.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
      assert.equal(
        submitCalls,
        0,
        "record refresh / re-render must not reset active edit composition ref",
      );

      // 4. End composition -> compatibility fallback keyCode=229 + valid Enter + normal button submit
      (e1b.nameInput.props.onCompositionEnd as () => void)();
      const legacyEnter229 = makeKeyEvent("Enter", {
        isComposing: false,
        keyCode: 229,
      });
      (e1b.nameInput.props.onKeyDown as (e: unknown) => void)(legacyEnter229);
      assert.equal(legacyEnter229.defaultPrevented, true);

      if (kind === "service-category") {
        assert.ok(e1b.descTextarea);
        assert.equal(
          e1b.descTextarea.props.onKeyDown,
          undefined,
          "edit description textarea must not intercept Enter/newlines",
        );
        (e1b.descTextarea.props.onCompositionStart as () => void)();
        (e1b.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
        assert.equal(submitCalls, 0);
        (e1b.descTextarea.props.onCompositionEnd as () => void)();
      }

      const validEnter = makeKeyEvent("Enter", {
        isComposing: false,
        keyCode: 13,
      });
      (e1b.nameInput.props.onKeyDown as (e: unknown) => void)(validEnter);
      assert.equal(validEnter.defaultPrevented, false);
      assert.equal(e1b.submitBtn.props.disabled, false);
      (e1b.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
      assert.equal(submitCalls, 1);

      // 5. Targeted lifecycle reset: stuck composition resets on Cancel -> re-enter Edit
      (e1b.nameInput.props.onCompositionStart as () => void)();
      renderEdit({
        draftState: {
          identity: null,
          recordId: null,
          phase: "idle",
          name: "",
          description: "",
          statusAction: null,
          validationError: null,
          error: null,
          reconcileError: null,
        },
      });
      const e2 = renderEdit();
      assert.ok(e2.form);
      (e2.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
      assert.equal(
        submitCalls,
        2,
        "cancelling edit and reopening must clear stuck composition state",
      );

      // 6. Targeted lifecycle reset: stuck composition resets on target (recordId) change
      assert.ok(e2.nameInput);
      (e2.nameInput.props.onCompositionStart as () => void)();
      const e3 = renderEdit({
        recordId: "20",
        summaryRecord: item2,
        detailState: {
          identity: "gen-admin-cat-1:9001:ADMIN",
          targetKey: `${kind}:20`,
          status: "ready",
          data: item2,
          error: null,
        },
        draftState: {
          identity: "gen-admin-cat-1:9001:ADMIN",
          recordId: "20",
          phase: "editing",
          name: "Second Updated",
          description: kind === "service-category" ? "Second desc" : "",
          statusAction: null,
          validationError: null,
          error: null,
          reconcileError: null,
        },
      });
      assert.ok(e3.form && e3.nameInput);
      (e3.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
      assert.equal(
        submitCalls,
        3,
        "switching target recordId must clear stuck composition state",
      );

      // 7. Targeted lifecycle reset: stuck composition resets on identity change
      (e3.nameInput.props.onCompositionStart as () => void)();
      const e4 = renderEdit({
        recordId: "20",
        summaryRecord: item2,
        detailState: {
          identity: "gen-admin-cat-2:9002:ADMIN",
          targetKey: `${kind}:20`,
          status: "ready",
          data: item2,
          error: null,
        },
        draftState: {
          identity: "gen-admin-cat-2:9002:ADMIN",
          recordId: "20",
          phase: "editing",
          name: "Second Updated By Admin 2",
          description: kind === "service-category" ? "Second desc" : "",
          statusAction: null,
          validationError: null,
          error: null,
          reconcileError: null,
        },
      });
      assert.ok(e4.form);
      (e4.form.props.onSubmit as (e: unknown) => void)(makeSubmitEvent());
      assert.equal(
        submitCalls,
        4,
        "switching admin identity must clear stuck composition state",
      );
    });
  }
});
