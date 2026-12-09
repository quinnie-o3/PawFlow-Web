"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import {
  Building2,
  ChevronDown,
  Compass,
  LogOut,
  Scissors,
  Shield,
  Star,
  UserCircle,
  Users,
} from "lucide-react";
import UserAvatar from "@/components/ui/UserAvatar";
import { cleanupLocalPushSession } from "@/features/push/manager";
import { logout } from "@/features/session/client";
import { useSession } from "@/features/session/SessionProvider";
import { vi } from "@/lib/locale";
import styles from "./AccountMenu.module.css";

export type AccountMenuRole = "PROVIDER_OWNER" | "PROVIDER_STAFF" | "ADMIN";

type MenuLinkItem = Readonly<{
  key: string;
  href: string;
  label: string;
  icon:
    | "profile"
    | "staff"
    | "providerReviews"
    | "staffProfile"
    | "staffServices"
    | "security"
    | "discover";
}>;

export function getAccountMenuLinks(role: AccountMenuRole): readonly MenuLinkItem[] {
  const items = vi.common.accountMenu.items;
  if (role === "PROVIDER_OWNER") {
    return [
      { key: "providerProfile", href: "/dashboard/profile", label: items.providerProfile, icon: "profile" },
      { key: "providerStaff", href: "/dashboard/staff", label: items.providerStaff, icon: "staff" },
      { key: "providerReviews", href: "/dashboard/reviews", label: items.providerReviews, icon: "providerReviews" },
      { key: "security", href: "/security", label: items.security, icon: "security" },
      { key: "discover", href: "/discover", label: items.discover, icon: "discover" },
    ];
  }
  if (role === "PROVIDER_STAFF") {
    return [
      { key: "staffProfile", href: "/staff/profile", label: items.staffProfile, icon: "staffProfile" },
      { key: "staffServices", href: "/staff/services", label: items.staffServices, icon: "staffServices" },
      { key: "security", href: "/security", label: items.security, icon: "security" },
      { key: "discover", href: "/discover", label: items.discover, icon: "discover" },
    ];
  }
  return [
    { key: "security", href: "/security", label: items.security, icon: "security" },
    { key: "discover", href: "/discover", label: items.discover, icon: "discover" },
  ];
}

function MenuIcon({ icon }: { icon: MenuLinkItem["icon"] }) {
  if (icon === "profile") return <Building2 size={16} aria-hidden="true" />;
  if (icon === "staff") return <Users size={16} aria-hidden="true" />;
  if (icon === "providerReviews") return <Star size={16} aria-hidden="true" />;
  if (icon === "staffProfile") return <UserCircle size={16} aria-hidden="true" />;
  if (icon === "staffServices") return <Scissors size={16} aria-hidden="true" />;
  if (icon === "security") return <Shield size={16} aria-hidden="true" />;
  return <Compass size={16} aria-hidden="true" />;
}

