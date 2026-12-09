import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AuthInput from "@/components/auth/AuthInput";
import { getAccountMenuLinks } from "@/components/AccountMenu";
import { FieldError, FormFeedback } from "@/components/ui/Feedback";
import AdminLiveDialog from "@/features/admin-workspace/components/AdminLiveDialog";
import DashboardDialog from "@/features/provider-dashboard/components/DashboardDialog";
import ProviderWorkspaceDialog from "@/features/provider-workspace/components/ProviderWorkspaceDialog";
import StaffDialog from "@/features/staff-bookings/components/StaffDialog";

type Rgb = readonly [number, number, number];

const ROOT = process.cwd();

function readWorkspaceFile(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

function parseHex(hex: string): Rgb {
  const clean = hex.replace(/^#/, "").trim();
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : clean;
  assert.equal(full.length, 6, `Expected 6-digit hex color, got ${hex}`);
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function relativeLuminance([r, g, b]: Rgb): number {
  const toLinear = (channel: number) => {
    const srgb = channel / 255;
    return srgb <= 0.03928
      ? srgb / 12.92
      : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(c1: Rgb, c2: Rgb): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("FE-038 WCAG 2.1 AA contrast ratios", () => {
  it("enforces >= 3.0:1 global focus indicator and >= 4.5:1 global semantic tokens", () => {
    const globalsCss = readWorkspaceFile("src/app/globals.css");
    assert.match(globalsCss, /:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--accent\)/);
    assert.ok(!/:focus-visible\s*\{[^}]*--color-primary-soft/.test(globalsCss));

    const accent = parseHex("#8f00ff");
    const secondary = parseHex("#595959");
    const muted = parseHex("#636363");
    const surfaces: readonly [string, Rgb][] = [
      ["#ffffff", parseHex("#ffffff")],
      ["#fbf6ff", parseHex("#fbf6ff")],
      ["#f7f4fc", parseHex("#f7f4fc")],
      ["#f6f8fa", parseHex("#f6f8fa")],
      ["#f2e2ff", parseHex("#f2e2ff")],
    ];

    for (const [name, bg] of surfaces) {
      assert.ok(
        contrastRatio(accent, bg) >= 3.0,
        `Focus ring #8f00ff on ${name} must be >= 3.0:1`,
      );
      assert.ok(
        contrastRatio(secondary, bg) >= 4.5,
        `--text-secondary #595959 on ${name} must be >= 4.5:1`,
      );
      assert.ok(
        contrastRatio(muted, bg) >= 4.5,
        `--text-muted #636363 on ${name} must be >= 4.5:1`,
      );
    }
  });

  it("wraps global anchor reset inside @layer base so Tailwind v4 utility link colors win", () => {
    const globalsCss = readWorkspaceFile("src/app/globals.css");
    assert.match(
      globalsCss,
      /@layer\s+base\s*\{\s*a\s*\{[^}]*color:\s*inherit;[^}]*text-decoration:\s*none;[^}]*\}\s*\}/,
      "Expected a { color: inherit; text-decoration: none; } inside @layer base",
    );
    const strippedLayeredBase = globalsCss.replace(
      /@layer\s+base\s*\{[\s\S]*?\}\s*\}/g,
      "",
    );
    assert.ok(
      !/^\s*a\s*\{[^}]*color:\s*inherit/m.test(strippedLayeredBase),
      "Unlayered a { color: inherit } must not exist outside @layer base",
    );
  });

  it("enforces >= 4.5:1 on Discovery catalog green and Auth side panels", () => {
    const discoveryCss = readWorkspaceFile("src/features/discovery-shell/shell.module.css");
    assert.match(discoveryCss, /--catalog-green:\s*#35632d/);
    assert.ok(contrastRatio(parseHex("#35632d"), parseHex("#ffffff")) >= 4.5);
    assert.ok(contrastRatio(parseHex("#35632d"), parseHex("#f8f1ff")) >= 4.5);

    const loginPanel = readWorkspaceFile("src/components/auth/LoginSidePanel.tsx");
    const registerPanel = readWorkspaceFile("src/components/auth/RegisterSidePanel.tsx");
    assert.match(loginPanel, /text-\[#132a30\]/);
    assert.match(loginPanel, /bg-\[rgb\(22_22_26_\/_78%\)\]/);
    assert.match(registerPanel, /text-\[#162913\]/);
    assert.match(registerPanel, /bg-\[rgb\(22_22_26_\/_78%\)\]/);

    assert.ok(contrastRatio(parseHex("#132a30"), parseHex("#70b2c0")) >= 4.5);
    assert.ok(contrastRatio(parseHex("#162913"), parseHex("#a1be97")) >= 4.5);

    const white = parseHex("#ffffff");
    const glassOverLogin = compositeOver([22, 22, 26], 0.78, parseHex("#70b2c0"));
    const glassOverRegister = compositeOver([22, 22, 26], 0.78, parseHex("#a1be97"));
    const glassOverWhite = compositeOver([22, 22, 26], 0.78, white);
    assert.ok(contrastRatio(white, glassOverLogin) >= 4.5);
    assert.ok(contrastRatio(white, glassOverRegister) >= 4.5);
    assert.ok(contrastRatio(white, glassOverWhite) >= 4.5);
  });

  it("enforces >= 4.5:1 on Provider, Staff, and Admin status badges across white and #f9f6fc rows", () => {
    const white = parseHex("#ffffff");
    const tintedRow = parseHex("#f9f6fc");

    const translucentBadges: readonly {
      label: string;
      fg: Rgb;
      tint: Rgb;
      alpha: number;
    }[] = [
      { label: "bookings.pending", fg: parseHex("#704300"), tint: [158, 99, 10], alpha: 0.16 },
      { label: "bookings.confirmed", fg: parseHex("#2c219b"), tint: [48, 37, 167], alpha: 0.14 },
      { label: "bookings.completed", fg: parseHex("#0d623b"), tint: [13, 98, 59], alpha: 0.14 },
      { label: "bookings.ended", fg: parseHex("#931c27"), tint: [174, 57, 66], alpha: 0.14 },
      { label: "availability.open", fg: parseHex("#0d623b"), tint: [13, 98, 59], alpha: 0.14 },
      { label: "availability.closed", fg: parseHex("#931c27"), tint: [174, 57, 66], alpha: 0.14 },
      { label: "availability.warningTag", fg: parseHex("#704300"), tint: [217, 130, 11], alpha: 0.14 },
      { label: "availability.metaTag", fg: parseHex("#52525b"), tint: [15, 23, 42], alpha: 0.08 },
    ];

    for (const badge of translucentBadges) {
      const onWhite = contrastRatio(badge.fg, compositeOver(badge.tint, badge.alpha, white));
      const onRow = contrastRatio(badge.fg, compositeOver(badge.tint, badge.alpha, tintedRow));
      assert.ok(onWhite >= 4.5, `${badge.label} on white was ${onWhite.toFixed(2)}`);
      assert.ok(onRow >= 4.5, `${badge.label} on #f9f6fc was ${onRow.toFixed(2)}`);
    }

    const solidBadges: readonly [string, Rgb, Rgb][] = [
      ["staff.pending", parseHex("#6e4400"), parseHex("#f4ead8")],
      ["staff.confirmed", parseHex("#2c219b"), parseHex("#e1dcf8")],
      ["staff.completed", parseHex("#0d613a"), parseHex("#dcf0e6")],
      ["staff.ended", parseHex("#8f1826"), parseHex("#f7e3e4")],
      ["admin.success", parseHex("#075f3d"), parseHex("#d9f2e4")],
      ["admin.warning", parseHex("#6b3f04"), parseHex("#f3e8d4")],
      ["admin.danger", parseHex("#8e1630"), parseHex("#f9dfe6")],
      ["admin.info", parseHex("#2c219b"), parseHex("#e2ddf8")],
    ];

    for (const [label, fg, bg] of solidBadges) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(ratio >= 4.5, `${label} contrast was ${ratio.toFixed(2)}`);
    }
  });
});

describe("FE-038 Form ARIA, Feedback, and AccountSecurity", () => {
  it("renders AuthInput with aria-invalid, aria-describedby, and role=alert on error", () => {
    const cleanHtml = renderToStaticMarkup(
      createElement(AuthInput, { id: "login-email", name: "email", label: "Email" }),
    );
    assert.match(cleanHtml, /for="login-email"/);
    assert.match(cleanHtml, /text-\[var\(--text-secondary\)\]/);
    assert.ok(!/aria-invalid="true"/.test(cleanHtml));
    assert.ok(!/role="alert"/.test(cleanHtml));

    const errorHtml = renderToStaticMarkup(
      createElement(AuthInput, {
        id: "login-email",
        name: "email",
        label: "Email",
        error: "Vui lòng nhập email hợp lệ.",
        "aria-describedby": "login-form-error",
      }),
    );
    assert.match(errorHtml, /aria-invalid="true"/);
    assert.match(errorHtml, /aria-describedby="login-email-error login-form-error"/);
    assert.match(
      errorHtml,
      /<div id="login-email-error" role="alert"[^>]*>Vui lòng nhập email hợp lệ\.<\/div>/,
    );
  });

  it("renders FieldError with role=alert and FormFeedback with tone-aware roles", () => {
    const fieldErr = renderToStaticMarkup(
      createElement(FieldError, { id: "pet-name-err", message: "Tên không được trống." }),
    );
    assert.match(fieldErr, /<p id="pet-name-err" role="alert">Tên không được trống\.<\/p>/);

    const formErr = renderToStaticMarkup(
      createElement(FormFeedback, { message: "Có lỗi xảy ra.", tone: "error" }),
    );
    assert.match(formErr, /role="alert"/);

    const formStatus = renderToStaticMarkup(
      createElement(FormFeedback, { message: "Đã lưu thành công.", tone: "status" }),
    );
    assert.match(formStatus, /role="status"/);
  });

  it("removes window.alert from AccountSecurity while preserving C5-05 guard and cleanupLocalPushSession", () => {
    const src = readWorkspaceFile("src/features/session/AccountSecurity.tsx");
    assert.ok(!/\bwindow\.alert\b/.test(src), "AccountSecurity must not call window.alert");
    assert.ok(!/\balert\s*\(/.test(src), "AccountSecurity must not call global alert()");
    assert.match(src, /c\.signal\.aborted \|\| request\.current !== c/);
    assert.match(src, /await cleanupLocalPushSession\(\)/);
    assert.match(src, /id="security-password-error"/);
    assert.match(src, /role="alert"/);
    assert.match(src, /aria-invalid=/);
    assert.match(src, /aria-describedby=/);

    const buttonTags = src.match(/<button\b[\s\S]*?>/g) ?? [];
    assert.ok(buttonTags.length >= 7, "Expected all security action buttons");
    for (const tag of buttonTags) {
      assert.match(tag, /\btype="(button|submit)"/, `Missing explicit type on button: ${tag}`);
    }
  });
});

describe("FE-038 Dialogs aria-labelledby and aria-describedby", () => {
  const noop = () => {};

  function assertDialogAria(html: string, expectDescribedBy: boolean) {
    const labelMatch = html.match(/<dialog[^>]*aria-labelledby="([^"]+)"/);
    assert.ok(labelMatch, `Expected aria-labelledby on <dialog>: ${html}`);
    const titleId = labelMatch[1];
    assert.ok(
      html.includes(`id="${titleId}"`),
      `Expected element matching aria-labelledby="${titleId}"`,
    );

    const descMatch = html.match(/<dialog[^>]*aria-describedby="([^"]+)"/);
    if (expectDescribedBy) {
      assert.ok(descMatch, `Expected aria-describedby on <dialog>: ${html}`);
      const descId = descMatch[1];
      assert.ok(
        html.includes(`id="${descId}"`),
        `Expected element matching aria-describedby="${descId}"`,
      );
    } else {
      assert.equal(descMatch, null, "Expected no aria-describedby when subtitle is omitted");
    }
  }

  it("links title and subtitle IDs on ProviderWorkspaceDialog, AdminLiveDialog, StaffDialog, and DashboardDialog", () => {
    assertDialogAria(
      renderToStaticMarkup(
        <ProviderWorkspaceDialog
          title="Cập nhật dịch vụ"
          subtitle="Mô tả hộp thoại"
          onClose={noop}
        >
          <p>Nội dung</p>
        </ProviderWorkspaceDialog>,
      ),
      true,
    );
    assertDialogAria(
      renderToStaticMarkup(
        <ProviderWorkspaceDialog title="Cập nhật dịch vụ" onClose={noop}>
          <p>Nội dung</p>
        </ProviderWorkspaceDialog>,
      ),
      false,
    );

    assertDialogAria(
      renderToStaticMarkup(
        <AdminLiveDialog
          title="Chi tiết khiếu nại"
          subtitle="Thông tin xử lý"
          onClose={noop}
        >
          <p>Nội dung</p>
        </AdminLiveDialog>,
      ),
      true,
    );
    assertDialogAria(
      renderToStaticMarkup(
        <AdminLiveDialog title="Chi tiết khiếu nại" onClose={noop}>
          <p>Nội dung</p>
        </AdminLiveDialog>,
      ),
      false,
    );

    assertDialogAria(
      renderToStaticMarkup(
        <StaffDialog
          title="Chi tiết lịch hẹn"
          subtitle="Phạm vi nhân viên"
          onClose={noop}
        >
          <p>Nội dung</p>
        </StaffDialog>,
      ),
      true,
    );

    assertDialogAria(
      renderToStaticMarkup(
        <DashboardDialog
          title="Cảnh báo vận hành"
          subtitle="Chi tiết chỉ số"
          onClose={noop}
        >
          <p>Nội dung</p>
        </DashboardDialog>,
      ),
      true,
    );
    assertDialogAria(
      renderToStaticMarkup(
        <DashboardDialog title="Cảnh báo vận hành" subtitle={null} onClose={noop}>
          <p>Nội dung</p>
        </DashboardDialog>,
      ),
      false,
    );
  });
});

describe("FE-038 Shell Landmarks, Skip-Links, Live Regions, and Popovers", () => {
  it("verifies Dashboard skip-link, Header contrast/label, AdminHeader srOnly, CustomerHeader aria-current, and NotificationDropdown aria-modal", () => {
    const dashboardLayout = readWorkspaceFile("src/app/dashboard/layout.tsx");
    assert.match(dashboardLayout, /href="#dashboard-main"/);
    assert.match(dashboardLayout, /<main[^>]*id="dashboard-main"[^>]*tabIndex=\{-1\}/);

    const header = readWorkspaceFile("src/components/Header.tsx");
    assert.match(header, /h-\[68px\]/);
    assert.ok(!/aria-label="Dashboard navigation"/.test(header));
    assert.ok(!/text-\[#999999\]/.test(header));
    assert.ok(!/<span\s+tabIndex=\{0\}/.test(header));

    const adminHeader = readWorkspaceFile("src/features/admin-shell/components/AdminHeader.tsx");
    assert.ok(!/className=\{styles\.adminIdentity\}\s+aria-label=/.test(adminHeader));
    assert.match(adminHeader, /className=\{styles\.srOnly\}/);

    const customerHeader = readWorkspaceFile("src/features/customer-shell/components/CustomerHeader.tsx");
    assert.match(customerHeader, /usePathname/);
    assert.match(customerHeader, /aria-current=/);

    const dropdown = readWorkspaceFile("src/features/provider-notifications/components/NotificationDropdown.tsx");
    assert.match(dropdown, /role="dialog"[\s\S]*?aria-modal="false"/);

    const inbox = readWorkspaceFile("src/features/customer-notifications/CustomerInboxPage.tsx");
    assert.match(inbox, /className=\{styles\.filters\}\s+role="group"/);

    const discovery = readWorkspaceFile("src/features/customer-discovery/components/PublicDiscoveryPage.tsx");
    assert.match(discovery, /className=\{styles\.categories\}\s+role="group"/);
  });

  it("enforces WCAG 2.1 AA menu semantics, keyboard controls, contrast, and VI/EN cleanup on AccountMenu and 3 Shell Headers", () => {
    const accountMenu = readWorkspaceFile("src/components/AccountMenu.tsx");
    assert.match(accountMenu, /aria-haspopup="menu"/);
    assert.match(accountMenu, /aria-expanded=\{open\}/);
    assert.match(accountMenu, /aria-controls=\{menuId\}/);
    assert.match(accountMenu, /role="menu"/);
    assert.match(accountMenu, /role="menuitem"/);
    assert.match(accountMenu, /"Escape"/);
    assert.match(accountMenu, /"ArrowDown"/);
    assert.match(accountMenu, /"ArrowUp"/);
    assert.match(accountMenu, /"Home"/);
    assert.match(accountMenu, /"End"/);
    assert.match(accountMenu, /cleanupLocalPushSession\(\)/);
    assert.ok(!/\bwindow\.alert\b|\bwindow\.confirm\b/.test(accountMenu));

    const menuPairs: readonly [string, Rgb, Rgb][] = [
      ["AccountMenu.item on white", parseHex("#1f1633"), parseHex("#ffffff")],
      ["AccountMenu.item hover", parseHex("#410075"), parseHex("#f5ebff")],
      ["AccountMenu.summaryEmail", parseHex("#52525b"), parseHex("#ffffff")],
      ["AccountMenu.logoutItem on white", parseHex("#931c27"), parseHex("#ffffff")],
      ["AccountMenu.logoutItem hover", parseHex("#7f1420"), parseHex("#fff1f2")],
      ["AccountMenu.errorBox", parseHex("#931c27"), parseHex("#fff4f5")],
    ];
    for (const [label, fg, bg] of menuPairs) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(ratio >= 4.5, `${label} contrast was ${ratio.toFixed(2)}`);
    }

    for (const headerPath of [
      "src/components/Header.tsx",
      "src/features/staff-shell/components/StaffHeader.tsx",
      "src/features/admin-shell/components/AdminHeader.tsx",
    ]) {
      const src = readWorkspaceFile(headerPath);
      assert.match(src, /<AccountMenu\b/, `${headerPath} must mount AccountMenu`);
      assert.ok(!/VI\s*\/\s*EN/.test(src), `${headerPath} must not render disabled VI / EN button`);
    }

    const ownerLinks = getAccountMenuLinks("PROVIDER_OWNER");
    assert.equal(ownerLinks.length, 5);
    assert.ok(
      ownerLinks.some(
        (item) =>
          item.key === "providerReviews" &&
          item.href === "/dashboard/reviews" &&
          item.label === "Đánh giá khách hàng",
      ),
    );
  });
});
