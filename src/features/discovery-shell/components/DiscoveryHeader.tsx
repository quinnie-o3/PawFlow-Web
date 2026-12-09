"use client";

import { vi } from "@/lib/locale";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { Bell, CalendarDays, Menu, UserRound } from "lucide-react";
import { useCatalogWorkspace } from "../CatalogWorkspace";
import { useSession } from "../../session/SessionProvider";
import { roleHome } from "../../session/model";
import UnreadBadge from "../../customer-notifications/UnreadBadge";
import DesignAsset from "./DesignAsset";
import styles from "../shell.module.css";

export function Brand() { return <Link href="/discover" className={styles.brand} aria-label={vi.discovery.header.brand}><DesignAsset src="/customer-discovery/49717.svg" /><DesignAsset src="/customer-discovery/9eea8.svg" /></Link>; }
export default function DiscoveryHeader() {
  const workspace = useCatalogWorkspace(), session = useSession(), params = useSearchParams();
  const isDemo = params.getAll("catalog").length === 1 && params.get("catalog") === "demo";
  const authUser = session.status === "authenticated" ? (session.session?.user ?? null) : null;
  const nonCustomerHome =
    !isDemo && authUser && authUser.role !== "CUSTOMER"
      ? roleHome(authUser.role)
      : null;
  const persona = isDemo ? workspace.persona : authUser?.role === "CUSTOMER" ? "customer" : "guest"; const path = usePathname(); const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && menu.current?.open && !menu.current.contains(event.target)) {
        menu.current.open = false;
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && menu.current?.open) {
        event.preventDefault();
        menu.current.open = false;
        menu.current.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);
  const bellHref =
    authUser?.role === "CUSTOMER"
      ? isDemo
        ? "/notifications?catalog=demo"
        : "/notifications"
      : authUser?.role === "PROVIDER_OWNER"
        ? "/dashboard/notifications"
        : authUser?.role === "PROVIDER_STAFF" || authUser?.role === "ADMIN"
          ? "/security"
          : "/login?next=%2Fnotifications";
  const bellLabel =
    authUser?.role === "CUSTOMER" || authUser?.role === "PROVIDER_OWNER"
      ? vi.discovery.header.notificationsLabel
      : authUser?.role === "PROVIDER_STAFF" || authUser?.role === "ADMIN"
        ? vi.discovery.header.notificationSettingsLabel
        : vi.discovery.header.notificationsLoginLabel;
  const bookingNavHref =
    nonCustomerHome && authUser
      ? authUser.role === "PROVIDER_OWNER"
        ? "/dashboard/bookings"
        : nonCustomerHome
      : "/bookings";
  const petsNavHref = nonCustomerHome ?? "/account/pets";
  const nav = <><Link href="/discover" prefetch={false}>{vi.discovery.header.home}</Link><Link href="/discover#results" prefetch={false}>{vi.discovery.header.services}</Link><Link href="/discover" aria-current={path === "/discover" ? "page" : undefined}>{vi.discovery.header.providers}</Link><Link href={bookingNavHref} prefetch={false}>{vi.discovery.header.booking}</Link><Link href={petsNavHref} prefetch={false}>{vi.discovery.header.pets}</Link><span title={vi.discovery.header.contactUnavailable}><button type="button" disabled aria-label={vi.discovery.header.contactLabel}>{vi.discovery.header.contact}</button></span></>;
  return <header className={styles.header}>
    <a className={styles.skip} href="#discovery-content">{vi.discovery.header.skip}</a>
    <div className={`${styles.container} ${styles.headerInner}`}><Brand />
      <nav className={styles.desktopNav} aria-label={vi.discovery.header.navigation}>{nav}</nav>
      <div className={styles.headerActions}>
        <Link
          href={bellHref}
          prefetch={false}
          aria-label={bellLabel}
          title={bellLabel}
          data-testid="discovery-notifications-link"
          className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-[var(--surface-primary)] text-[var(--accent-hover)] transition-colors hover:bg-[var(--accent-soft)]"
        >
          <Bell size={20} aria-hidden="true" />
          {authUser?.role === "CUSTOMER" && <UnreadBadge hideWhenZero compact />}
        </Link>
        {nonCustomerHome && authUser ? <Link href={nonCustomerHome} prefetch={false} className={styles.customer} aria-label={vi.discovery.header.customerLabel}><UserRound size={24} aria-hidden="true" /><span>{authUser.fullName}</span></Link> : persona === "guest" ? <Link className={styles.login} href="/login" prefetch={false}><CalendarDays size={20} aria-hidden="true" />{vi.discovery.header.login}</Link> : <Link href="/account" prefetch={false} className={styles.customer} aria-label={vi.discovery.header.customerLabel}><UserRound size={24} aria-hidden="true" /><span>{authUser?.fullName ?? vi.discovery.header.customer}</span></Link>}
        <span className={styles.language} title={vi.common.language.unavailable}><button type="button" disabled aria-label={vi.discovery.header.languageLabel}>VI / EN</button></span>
        <details ref={menu} className={styles.mobileNav} onKeyDown={e => { if (e.key === "Escape" && menu.current?.open) { e.preventDefault(); menu.current.open = false; menu.current.querySelector("summary")?.focus(); } }} onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}>
          <summary aria-label={vi.common.a11y.openNavigation}><Menu size={22} aria-hidden="true" /></summary><nav aria-label={vi.common.a11y.compactNavigation} onClick={() => { menu.current?.removeAttribute("open"); menu.current?.querySelector("summary")?.focus(); }}>{nav}</nav>
        </details>
      </div>
    </div>
  </header>;
}
