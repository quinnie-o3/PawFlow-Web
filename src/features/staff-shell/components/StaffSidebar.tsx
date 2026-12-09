"use client";

import { vi } from "@/lib/locale";
import Image from "next/image";
import Link from "next/link";
import UserAvatar from "@/components/ui/UserAvatar";
import { useSession } from "@/features/session/SessionProvider";
import StaffNavigation from "./StaffNavigation";
import styles from "../staffShell.module.css";

export default function StaffSidebar() {
  const { status, session } = useSession();
  const staffName =
    status === "authenticated" &&
    session?.user?.role === "PROVIDER_STAFF" &&
    session.user.fullName.trim()
      ? session.user.fullName.trim()
      : vi.staff.shell.defaultName;

  return <aside className={styles.sidebar} aria-label={vi.staff.shell.sidebar.areaLabel}>
    <Link href="/staff/bookings" prefetch={false} className={styles.sidebarBrand} aria-label="PawFlow Staff">
      <Image src="/sidebar-logo.png" width={78} height={78} alt="" />
      <Image src="/webname.png" width={317} height={82} alt="PawFlow" />
    </Link>
    <div className={styles.profile}>
      <UserAvatar size={54} className={styles.avatar} />
      <div><p>{staffName}</p><span>{vi.staff.shell.sidebar.bookings}{" "}<strong>{vi.staff.shell.sidebar.staffRole}</strong></span></div>
    </div>
    <StaffNavigation label={vi.staff.shell.sidebar.navigationLabel} surface="sidebar" />
  </aside>;
}
