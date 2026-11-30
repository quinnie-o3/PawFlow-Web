import { formatMessage, vi } from "@/lib/locale";
import StaffDialog from "./StaffDialog";
import styles from "../staffBookings.module.css";

export default function StaffPermissionsDialog({
  staffName,
  onClose,
}: {
  staffName: string | null;
  onClose: () => void;
}) {
  const displayName = staffName?.trim() || vi.staff.shell.defaultName;

  return (
    <StaffDialog title={vi.staff.permissions.title} onClose={onClose}>
      <div className={styles.permissionCopy}>
        <p className={styles.permissionIdentity}>
          {formatMessage(vi.staff.permissions.identityLine, {
            name: displayName,
            workspace: vi.staff.shell.workspaceLabel,
          })}
        </p>
        <p>{vi.staff.permissions.membershipRule}</p>
        <p>{vi.staff.permissions.transitionsRule}</p>
        <p>{vi.staff.permissions.timingRule}</p>
        <p>{vi.staff.permissions.bookingProjectionRule}</p>
        <p>{vi.staff.permissions.restrictedAreasRule}</p>
        <p>{vi.staff.permissions.ownerPaymentRule}</p>
      </div>
    </StaffDialog>
  );
}
