"use client";
import { Printer } from "lucide-react";

export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()}
      className="inline-flex h-10 items-center gap-2 rounded-full border border-line px-4 text-sm text-dim hover:border-charge hover:text-ink focus-visible:outline-2 focus-visible:outline-charge">
      <Printer className="size-4" aria-hidden /> Télécharger en PDF
    </button>
  );
}
