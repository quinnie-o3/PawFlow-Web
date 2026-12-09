"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  createErrorReport,
  reportClientError,
} from "@/lib/observability/errorReport";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [referenceId] = useState(
    () =>
      createErrorReport(error, {
        boundary: "app-root",
        digest: error.digest,
      }).correlationId,
  );

  useEffect(() => {
    reportClientError(error, {
      boundary: "app-root",
      digest: error.digest,
      correlationId: referenceId,
    });
  }, [error, referenceId]);

  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-[560px] flex-col items-center justify-center px-6 py-12 text-center">
      <div className="w-full rounded-[20px] border border-[var(--border)] bg-[var(--surface)] p-8 shadow-sm">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-[var(--accent-hover)]">
          PawFlow
        </p>
        <h1 className="mt-2 text-[24px] font-bold leading-[32px] text-[var(--text-primary)]">
          Đã xảy ra sự cố không mong muốn
        </h1>
        <p
          role="alert"
          className="mt-3 text-[15px] leading-[22px] text-[var(--text-secondary)]"
        >
          Trang hiện không thể hiển thị. Vui lòng thử tải lại hoặc quay về trang
          khám phá dịch vụ.
        </p>
        <p className="mt-4 rounded-[8px] bg-[var(--surface-primary)] px-3 py-2 text-[13px] text-[var(--text-secondary)]">
          Mã tham chiếu:{" "}
          <code data-testid="error-reference-id" className="font-semibold">
            {referenceId}
          </code>
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={reset}
            className="inline-flex h-11 cursor-pointer items-center justify-center rounded-[8px] bg-[var(--accent-hover)] px-5 text-[15px] font-semibold text-white transition-colors hover:bg-[var(--accent)]"
          >
            Thử tải lại
          </button>
          <Link
            href="/discover"
            prefetch={false}
            className="inline-flex h-11 items-center justify-center rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-5 text-[15px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-primary)]"
          >
            Về trang khám phá
          </Link>
        </div>
      </div>
    </main>
  );
}
