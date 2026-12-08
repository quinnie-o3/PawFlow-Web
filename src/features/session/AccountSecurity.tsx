"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  bffRequest,
  apiMessage,
  clearClient,
  notifySessionChange,
  logout,
} from "./client";
import { useSession } from "./SessionProvider";
import { isRequestCancelled } from "../../lib/api/errors";
import CustomerDialog from "../customer-shell/components/CustomerDialog";
import VerificationResend from "./VerificationResend";
import NotificationPreferencesCard from "../notifications/NotificationPreferencesCard";
import { cleanupLocalPushSession } from "../push/manager";
import styles from "../customer-account/account.module.css";
import ui from "../customer-shell/customerShell.module.css";

type Device = {
  id: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  userAgent: string | null;
  ipAddress: string | null;
  current: boolean;
};
function decodeDevices(body: unknown): Device[] {
  if (!Array.isArray(body)) throw new Error("Invalid sessions");
  return body.map((value) => {
    if (
      !value ||
      typeof value.id !== "string" ||
      typeof value.current !== "boolean" ||
      ![value.createdAt, value.lastUsedAt, value.expiresAt].every(
        (v) => typeof v === "string" && Number.isFinite(Date.parse(v)),
      )
    )
      throw new Error("Invalid session");
    return {
      id: value.id,
      current: value.current,
      createdAt: value.createdAt,
      lastUsedAt: value.lastUsedAt,
      expiresAt: value.expiresAt,
      userAgent: typeof value.userAgent === "string" ? value.userAgent : null,
      ipAddress: typeof value.ipAddress === "string" ? value.ipAddress : null,
    };
  });
}
const time = (value: string) =>
  new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
