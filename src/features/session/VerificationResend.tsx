"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useSession } from "./SessionProvider";
import { apiMessage, bffRequest } from "./client";
import { resolvePostLoginPath, sanitizeNextPath } from "./routeAccess";
import { ApiError, isRequestCancelled } from "../../lib/api/errors";

function subscribeLocationSearch(callback: () => void) {
  window.addEventListener("popstate", callback);
  return () => window.removeEventListener("popstate", callback);
}

function getClientLocationSearch() {
  return window.location.search;
}

function getServerLocationSearch() {
  return "";
}

export default function VerificationResend({
  showNavigationLink = false,
}: {
  showNavigationLink?: boolean;
} = {}) {
  const session = useSession();
  const locationSearch = useSyncExternalStore(
    subscribeLocationSearch,
    getClientLocationSearch,
    getServerLocationSearch,
  );
  const safeNext = sanitizeNextPath(
    new URLSearchParams(locationSearch).get("next"),
  );
  const loginHref = safeNext
    ? `/login?next=${encodeURIComponent(safeNext)}`
    : "/login";
  const [feedback, setFeedback] = useState<{
      tone: "status" | "error";
      text: string;
    } | null>(null),
    [busy, setBusy] = useState(false),
    [seconds, setSeconds] = useState(0);
  const request = useRef<AbortController | null>(null),
    lock = useRef(false);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => setSeconds((n) => Math.max(0, n - 1)), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  if (session.status === "pending")
    return <p role="status">Đang xác minh phiên…</p>;
  if (!session.session?.user)
    return (
      <div className="space-y-3">
        <p>
          Đăng nhập để gửi lại email xác minh.{" "}
          <Link href={loginHref}>Đăng nhập</Link>
        </p>
        {showNavigationLink && (
          <Link
            className="inline-block text-[var(--accent-hover)] underline"
            href={loginHref}
          >
            Về trang đăng nhập
          </Link>
        )}
      </div>
    );
  const continueHref = resolvePostLoginPath(session.session.user.role, safeNext);
  const continueLabel = safeNext
    ? "Tiếp tục tới trang vừa chọn"
    : "Tiếp tục sử dụng tài khoản";
  if (session.session.user.emailVerified)
    return (
      <div className="space-y-3">
        <p>Email đã được xác minh.</p>
        {showNavigationLink && (
          <Link
            className="inline-block text-[var(--accent-hover)] underline"
            href={continueHref}
          >
            {continueLabel}
          </Link>
        )}
      </div>
    );
  async function resend() {
    if (lock.current || seconds) return;
    lock.current = true;
    setBusy(true);
    setFeedback(null);
    const controller = new AbortController();
    request.current = controller;
    try {
      await bffRequest("/auth/verify-email/resend", {
        method: "POST",
        body: {},
        signal: controller.signal,
      });
      setFeedback({
        tone: "status",
        text: "Yêu cầu đã được tiếp nhận. Vui lòng kiểm tra hộp thư; chưa thể xác nhận email đã được phát.",
      });
      setSeconds(60);
    } catch (e) {
      if (!isRequestCancelled(e)) {
        setFeedback({ tone: "error", text: apiMessage(e) });
        if (e instanceof ApiError && e.retryAfterSeconds)
          setSeconds(e.retryAfterSeconds);
      }
    } finally {
      lock.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="my-3 space-y-2">
      <p>
        Email chưa xác minh. Bạn vẫn có thể sử dụng tài khoản theo quyền hiện
        có.
      </p>
      <button
        type="button"
        className="rounded border px-3 py-2"
        disabled={busy || seconds > 0}
        onClick={() => void resend()}
      >
        {busy
          ? "Đang gửi…"
          : seconds
            ? `Thử lại sau ${seconds} giây`
            : "Gửi lại email xác minh"}
      </button>
      {feedback && (
        <p
          role={feedback.tone === "error" ? "alert" : "status"}
          className={feedback.tone === "error" ? "text-sm font-medium text-red-700" : undefined}
        >
          {feedback.text}
        </p>
      )}
      {showNavigationLink && (
        <div>
          <Link
            className="inline-block text-[var(--accent-hover)] underline"
            href={continueHref}
          >
            {continueLabel}
          </Link>
        </div>
      )}
    </div>
  );
}
