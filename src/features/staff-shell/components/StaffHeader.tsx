"use client";

import { vi, formatMessage } from "@/lib/locale";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { Menu } from "lucide-react";
import UserAvatar from "@/components/ui/UserAvatar";
import { useSession } from "@/features/session/SessionProvider";
import StaffNavigation from "./StaffNavigation";
import styles from "../staffShell.module.css";

export default function StaffHeader() {
  const { status, session } = useSession();
  const staffName =
    status === "authenticated" &&
    session?.user?.role === "PROVIDER_STAFF" &&
    session.user.fullName.trim()
      ? session.user.fullName.trim()
      : vi.staff.shell.defaultName;
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) menu.current?.removeAttribute("open");
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, []);

  function closeMenu() {
    if (!menu.current) return;
    menu.current.open = false;
    menu.current.querySelector("summary")?.focus();
  }

  return <header className={styles.header}>
    <Link href="/staff/bookings" prefetch={false} className={styles.logo} aria-label={vi.staff.shell.header.homeLabel}>
      <Image src="/logo.png" width={60} height={60} alt="" />
      <Image src="/name.png" width={317} height={82} alt="PawFlow" />
    </Link>
    <div className={styles.desktopNavigation}><StaffNavigation label="Menu Staff" compact /></div>
    <div className={styles.headerActions}>
      <span className={styles.identity}>{formatMessage(vi.staff.shell.staffIdentity, { name: staffName })}</span>
      <UserAvatar size={44} className={styles.avatar} />
      <span className={styles.language} title={vi.staff.shell.header.languageUnavailable}>VI / EN</span>
      <details ref={menu} className={styles.mobileMenu}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
            event.currentTarget.open = false;
          }
        }}
        onKeyDown={(event) => { if (event.key === "Escape" && menu.current?.open) { event.preventDefault(); closeMenu(); } }}>
        <summary aria-label={vi.staff.shell.header.openMenu}><Menu size={22} aria-hidden="true" /></summary>
        <div className={styles.menuPanel}><p>{formatMessage(vi.staff.shell.mobileIdentity, { name: staffName, workspace: vi.staff.shell.workspaceLabel })}</p><StaffNavigation label={vi.staff.shell.header.compactMenu} onNavigate={closeMenu} /></div>
      </details>
    </div>
  </header>;
}
