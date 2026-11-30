import test from "node:test";
import assert from "node:assert/strict";
import { defaultAdminFilters, filterAdminRecords, invalidAdminDateRange } from "./adminLogic";
import { normalizeSearch } from "../../lib/search";
import type { AdminRecord } from "./types";
import { records as categories } from "../admin-categories/data/mock";
import { records as logs } from "../admin-activity-logs/data/mock";

const users: readonly AdminRecord[] = [
  {
    id: "user-1",
    title: "Tài khoản · Hà Linh",
    cells: ["Hà Linh", "halinh@example.com", "Khách hàng", "20/09/2026", "Hoạt động"],
    status: { label: "Hoạt động", tone: "success" },
    tags: ["customer"],
    description: "Fixture",
    details: [],
  },
  {
    id: "user-2",
    title: "Tài khoản · Dane Nguyen",
    cells: ["Dane Nguyen", "dane@example.com", "Chủ cơ sở", "18/09/2026", "Hoạt động"],
    status: { label: "Hoạt động", tone: "success" },
    tags: ["owner"],
    description: "Fixture",
    details: [],
  },
];

const providers: readonly AdminRecord[] = [
  {
    id: "provider-1",
    title: "Hồ sơ · Mộc Pet Care",
    cells: ["Mộc Pet Care", "Tuấn Anh", "29/09/2026", "Grooming", "Chờ duyệt"],
    status: { label: "Chờ duyệt", tone: "warning" },
    tags: ["pending"],
    description: "Fixture",
    details: [],
  },
  {
    id: "provider-2",
    title: "Hồ sơ · PawNest Spa",
    cells: ["PawNest Spa", "Trần Minh", "28/09/2026", "Trông giữ", "Chờ duyệt"],
    status: { label: "Chờ duyệt", tone: "warning" },
    tags: ["pending"],
    description: "Fixture",
    details: [],
  },
  {
    id: "provider-3",
    title: "Hồ sơ · Miu & Me",
    cells: ["Miu & Me", "Ngọc Hà", "27/09/2026", "Spa thú cưng", "Chờ duyệt"],
    status: { label: "Chờ duyệt", tone: "warning" },
    tags: ["pending"],
    description: "Fixture",
    details: [],
  },
  {
    id: "provider-4",
    title: "Hồ sơ · Tiny Paws Care",
    cells: ["Tiny Paws Care", "Phương Lan", "26/09/2026", "Chăm sóc", "Chờ duyệt"],
    status: { label: "Chờ duyệt", tone: "warning" },
    tags: ["pending"],
    description: "Fixture",
    details: [],
  },
  {
    id: "provider-6",
    title: "Hồ sơ · Cozy Pet",
    cells: ["Cozy Pet", "Quốc Bảo", "18/09/2026", "Trông giữ", "Từ chối"],
    status: { label: "Từ chối", tone: "danger" },
    tags: ["rejected"],
    description: "Fixture",
    details: [],
  },
];

test("Vietnamese names can be found with accents, without accents, mixed case and whitespace", () => {
  for (const query of ["Hà Linh", "ha linh", "  HA   LINH "]) {
    assert.equal(filterAdminRecords(users, { ...defaultAdminFilters, query })[0]?.cells[0], "Hà Linh");
  }
  assert.equal(normalizeSearch("ĐỖ ĐỨC"), "do duc");
});

test("Search and role/status filters intersect rather than replacing one another", () => {
  assert.equal(filterAdminRecords(users, { ...defaultAdminFilters, group: "owner", query: "halinh@example.com" }).length, 0);
  assert.equal(filterAdminRecords(users, { ...defaultAdminFilters, group: "owner", query: "dane@example.com" }).length, 1);
  assert.equal(filterAdminRecords(providers, { ...defaultAdminFilters, group: "pending" }).length, 4);
  assert.equal(filterAdminRecords(providers, { ...defaultAdminFilters, group: "rejected", query: "cozy" }).length, 1);
});

test("Category type and hidden status use explicit fixture tags", () => {
  assert.equal(filterAdminRecords(categories, { ...defaultAdminFilters, group: "pet" }).length, 3);
  assert.equal(filterAdminRecords(categories, { ...defaultAdminFilters, group: "hidden" })[0]?.id, "PET-05");
  assert.equal(filterAdminRecords(categories, { ...defaultAdminFilters, query: "sv-02" }).length, 1);
});

test("Log date boundaries include the full selected dates without timezone conversion", () => {
  assert.equal(filterAdminRecords(logs, { ...defaultAdminFilters, from: "2026-09-28", to: "2026-09-28" }).length, 2);
  assert.equal(filterAdminRecords(logs, { ...defaultAdminFilters, from: "2026-09-29" }).length, 3);
  assert.equal(filterAdminRecords(logs, { ...defaultAdminFilters, to: "2026-09-27" }).length, 1);
});

test("Log actor, state-change classification, query and dates compose", () => {
  const filtered = filterAdminRecords(logs, { query: "Dane", group: "status", from: "2026-09-28", to: "2026-09-29" });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].cells[3], "PF-2083");
  assert.equal(filterAdminRecords(logs, { ...defaultAdminFilters, query: "LOG-184" }).length, 1);
});

test("Invalid ranges, missing dates, empty sources and unmatched queries return no rows", () => {
  const filters = { ...defaultAdminFilters, from: "2026-09-30", to: "2026-09-01" };
  assert.equal(invalidAdminDateRange(filters), true);
  assert.deepEqual(filterAdminRecords(logs, filters), []);
  assert.deepEqual(filterAdminRecords(users, { ...defaultAdminFilters, from: "2026-09-01" }), []);
  assert.deepEqual(filterAdminRecords([], defaultAdminFilters), []);
  assert.deepEqual(filterAdminRecords(users, { ...defaultAdminFilters, query: "không tồn tại" }), []);
});

test("Filtering leaves source rows and details unchanged", () => {
  const before = JSON.stringify(users);
  const result = filterAdminRecords(users, defaultAdminFilters);
  result.reverse();
  assert.equal(JSON.stringify(users), before);
  assert.notEqual(result, users);
});