export default function AccountSecurity() {
  const session = useSession(),
    router = useRouter();
  const [devices, setDevices] = useState<Device[]>([]),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [password, setPassword] = useState(false),
    [passwordError, setPasswordError] = useState<string | null>(null),
    [passwordFieldErrors, setPasswordFieldErrors] = useState<{
      currentPassword?: string;
      newPassword?: string;
      confirm?: string;
    }>({}),
    [notice, setNotice] = useState<string | null>(null);
  const lock = useRef(false),
    request = useRef<AbortController | null>(null);
  async function load() {
    request.current?.abort();
    const c = new AbortController();
    request.current = c;
    setLoading(true);
    setError(null);
    try {
      const result = await bffRequest("/auth/sessions", { signal: c.signal });
      if (c.signal.aborted || request.current !== c) return;
      setDevices(decodeDevices(result.body));
    } catch (e) {
      if (c.signal.aborted || request.current !== c) return;
      if (!isRequestCancelled(e)) setError(apiMessage(e));
    } finally {
      if (!c.signal.aborted && request.current === c) setLoading(false);
    }
  }
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) return load();
    });
    return () => {
      active = false;
      request.current?.abort();
    };
  }, []);
  async function ended() {
    await cleanupLocalPushSession();
    clearClient("anonymous", { manualLogout: true });
    notifySessionChange();
    router.replace("/login");
  }
  async function action(
    path: string,
    method: "POST" | "DELETE",
    body: unknown = {},
    end = false,
    onError: (message: string) => void = setError,
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    setPasswordError(null);
    setNotice(null);
    try {
      await bffRequest(path, { method, body });
      if (end) {
        await ended();
        return;
      }
      setNotice("Đã cập nhật phiên đăng nhập.");
      await load();
    } catch (e) {
      if (!isRequestCancelled(e)) onError(apiMessage(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const currentPassword = String(data.get("currentPassword") ?? "");
    const newPassword = String(data.get("newPassword") ?? "");
    const confirm = String(data.get("confirm") ?? "");
    const nextFieldErrors: {
      currentPassword?: string;
      newPassword?: string;
      confirm?: string;
    } = {};

    if (!currentPassword) {
      nextFieldErrors.currentPassword = "Vui lòng nhập mật khẩu hiện tại.";
    }
    if (newPassword.length < 8) {
      nextFieldErrors.newPassword = "Mật khẩu mới cần tối thiểu 8 ký tự.";
    }
    if (newPassword !== confirm) {
      nextFieldErrors.confirm = "Mật khẩu xác nhận không khớp.";
    }

    if (
      nextFieldErrors.currentPassword ||
      nextFieldErrors.newPassword ||
      nextFieldErrors.confirm
    ) {
      setPasswordFieldErrors(nextFieldErrors);
      setPasswordError(
        nextFieldErrors.confirm ??
          nextFieldErrors.currentPassword ??
          nextFieldErrors.newPassword ??
          null,
      );
      return;
    }

    setPasswordFieldErrors({});
    await action(
      "/auth/change-password",
      "POST",
      {
        currentPassword,
        newPassword,
      },
      true,
      setPasswordError,
    );
  }
  return (
    <>
      <section className={styles.security} aria-labelledby="security-title">
        <h2 id="security-title">Mật khẩu và phiên đăng nhập</h2>
        <VerificationResend />
        <div className="my-4 flex flex-wrap gap-3">
          <button
            type="button"
            className={ui.secondaryButton}
            onClick={() => {
              setError(null);
              setPasswordError(null);
              setPasswordFieldErrors({});
              setPassword(true);
            }}
          >
            Đổi mật khẩu
          </button>
          <button
            type="button"
            className={ui.secondaryButton}
            disabled={busy}
            onClick={() => void action("/auth/logout-all", "POST", {}, true)}
          >
            Đăng xuất tất cả phiên
          </button>
          <button
            type="button"
            className={ui.secondaryButton}
            disabled={busy}
            onClick={async () => {
              setError(null);
              setNotice(null);
              try {
                const ok = await logout();
                if (!ok) {
                  setNotice(
                    "Đã kết thúc phiên trên trình duyệt này. Chưa xác nhận thu hồi phiên ở máy chủ.",
                  );
                }
                router.replace("/login");
              } catch {
                setError(
                  "Không thể xác nhận đăng xuất ở máy chủ. Vui lòng thử lại khi có kết nối.",
                );
              }
            }}
          >
            Đăng xuất
          </button>
        </div>
        <h3 className="font-semibold">Các phiên đang hoạt động</h3>
        {loading && <p role="status">Đang tải phiên…</p>}
        {!loading && !devices.length && <p>Không có phiên để hiển thị.</p>}
        <ul className="my-3 space-y-3">
          {devices.map((device) => (
            <li key={device.id} className="break-words rounded border p-3">
              <p>
                {device.current
                  ? "Phiên hiện tại"
                  : (device.userAgent ?? "Thiết bị không xác định")}
              </p>
              <p>Hoạt động: {time(device.lastUsedAt)} (UTC+7)</p>
              <p>Hết hạn: {time(device.expiresAt)}</p>
              <button
                type="button"
                disabled={busy}
                className={ui.secondaryButton}
                onClick={() =>
                  void action(
                    `/auth/sessions/${device.id}`,
                    "DELETE",
                    {},
                    device.current,
                  )
                }
              >
                Thu hồi {device.current ? "phiên này" : "phiên"}
              </button>
            </li>
          ))}
        </ul>
        {error && (
          <p role="alert" className="mb-3 text-sm font-medium text-red-700">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="mb-3 text-sm font-medium text-[var(--accent-hover)]">
            {notice}
          </p>
        )}
        <button
          type="button"
          disabled={busy || loading}
          className={ui.secondaryButton}
          onClick={() => void load()}
        >
          Tải lại danh sách phiên
        </button>
      </section>
      <NotificationPreferencesCard />
      {password && session.session?.user && (
        <CustomerDialog
          title="Đổi mật khẩu"
          description="Đổi mật khẩu sẽ kết thúc tất cả phiên, gồm phiên này. Bạn cần đăng nhập lại."
          busy={busy}
          onClose={() => {
            if (!busy) {
              setPasswordError(null);
              setPasswordFieldErrors({});
              setPassword(false);
            }
          }}
        >
          <form onSubmit={changePassword} noValidate className={styles.form}>
            <fieldset disabled={busy} className={styles.fields}>
              <div className={styles.field}>
                <label htmlFor="security-current-password">Mật khẩu hiện tại</label>
                <input
                  id="security-current-password"
                  name="currentPassword"
                  type="password"
                  autoComplete="current-password"
                  required
                  maxLength={72}
                  aria-invalid={Boolean(
                    passwordFieldErrors.currentPassword || passwordError,
                  )}
                  aria-describedby={
                    [
                      passwordFieldErrors.currentPassword
                        ? "security-current-password-error"
                        : null,
                      passwordError ? "security-password-error" : null,
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  onChange={() => {
                    if (passwordFieldErrors.currentPassword) {
                      setPasswordFieldErrors((prev) => ({
                        ...prev,
                        currentPassword: undefined,
                      }));
                    }
                  }}
                />
                {passwordFieldErrors.currentPassword && (
                  <p
                    id="security-current-password-error"
                    role="alert"
                    className="text-xs font-medium text-red-700"
                  >
                    {passwordFieldErrors.currentPassword}
                  </p>
                )}
              </div>
              <div className={styles.field}>
                <label htmlFor="security-new-password">Mật khẩu mới</label>
                <input
                  id="security-new-password"
                  name="newPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={72}
                  aria-invalid={Boolean(passwordFieldErrors.newPassword)}
                  aria-describedby={
                    [
                      passwordFieldErrors.newPassword
                        ? "security-new-password-error"
                        : null,
                      passwordError ? "security-password-error" : null,
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  onChange={() => {
                    if (passwordFieldErrors.newPassword) {
                      setPasswordFieldErrors((prev) => ({
                        ...prev,
                        newPassword: undefined,
                      }));
                    }
                  }}
                />
                {passwordFieldErrors.newPassword && (
                  <p
                    id="security-new-password-error"
                    role="alert"
                    className="text-xs font-medium text-red-700"
                  >
                    {passwordFieldErrors.newPassword}
                  </p>
                )}
              </div>
              <div className={styles.field}>
                <label htmlFor="security-confirm-password">Xác nhận mật khẩu mới</label>
                <input
                  id="security-confirm-password"
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={72}
                  aria-invalid={Boolean(passwordFieldErrors.confirm)}
                  aria-describedby={
                    [
                      passwordFieldErrors.confirm
                        ? "security-confirm-password-error"
                        : null,
                      passwordError ? "security-password-error" : null,
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  onChange={() => {
                    if (passwordFieldErrors.confirm) {
                      setPasswordFieldErrors((prev) => ({
                        ...prev,
                        confirm: undefined,
                      }));
                    }
                  }}
                />
                {passwordFieldErrors.confirm && (
                  <p
                    id="security-confirm-password-error"
                    role="alert"
                    className="text-xs font-medium text-red-700"
                  >
                    {passwordFieldErrors.confirm}
                  </p>
                )}
              </div>
            </fieldset>
            {passwordError && (
              <p
                id="security-password-error"
                role="alert"
                className="text-sm font-medium text-red-700"
              >
                {passwordError}
              </p>
            )}
            <div className={styles.actions}>
              <button
                type="button"
                className={ui.secondaryButton}
                disabled={busy}
                onClick={() => {
                  setPasswordError(null);
                  setPasswordFieldErrors({});
                  setPassword(false);
                }}
              >
                Hủy
              </button>
              <button
                type="submit"
                className={ui.primaryButton}
                disabled={busy}
              >
                {busy ? "Đang lưu…" : "Lưu mật khẩu"}
              </button>
            </div>
          </form>
        </CustomerDialog>
      )}
    </>
  );
}
