"use client";

import { vi } from "@/lib/locale";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { Bell, Menu } from "lucide-react";
import UserAvatar from "@/components/ui/UserAvatar";
import NotificationDropdown from "@/features/provider-notifications/components/NotificationDropdown";

const navItems = [
  { label: vi.common.navigation.overview, href: "/dashboard" },
  { label: vi.common.navigation.bookings, href: "/dashboard/bookings" },
  { label: vi.common.navigation.availability, href: "/dashboard/availability" },
  { label: vi.common.navigation.services, href: "/dashboard/services" },
  { label: vi.common.navigation.customers, href: "/dashboard/customers" },
  { label: vi.common.navigation.notifications, href: "/dashboard/notifications" },
  { label: vi.common.navigation.providerProfile, href: "/dashboard/profile" },
];

export default function Header({ provider = false }: { provider?: boolean }) {
  const pathname = usePathname();
  const menu = useRef<HTMLDetailsElement>(null);
  const isActive = (href: string) => pathname === href || (href !== "/dashboard" && pathname.startsWith(`${href}/`));

  useEffect(() => {
    if (!provider) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) menu.current?.removeAttribute("open");
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [provider]);

  return (
    <header
      className={`relative h-[68px] w-full bg-white${provider ? " z-30 shrink-0" : ""}`}
      style={{ fontFamily: "var(--font-be-vietnam-pro)" }}
    >
      <div className={provider ? "relative flex h-full min-w-0 items-center px-4 min-[1440px]:px-[72px]" : "relative flex h-full items-center px-[72px]"}>
        <Link
          href="/dashboard"
          className="relative h-[48px] w-[145px] shrink-0"
          aria-label="PawFlow Dashboard"
        >
          <Image
            src="/logo.png"
            alt=""
            width={120}
            height={120}
            className="absolute left-0 top-0 h-[48px] w-[48px]"
            preload
          />
          <Image
            src="/name.png"
            alt="PawFlow"
            width={317}
            height={82}
            className="absolute left-[48px] -top-[6px] h-auto w-[96px]"
            preload
          />
        </Link>

        <nav
          className={`absolute left-1/2 top-1/2 ${provider ? "hidden min-[1440px]:flex" : "flex"} -translate-x-1/2 -translate-y-1/2 items-center gap-[50px]`}
          aria-label={vi.common.a11y.dashboardNavigation}
        >
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              prefetch={provider ? false : undefined}
              aria-current={provider && isActive(item.href) ? "page" : undefined}
              className="flex h-[44px] items-center justify-center whitespace-nowrap text-center text-[14px] font-bold leading-[20px] text-[var(--text-secondary)] transition-colors hover:text-[#410075]"
            >
              {provider ? <span className={isActive(item.href) ? "text-[#410075] underline decoration-2 underline-offset-8" : "text-[var(--text-secondary)] hover:text-[#410075]"}>{item.label}</span> : <span className="text-[var(--text-secondary)] hover:text-[#410075]">{item.label}</span>}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-[14px]">
          {provider ? <NotificationDropdown /> : (
            <Link
              href="/dashboard/notifications"
              aria-label={vi.common.navigation.notifications}
              className="flex h-[44px] w-[44px] items-center justify-center rounded-full bg-[#E5C3FF] text-[#410075] shadow-[0_0_15px_rgba(0,0,0,0.1)]"
            >
              <Bell aria-hidden="true" focusable="false" size={20} strokeWidth={2} />
            </Link>
          )}

          <Link href="/dashboard/profile" prefetch={provider ? false : undefined} aria-label={provider ? vi.common.navigation.providerProfile : vi.common.a11y.userProfile}>
            <UserAvatar size={44} />
          </Link>
          {provider && <>
            <details ref={menu} className="relative min-[1440px]:hidden"
              onKeyDown={(event) => {
                if (event.key === "Escape" && menu.current?.open) {
                  event.preventDefault();
                  menu.current.open = false;
                  menu.current.querySelector("summary")?.focus();
                }
              }}
              onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
                  event.currentTarget.open = false;
                }
              }}>
              <summary aria-label={vi.common.a11y.openNavigation} title={vi.common.a11y.navigation} className="flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-[6px] bg-[var(--surface-primary)] text-[var(--accent-hover)] [&::-webkit-details-marker]:hidden"><Menu aria-hidden="true" focusable="false" size={20} strokeWidth={2} /></summary>
              <nav aria-label={vi.common.a11y.compactNavigation} className="absolute right-0 top-full mt-2 max-h-[calc(100dvh-84px)] w-[220px] overflow-y-auto overscroll-contain rounded-[8px] bg-white p-2 shadow-lg">
                {navItems.map((item) => <Link key={item.href} href={item.href} prefetch={false}
                  aria-current={isActive(item.href) ? "page" : undefined}
                  onClick={() => {
                    if (!menu.current) return;
                    menu.current.open = false;
                    if (pathname === item.href) menu.current.querySelector("summary")?.focus();
                  }}
                  className={`block rounded-[6px] px-3 py-2 text-[14px] leading-5 hover:bg-[var(--surface-primary)]${isActive(item.href) ? " bg-[var(--surface-primary)] font-bold" : ""}`}>{item.label}</Link>)}
              </nav>
            </details>
            <span title={vi.common.language.unavailable} className="hidden min-[1440px]:block">
              <button type="button" disabled aria-label={vi.common.language.switchUnavailable} className="flex h-9 w-[76px] cursor-not-allowed items-center justify-center rounded-[9px] bg-[var(--surface-primary)] text-[var(--accent-hover)]">
                <span className="text-[12px] font-semibold leading-[18px]">VI / EN</span>
              </button>
            </span>
          </>}
        </div>
      </div>
    </header>
  );
}
