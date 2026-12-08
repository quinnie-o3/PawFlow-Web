import { vi } from "@/lib/locale";
import Link from "next/link";
import { usePathname } from "next/navigation";
import UserAvatar from "@/components/ui/UserAvatar";
import { useSession } from "@/features/session/SessionProvider";
import UnreadBadge from "@/features/customer-notifications/UnreadBadge";
import CustomerAsset from "./CustomerAsset";
import styles from "../customerShell.module.css";

export default function CustomerSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const sessionState = useSession();
  const fullName =
    sessionState.status === "authenticated" &&
    sessionState.session?.user?.fullName?.trim()
      ? sessionState.session.user.fullName.trim()
      : vi.customer.shell.sidebar.role;
  const path = usePathname();
  return <div className={styles.sidebarContent}>
    <div className={styles.identity}>
      <UserAvatar size={54} className={styles.avatar} />
      <div className={styles.identityText}>
        <p className={styles.customerName}>{fullName}</p>
        <div className={styles.role}><span>{vi.customer.shell.sidebar.role}</span><span>{vi.customer.shell.sidebar.you}</span><CustomerAsset name="identity" /></div>
      </div>
    </div>
    <nav aria-label={vi.customer.shell.sidebar.label} className={styles.sidebarNav}>
      <Link href="/account" prefetch={false} className={path.startsWith("/account") ? styles.sidebarActive : undefined} aria-current={path.startsWith("/account") ? "page" : undefined} onClick={onNavigate}>
        <CustomerAsset name="account" /><span>{vi.customer.shell.sidebar.account}</span>
      </Link>
      <Link href="/bookings" prefetch={false} className={path.startsWith("/bookings") ? styles.sidebarActive : undefined} aria-current={path.startsWith("/bookings") ? "page" : undefined} onClick={onNavigate}><CustomerAsset name="bookings" /><span>{vi.customer.shell.sidebar.bookedServices}</span></Link>
      <Link href="/notifications" prefetch={false} className={path.startsWith("/notifications") ? styles.sidebarActive : undefined} aria-current={path.startsWith("/notifications") ? "page" : undefined} onClick={onNavigate}><CustomerAsset name="notifications" /><span>{vi.customer.shell.sidebar.notifications}</span><UnreadBadge /></Link>
    </nav>
  </div>;
}
