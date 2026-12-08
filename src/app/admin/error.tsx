"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { vi } from "@/lib/locale";
import {
  createErrorReport,
  reportClientError,
} from "@/lib/observability/errorReport";

export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [referenceId] = useState(
    () =>
      createErrorReport(error, {
        boundary: "admin",
        digest: error.digest,
      }).correlationId,
  );

  useEffect(() => {
    reportClientError(error, {
      boundary: "admin",
      digest: error.digest,
      correlationId: referenceId,
    });
  }, [error, referenceId]);

  return (
    <section className="mx-auto my-8 max-w-[560px] rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-6">
      <h1 className="text-[22px] font-bold text-[var(--text-primary)]">
        {vi.admin.route.errorTitle}
      </h1>
      <p role="alert" className="mt-2 text-[15px] text-[var(--text-secondary)]">
        {vi.admin.route.errorDescription}
      </p>
      <p className="mt-3 rounded-[8px] bg-[var(--surface-primary)] px-3 py-2 text-[13px] text-[var(--text-secondary)]">
        Mã tham chiếu:{" "}
        <code data-testid="admin-error-reference-id" className="font-semibold">
          {referenceId}
        </code>
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={reset}
          className="inline-flex h-10 cursor-pointer items-center justify-center rounded-[8px] bg-[var(--accent-hover)] px-4 text-[14px] font-semibold text-white"
        >
          {vi.common.actions.retry}
        </button>
        <Link
          href="/admin"
          prefetch={false}
          className="inline-flex h-10 items-center justify-center rounded-[8px] border border-[var(--border)] px-4 text-[14px] font-semibold text-[var(--text-primary)]"
        >
          Về tổng quan quản trị
        </Link>
      </div>
    </section>
  );
}
