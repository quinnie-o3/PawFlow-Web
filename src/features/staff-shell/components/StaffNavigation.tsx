"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, Scissors, UserCircle } from "lucide-react";
import { vi } from "@/lib/locale";
import styles from "../staffShell.module.css";

const STAFF_NAV_ITEMS = [
  { href: "/staff/bookings", label: vi.staff.shell.bookings, icon: "bookings" },
  { href: "/staff/services", label: vi.staff.shell.services, icon: "services" },
  { href: "/staff/profile", label: vi.staff.shell.profile, icon: "profile" },
] as const;

function NavIcon({ icon }: { icon: (typeof STAFF_NAV_ITEMS)[number]["icon"] }) {
  if (icon === "bookings") return <CalendarDays size={22} aria-hidden="true" />;
  if (icon === "services") return <Scissors size={22} aria-hidden="true" />;
  return <UserCircle size={22} aria-hidden="true" />;
}

export default function StaffNavigation({
  label,
  compact = false,
  surface = "sidebar",
  onNavigate,
}: {
  label: string;
  compact?: boolean;
  surface?: "sidebar" | "panel";
  onNavigate?: () => void;
}) {
  const pathname = usePathname() ?? "";
  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`);

  const navClass = compact
    ? `${styles.topNavigation} flex items-center gap-7`
    : `${styles.navigation} gap-2`;

  return (
    <nav aria-label={label} className={navClass}>
      {STAFF_NAV_ITEMS.map((item) => {
        const active = isActive(item.href);
        const linkClass = compact
          ? active
            ? "whitespace-nowrap"
            : "whitespace-nowrap !no-underline !text-[#595959] hover:!text-[#410075]"
          : surface === "panel"
            ? active
              ? "!bg-[#f5ebff] !text-[#410075] !font-bold"
              : "!bg-transparent !text-[#1f1633] !font-semibold hover:!bg-[#f5ebff] hover:!text-[#410075]"
            : active
              ? "!bg-[#f6f8fa] !text-[#3025a7]"
              : "!bg-transparent !text-white !font-semibold hover:!bg-white/15";

        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={false}
            aria-current={active ? "page" : undefined}
            className={linkClass}
            onClick={onNavigate}
          >
            {!compact && <NavIcon icon={item.icon} />}
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
