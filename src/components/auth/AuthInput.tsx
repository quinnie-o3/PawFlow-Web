import { useId, type InputHTMLAttributes } from "react";

type AuthInputProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string | null;
  errorId?: string;
};

export default function AuthInput({
  label,
  id,
  error,
  errorId,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  ...inputProps
}: AuthInputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const resolvedErrorId = errorId ?? `${inputId}-error`;
  const hasError = Boolean(error && error.trim().length > 0);
  const describedByIds = [
    hasError ? resolvedErrorId : null,
    ariaDescribedBy ?? null,
  ]
    .filter((value): value is string => Boolean(value && value.trim().length > 0))
    .join(" ");

  return (
    <div className="flex w-full flex-col gap-[5px]">
      <div className="relative">
        <label
          htmlFor={inputId}
          className="absolute left-[15px] top-0 z-10 -translate-y-1/2 bg-[var(--surface-primary)] px-[5px] text-[12px] leading-none text-[var(--text-secondary)]"
        >
          {label}
        </label>
        <input
          id={inputId}
          aria-invalid={ariaInvalid ?? (hasError ? true : undefined)}
          aria-describedby={describedByIds || undefined}
          {...inputProps}
          className="h-[54px] w-full rounded-[var(--radius-md)] border bg-transparent px-5 text-[16px] leading-[22px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />
      </div>
      <div
        id={resolvedErrorId}
        role={hasError ? "alert" : undefined}
        aria-live="polite"
        className="min-h-4 px-5 text-[12px] leading-4 text-red-700"
      >
        {hasError ? error : ""}
      </div>
    </div>
  );
}