export default function AccountMenu({
  role,
  displayName,
  showName = false,
  avatarSize = 40,
}: {
  role: AccountMenuRole;
  displayName?: string | null;
  showName?: boolean;
  avatarSize?: number;
}) {
  const router = useRouter();
  const { status, session } = useSession();
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const logoutLockRef = useRef(false);

  const [open, setOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  const sessionUser =
    status === "authenticated" && session?.user?.role === role
      ? session.user
      : null;

  const resolvedName =
    sessionUser?.fullName.trim() ||
    displayName?.trim() ||
    vi.common.accountMenu.roles[role];
  const resolvedEmail = sessionUser?.email ?? null;
  const roleLabel = vi.common.accountMenu.roles[role];
  const links = getAccountMenuLinks(role);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      if (
        !loggingOut &&
        event.target instanceof Node &&
        !containerRef.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    }
    function handleDocumentKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape" && !loggingOut) {
        event.preventDefault();
        setOpen(false);
        window.requestAnimationFrame(() => {
          triggerRef.current?.focus();
        });
      }
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleDocumentKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleDocumentKeyDown);
    };
  }, [open, loggingOut]);

  function getMenuItems(): HTMLElement[] {
    if (!menuRef.current) return [];
    return Array.from(
      menuRef.current.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not(:disabled)',
      ),
    );
  }

  function focusItem(index: number) {
    const items = getMenuItems();
    if (items.length === 0) return;
    const bounded = ((index % items.length) + items.length) % items.length;
    items[bounded]?.focus();
  }

  function openAndFocus(position: "first" | "last") {
    setLogoutError(null);
    setOpen(true);
    window.requestAnimationFrame(() => {
      const items = getMenuItems();
      if (items.length === 0) return;
      const target = position === "first" ? items[0] : items[items.length - 1];
      target?.focus();
    });
  }

  function closeMenu(restoreFocus: boolean) {
    if (loggingOut) return;
    setOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    }
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      openAndFocus("first");
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      openAndFocus("last");
      return;
    }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      closeMenu(true);
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = getMenuItems();
    const currentIndex =
      document.activeElement instanceof HTMLElement
        ? items.indexOf(document.activeElement)
        : -1;

    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusItem(currentIndex === -1 ? 0 : currentIndex + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      focusItem(currentIndex === -1 ? items.length - 1 : currentIndex - 1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      focusItem(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      focusItem(items.length - 1);
      return;
    }
    if (event.key === "Tab") {
      closeMenu(false);
    }
  }

  function handleContainerBlur(event: FocusEvent<HTMLDivElement>) {
    if (
      !loggingOut &&
      event.relatedTarget instanceof Node &&
      !event.currentTarget.contains(event.relatedTarget)
    ) {
      setOpen(false);
    }
  }

  async function handleLogout() {
    if (logoutLockRef.current) return;
    logoutLockRef.current = true;
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await cleanupLocalPushSession();
      await logout();
      setOpen(false);
      router.replace("/login");
    } catch {
      setLogoutError(vi.common.accountMenu.logoutError);
    } finally {
      logoutLockRef.current = false;
      setLoggingOut(false);
    }
  }

  return (
    <div
      ref={containerRef}
      className={styles.container}
      onBlur={handleContainerBlur}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`${styles.trigger}${showName ? "" : ` ${styles.triggerCompact}`}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`${vi.common.accountMenu.openLabel}: ${resolvedName}`}
        onClick={() => {
          if (open) {
            closeMenu(false);
          } else {
            setLogoutError(null);
            setOpen(true);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <UserAvatar size={avatarSize} />
        {showName && (
          <span className={styles.triggerName}>{resolvedName}</span>
        )}
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={`${styles.chevron}${open ? ` ${styles.chevronOpen}` : ""}`}
        />
      </button>

      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={vi.common.accountMenu.menuLabel}
          className={styles.menu}
          onKeyDown={handleMenuKeyDown}
        >
          <div className={styles.summary}>
            <p className={styles.summaryName}>{resolvedName}</p>
            <p className={styles.summaryRole}>{roleLabel}</p>
            {resolvedEmail && (
              <p className={styles.summaryEmail}>{resolvedEmail}</p>
            )}
          </div>

          <div className={styles.itemList}>
            {links.map((item) => (
              <Link
                key={item.key}
                href={item.href}
                prefetch={false}
                role="menuitem"
                tabIndex={-1}
                className={styles.item}
                onClick={() => setOpen(false)}
              >
                <MenuIcon icon={item.icon} />
                <span>{item.label}</span>
              </Link>
            ))}

            <hr className={styles.divider} />

            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={loggingOut}
              className={`${styles.item} ${styles.logoutItem}`}
              onClick={() => void handleLogout()}
            >
              <LogOut size={16} aria-hidden="true" />
              <span>
                {loggingOut
                  ? vi.common.accountMenu.items.loggingOut
                  : vi.common.accountMenu.items.logout}
              </span>
            </button>
          </div>

          {logoutError && (
            <p role="alert" className={styles.errorBox}>
              {logoutError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
