"use client";

import { useEffect, useState } from "react";
import {
  createErrorReport,
  reportClientError,
} from "@/lib/observability/errorReport";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [referenceId] = useState(
    () =>
      createErrorReport(error, {
        boundary: "global-root",
        digest: error.digest,
      }).correlationId,
  );

  useEffect(() => {
    reportClientError(error, {
      boundary: "global-root",
      digest: error.digest,
      correlationId: referenceId,
    });
  }, [error, referenceId]);

  return (
    <html lang="vi">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#fbf6ff",
          color: "#252525",
          fontFamily: "Arial, Helvetica, sans-serif",
          padding: "24px",
        }}
      >
        <main
          style={{
            width: "100%",
            maxWidth: "540px",
            backgroundColor: "#ffffff",
            border: "1px solid #cccccc",
            borderRadius: "20px",
            padding: "32px",
            textAlign: "center",
          }}
        >
          <p
            style={{
              margin: 0,
              fontSize: "13px",
              fontWeight: 700,
              color: "#410075",
              letterSpacing: "0.04em",
            }}
          >
            PAWFLOW
          </p>
          <h1 style={{ margin: "10px 0 0", fontSize: "24px", lineHeight: 1.3 }}>
            Hệ thống đang tạm thời gián đoạn
          </h1>
          <p
            role="alert"
            style={{
              margin: "12px 0 0",
              fontSize: "15px",
              lineHeight: 1.5,
              color: "#595959",
            }}
          >
            Không thể khởi tạo giao diện ứng dụng lúc này. Vui lòng thử tải lại
            trang hoặc quay lại sau ít phút.
          </p>
          <p
            style={{
              margin: "16px 0 0",
              padding: "8px 12px",
              borderRadius: "8px",
              backgroundColor: "#fbf6ff",
              fontSize: "13px",
              color: "#595959",
            }}
          >
            Mã tham chiếu:{" "}
            <code data-testid="global-error-reference-id">{referenceId}</code>
          </p>
          <div
            style={{
              marginTop: "24px",
              display: "flex",
              gap: "12px",
              justifyContent: "center",
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              onClick={reset}
              style={{
                height: "44px",
                padding: "0 20px",
                border: 0,
                borderRadius: "8px",
                backgroundColor: "#410075",
                color: "#ffffff",
                fontSize: "15px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Thử tải lại
            </button>
            <a
              href="/discover"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                height: "44px",
                padding: "0 20px",
                borderRadius: "8px",
                border: "1px solid #cccccc",
                color: "#252525",
                textDecoration: "none",
                fontSize: "15px",
                fontWeight: 600,
              }}
            >
              Về trang khám phá
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
