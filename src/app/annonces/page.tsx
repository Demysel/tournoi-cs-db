import type { Metadata } from "next";
import Link from "next/link";
import { Megaphone } from "lucide-react";
import { Empty, Glass, PageHeader } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Announcement } from "@/lib/types";

export const metadata: Metadata = { title: "Annonces" };

/** Annonces de l'organisation (ouverture et clôture des inscriptions, lancement, règlement, messages à tous), publiques. */
export default async function AnnoncesPage() {
  const supabase = await createClient();
  const { data } = await supabase.from("announcements").select("*").order("created_at", { ascending: false }).limit(100);
  const items = (data ?? []) as Announcement[];
  return (
    <>
      <PageHeader eyebrow="Communication" title="Annonces">Les annonces de l&apos;organisation, de la plus récente à la plus ancienne.</PageHeader>
      {items.length === 0 ? (
        <Empty icon={<Megaphone className="size-8" />} title="Aucune annonce pour le moment" />
      ) : (
        <ol className="grid gap-3">
          {items.map((a) => (
            <li key={a.id}>
              <Glass className="p-6">
                <p className="eyebrow mb-1">{formatDateTime(a.created_at)}</p>
                <h2 className="text-lg font-semibold">{a.title}</h2>
                {a.body && <p className="mt-2 whitespace-pre-line text-dim">{a.body}</p>}
                {a.link && <Link href={a.link} className="mt-3 inline-block text-sm text-charge">Voir →</Link>}
              </Glass>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
