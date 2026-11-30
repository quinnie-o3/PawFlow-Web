"use client";

import { formatMessage, vi } from "../../../lib/locale";
import {
  getAdminErrorMessage,
  type AdminActivityLog,
} from "../../admin-workspace/liveApi";
import styles from "../../admin-workspace/admin.module.css";
import localStyles from "../adminActivityLogs.module.css";
import {
  formatActivityLogMetadata,
  formatVietnamTimestampMs,
  getActivityActionLabel,
  getActivityTargetTypeLabel,
  type ActivityLogDetailState,
} from "../adminActivityLogsLogic";

export default function AdminActivityLogDetails({
  logId,
  summaryLog,
  detailState,
  cooldownSeconds,
  locked,
  onRetryDetail,
}: {
  logId: string;
  summaryLog: AdminActivityLog | null;
  detailState: ActivityLogDetailState;
  cooldownSeconds: number;
  locked: boolean;
  onRetryDetail: () => void;
}) {
  const live = vi.admin.activityLogs.live;
  const record =
    detailState.status === "not-found"
      ? null
      : (detailState.data ?? summaryLog);

  const formattedMetadata = record
    ? formatActivityLogMetadata(record.metadata)
    : null;

  return (
    <div>
      {detailState.status === "loading" && !detailState.data && (
        <div className={styles.state} role="status">
          <span className={styles.spinner} aria-hidden="true" />
          {live.detailLoading}
        </div>
      )}

      {detailState.status === "not-found" && (
        <div className={styles.state} role="alert">
          <h3>{live.detailNotFoundTitle}</h3>
          <p>{formatMessage(live.detailNotFoundDescription, { id: logId })}</p>
        </div>
      )}

      {detailState.status === "error" && (
        <div className={styles.feedbackError} role="alert">
          <div>
            <p>
              <strong>{live.detailErrorTitle}</strong>
            </p>
            {detailState.error && (
              <p>{getAdminErrorMessage(detailState.error, cooldownSeconds)}</p>
            )}
          </div>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={locked || cooldownSeconds > 0}
            onClick={onRetryDetail}
          >
            {live.retryDetail}
          </button>
        </div>
      )}

      {record && (
        <>
          <dl className={styles.fields}>
            <div>
              <dt>{live.fields.id}</dt>
              <dd className={styles.idTag}>#{record.id}</dd>
            </div>
            <div>
              <dt>{live.fields.createdAt}</dt>
              <dd className={localStyles.monoText}>
                {formatVietnamTimestampMs(record.createdAt)}
              </dd>
            </div>
            <div>
              <dt>{live.fields.createdAtRaw}</dt>
              <dd className={localStyles.monoText}>{record.createdAt}</dd>
            </div>
            <div>
              <dt>{live.fields.adminUserId}</dt>
              <dd className={styles.idTag}>#{record.adminUserId}</dd>
            </div>
            <div>
              <dt>{live.fields.action}</dt>
              <dd>{getActivityActionLabel(record.action)}</dd>
            </div>
            <div>
              <dt>{live.fields.actionCode}</dt>
              <dd className={localStyles.monoText}>{record.action}</dd>
            </div>
            <div>
              <dt>{live.fields.targetType}</dt>
              <dd>
                {getActivityTargetTypeLabel(record.targetType)} (
                {record.targetType})
              </dd>
            </div>
            <div>
              <dt>{live.fields.targetId}</dt>
              <dd className={styles.idTag}>#{record.targetId}</dd>
            </div>
          </dl>

          <section className={styles.sectionDivider}>
            <h3>{live.fields.metadataSection}</h3>
            {formattedMetadata?.kind === "null" ? (
              <p className={styles.lockNote}>{live.metadata.nullValue}</p>
            ) : formattedMetadata?.kind === "empty-object" ? (
              <p className={styles.lockNote}>{live.metadata.emptyObject}</p>
            ) : formattedMetadata ? (
              <dl className={localStyles.metadataList}>
                {formattedMetadata.entries.map((entry) => (
                  <div key={entry.key}>
                    <dt>{entry.label}</dt>
                    <dd
                      className={
                        entry.isNullValue ? localStyles.nullText : undefined
                      }
                    >
                      {entry.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}
