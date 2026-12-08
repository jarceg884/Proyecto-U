import Link from "next/link";

/** Monograma + nombre del producto, idéntico al del login (spec 009). */
export function BrandMark({ label }: { label: string }) {
  return (
    <Link
      href="/"
      aria-label={label}
      className="inline-flex shrink-0 items-center gap-2.5 rounded-md"
    >
      <span
        aria-hidden="true"
        className="flex size-7 items-center justify-center rounded-md bg-accent text-[11px] font-bold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.15)]"
      >
        TA
      </span>
      <span className="text-sm font-semibold tracking-tight text-foreground">
        Trust Agent
      </span>
    </Link>
  );
}
