"use client";
// Bandeau affiché quand une page publique montre une ancienne édition (?edition=…).
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

export function EditionNote() {
  const edition = useSearchParams().get("edition");
  const path = usePathname();
  if (!edition || path.startsWith("/admin")) return null;
  return (
    <p className="mx-auto mt-4 w-full max-w-6xl px-4 text-sm text-charge print:hidden md:px-6">
      Vous consultez une édition passée. <Link href={path} className="underline">Revenir à l&apos;édition en cours</Link>
    </p>
  );
}
