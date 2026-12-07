import { Glass, PageHeader, Select } from "@/components/ui";
import { getTeams, getTournament } from "@/lib/data";
import { formatShort } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Journal" };

const UUID = /^[0-9a-f-]{36}$/i;
const input = "h-11 w-full rounded-xl bg-black/30 px-3.5 ring-1 ring-inset ring-white/10 focus:outline-none focus:ring-2 focus:ring-charge/70";
const show = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** Journal d'audit, non modifiable (la base refuse toute modification ou suppression). */
export default async function AdminJournalPage({ searchParams }: PageProps<"/admin/journal">) {
  const sp = await searchParams;
  const get = (k: string) => String(sp[k] ?? "").trim();
  const f = { action: get("action"), team: get("equipe"), player: get("joueur"), match: get("match"), user: get("par") };
  const supabase = await createClient();
  const [teams, current, { data: admins }] = await Promise.all([
    getTeams(), getTournament(),
    supabase.from("profiles").select("id, steam_name").in("role", ["admin", "superadmin"]).order("steam_name"),
  ]);
  const editionTeams = [...teams.values()].filter((t) => t.tournament_id === current?.tournament.id).sort((a, b) => a.name.localeCompare(b.name, "fr"));

  let query = supabase.from("audit_logs").select("*, profiles(steam_name)").order("created_at", { ascending: false }).limit(300);
  if (f.action) query = query.ilike("action", `${f.action.replace(/[%_\\]/g, "\\$&")}%`);
  if (UUID.test(f.team)) query = query.eq("team_id", f.team);
  if (UUID.test(f.match)) query = query.eq("match_id", f.match);
  if (UUID.test(f.user)) query = query.eq("actor_id", f.user);
  if (f.player) {
    const { data: ps } = await supabase.from("profiles").select("id").ilike("steam_name", `%${f.player.replace(/[%_\\]/g, "\\$&")}%`).limit(50);
    query = query.in("profile_id", (ps ?? []).map((p) => p.id).concat("00000000-0000-0000-0000-000000000000"));
  }
  const { data } = await query;

  return (
    <>
      <PageHeader eyebrow="Administration" title="Journal">
        Chaque action sensible est enregistrée avec sa date, son auteur, l&apos;objet concerné, l&apos;état avant et après et le commentaire.
        Le journal ne peut être ni modifié ni effacé. 300 dernières lignes correspondant aux filtres.
      </PageHeader>
      <form className="mb-6 grid gap-3 sm:grid-cols-3 lg:grid-cols-6" action="/admin/journal">
        <input name="action" defaultValue={f.action} placeholder="Action (ex. match, result, team)" aria-label="Filtrer par action" className={input} />
        <Select name="equipe" defaultValue={f.team} aria-label="Filtrer par équipe">
          <option value="">Toutes les équipes</option>
          {editionTeams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
        <input name="joueur" defaultValue={f.player} placeholder="Joueur concerné (pseudo)" aria-label="Filtrer par joueur" className={input} />
        <input name="match" defaultValue={f.match} placeholder="Identifiant du match" aria-label="Filtrer par match" className={input} />
        <Select name="par" defaultValue={f.user} aria-label="Filtrer par auteur">
          <option value="">Tous les auteurs</option>
          {(admins ?? []).map((a) => <option key={a.id} value={a.id}>{a.steam_name}</option>)}
        </Select>
        <button className="glass h-11 !rounded-full px-5 text-sm">Filtrer</button>
      </form>
      <Glass className="overflow-x-auto">
        <table className="w-full min-w-[60rem] text-sm">
          <thead>
            <tr className="eyebrow border-b border-line text-left [&>th]:px-4 [&>th]:py-3 [&>th]:font-normal">
              <th>Date</th><th>Par</th><th>Action</th><th>Objet</th><th>Avant</th><th>Après</th><th>Commentaire</th>
            </tr>
          </thead>
          <tbody>
            {(data ?? []).map((l) => (
              <tr key={l.id} className="border-b border-line/60 align-top last:border-0 [&>td]:px-4 [&>td]:py-2.5">
                <td className="tabular whitespace-nowrap text-dim">{formatShort(l.created_at)}</td>
                <td className="whitespace-nowrap">{(l.profiles as { steam_name: string } | null)?.steam_name ?? "Système"}</td>
                <td className="tabular whitespace-nowrap text-charge">{l.action}</td>
                <td className="whitespace-nowrap text-dim">
                  {l.team_id ? teams.get(l.team_id)?.name ?? "Équipe" : l.entity_type}
                  {l.match_id && <a className="ml-1 text-charge" href={`/matchs/${l.match_id}`}>match</a>}
                </td>
                <td><code className="block max-w-[16rem] truncate text-xs text-dim" title={show(l.before)}>{show(l.before)}</code></td>
                <td><code className="block max-w-[16rem] truncate text-xs text-dim" title={show(l.after)}>{show(l.after)}</code></td>
                <td className="max-w-[16rem] text-dim">{l.comment}</td>
              </tr>
            ))}
            {(data ?? []).length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-dim">Aucune entrée.</td></tr>}
          </tbody>
        </table>
      </Glass>
    </>
  );
}
