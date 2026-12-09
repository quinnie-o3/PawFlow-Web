"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { vi } from "@/lib/locale";
import { inboxReturnHref } from "../notifications/model";
import { useCustomerInbox } from "./CustomerInboxProvider";
import styles from "./inbox.module.css";

/** A verified inbox origin remains available even if the target screen fails to load. */
export default function InboxReturnLink() {
  const path = usePathname();
  const params = useSearchParams();
  const liveId = params.get("fromNotification");
  const demoId = params.get("fromInbox");
  const id = liveId ?? demoId;
  const { state } = useCustomerInbox();
  const items = state.detailItem
    ? [state.detailItem, ...state.items]
    : state.items;
  const href = inboxReturnHref(id, path, items);
  if (!href) return null;
  const returnHref =
    !liveId &&
    params.getAll("catalog").length === 1 &&
    params.get("catalog") === "demo"
      ? `${href}?catalog=demo`
      : href;
  return (
    <nav
      className={styles.returnBanner}
      data-discovery={path.startsWith("/providers/") || undefined}
      aria-label={vi.customerInbox.title}
      data-testid="inbox-return-link"
    >
      <Link href={returnHref} className={styles.back}>
        ← {vi.customerInbox.back}
      </Link>
    </nav>
  );
}
