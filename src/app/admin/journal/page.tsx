import { Glass, PageHeader } from "@/components/ui";
import { formatShort } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Journal" };

export default async function AdminJournalPage({ searchParams }: PageProps<"/admin/journal">) {
  const q = String((await searchParams).action ?? "").trim();
  const supabase = await createClient();
  let query = supabase.from("audit_logs").select("*, profiles(steam_name)").order("created_at", { ascending: false }).limit(300);
  if (q) query = query.ilike("action", `${q.replace(/[%_\\]/g, "\\$&")}%`);
  const { data } = await query;
  return (
    <>
      <PageHeader eyebrow="Administration" title="Journal">Toutes les actions sensibles (résultats, forfaits, litiges, inscriptions, rôles, équipes) sont enregistrées ici. 300 dernières lignes.</PageHeader>
      <form className="mb-6 flex gap-2" action="/admin/journal">
        <input name="action" defaultValue={q} placeholder="Filtrer par action (ex. match, team, registration)" aria-label="Filtrer par action"
          className="h-11 w-full max-w-md rounded-xl bg-black/30 px-3.5 ring-1 ring-inset ring-white/10 focus:outline-none focus:ring-2 focus:ring-charge/70" />
        <button className="glass h-11 !rounded-full px-5 text-sm">Filtrer</button>
      </form>
      <Glass className="overflow-x-auto">
        <table className="w-full min-w-[48rem] text-sm">
          <thead><tr className="eyebrow border-b border-line text-left [&>th]:px-4 [&>th]:py-3 [&>th]:font-normal"><th>Date</th><th>Par</th><th>Action</th><th>Détails</th></tr></thead>
          <tbody>
            {(data ?? []).map((l) => (
              <tr key={l.id} className="border-b border-line/60 align-top last:border-0 [&>td]:px-4 [&>td]:py-2.5">
                <td className="tabular whitespace-nowrap text-dim">{formatShort(l.created_at)}</td>
                <td className="whitespace-nowrap">{(l.profiles as { steam_name: string } | null)?.steam_name ?? "Système"}</td>
                <td className="tabular whitespace-nowrap text-charge">{l.action}</td>
                <td><code className="block max-w-xl truncate text-xs text-dim" title={JSON.stringify(l.details)}>{JSON.stringify(l.details)}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Glass>
    </>
  );
}
