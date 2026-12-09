import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70vh] w-full max-w-[560px] flex-col items-center justify-center px-6 py-12 text-center">
      <div className="w-full rounded-[20px] border border-[var(--border)] bg-[var(--surface)] p-8 shadow-sm">
        <p className="text-[14px] font-bold tracking-wider text-[var(--accent-hover)]">
          404 · PAWFLOW
        </p>
        <h1 className="mt-2 text-[26px] font-bold leading-[34px] text-[var(--text-primary)]">
          Không tìm thấy trang bạn yêu cầu
        </h1>
        <p className="mt-3 text-[15px] leading-[22px] text-[var(--text-secondary)]">
          Đường dẫn có thể đã thay đổi hoặc nội dung hiện không còn tồn tại trên
          hệ thống.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/discover"
            prefetch={false}
            style={{ color: "#ffffff" }}
            className="inline-flex h-11 items-center justify-center rounded-[8px] bg-[var(--accent-hover)] px-5 text-[15px] font-semibold !text-white transition-colors hover:bg-[var(--accent)]"
          >
            Khám phá cơ sở dịch vụ
          </Link>
          <Link
            href="/login"
            prefetch={false}
            className="inline-flex h-11 items-center justify-center rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-5 text-[15px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-primary)]"
          >
            Đăng nhập
          </Link>
        </div>
      </div>
    </main>
  );
}
