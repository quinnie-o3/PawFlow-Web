"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { vi } from "@/lib/locale";
import { retrySession } from "./client";
import { resolveRootDestination } from "./routeAccess";
import { useSession } from "./SessionProvider";

export default function RootHomeRedirect() {
  const { status, session } = useSession();
  const router = useRouter();
  const redirectedTargetRef = useRef<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const user = session?.user ?? null;
  const shouldRedirect = status === "authenticated" || status === "anonymous";
  const destination = shouldRedirect
    ? resolveRootDestination(user?.role ?? null)
    : null;

  useEffect(() => {
    if (!destination) return;
    if (redirectedTargetRef.current === destination) return;
    redirectedTargetRef.current = destination;
    router.replace(destination);
  }, [destination, router]);

  async function handleRetry() {
    if (retrying) return;
    setRetrying(true);
    try {
      await retrySession();
    } catch {
      /* SessionProvider state remains "error"; fallback remains actionable. */
    } finally {
      setRetrying(false);
    }
  }

  const t = vi.common.rootRedirect;

  if (status === "error" && !user) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-lg items-center justify-center p-6">
        <section
          role="alert"
          className="w-full space-y-4 rounded-2xl border border-[#e5d9f2] bg-white p-6 shadow-sm"
        >
          <h1 className="text-lg font-bold text-[#1f1633]">{t.errorTitle}</h1>
          <p className="text-sm leading-6 text-[#595959]">
            {t.errorDescription}
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              disabled={retrying}
              onClick={() => void handleRetry()}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#410075] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#5e00a8] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {retrying ? t.retrying : t.retry}
            </button>
            <Link
              href="/discover"
              prefetch={false}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#f5ebff] px-4 py-2 text-sm font-semibold text-[#410075] transition-colors hover:bg-[#ead6ff]"
            >
              {t.goToDiscover}
            </Link>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg items-center justify-center p-6">
      <p role="status" aria-busy="true" className="text-sm font-medium text-[#595959]">
        {t.loading}
      </p>
    </main>
  );
}
