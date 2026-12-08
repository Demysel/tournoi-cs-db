import Link from "next/link";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, Notice, PageHeader } from "@/components/ui";
import { MapImage } from "@/components/veto";
import { getTournament } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Cartes et veto" };

type MapRow = { id: string; name: string; pm_available: boolean; pm_checked_at: string | null; note: string; image_url: string | null };

/** Catalogue des cartes (pool Premier coché à la main, alerte quand Valve annonce un changement) et réglages du veto de l'édition courante. */
export default async function AdminCartesPage() {
  const current = await getTournament();
  const supabase = await createClient();
  const { data } = await supabase.from("maps").select("*").order("name");
  const maps = (data ?? []) as MapRow[];
  const { data: valve } = await supabase.rpc("admin_valve_news");
  const v = valve as { checked_at: string | null; last_error: string | null; news: { title: string; url: string; published_at: string; changes: string[] }[] } | null;
  const { data: problems } = current ? await supabase.rpc("admin_veto_problems", { p_tournament: current.tournament.id }) : { data: null };
  const { data: serversAuto } = await supabase.rpc("servers_auto");
  const s = current?.settings;
  const options = (pool: string[]) => [
    ...maps.filter((m) => m.pm_available).map((m) => ({ value: m.name, label: m.name })),
    ...pool.filter((x) => !maps.some((m) => m.name === x && m.pm_available)).map((x) => ({ value: x, label: `${x} (hors du pool Premier)` })),
  ];

  return (
    <>
      <PageHeader eyebrow="Administration" title="Cartes et veto">
        Catalogue des cartes, pools de l&apos;édition et déroulement du veto (bans et choix des capitaines). Chaque modification est inscrite au{" "}
        <Link href="/admin/journal?action=veto" className="text-charge">journal</Link>.
      </PageHeader>
      <div className="grid gap-6">
        <Notice tone="accent">
          Le pool Premier se coche ici, à la main (CS2 → Jouer → Premier). Chaque heure, le site lit les annonces officielles de CS2 sur Steam et
          vous prévient quand Valve change le pool.{" "}
          {v?.last_error ? `Dernière lecture impossible : ${v.last_error}` : v?.checked_at ? `Dernière lecture : ${formatDateTime(v.checked_at)}.` : "Première lecture dans l'heure."}
          Activez le veto seulement après un test réel à 10 joueurs avec les cartes du pool (sur le serveur de jeu, ou en partie privée sans serveur).
        </Notice>

        {v?.news.map((n) => (
          <Notice key={n.url} tone="bad">
            <strong>Valve change le pool Premier</strong> ({formatDateTime(n.published_at)}) : {n.changes.length ? n.changes.join(", ") : "voir l'annonce"}.{" "}
            <a href={n.url} target="_blank" rel="noreferrer" className="text-charge">{n.title}</a>. Mettez le catalogue à jour ci-dessous : l&apos;alerte
            disparaît dès qu&apos;une carte est enregistrée.
          </Notice>
        ))}

        {serversAuto && s && !s.veto_enabled && (
          <Notice tone="bad">
            <strong>Serveurs automatiques actifs, veto désactivé :</strong> un match n&apos;obtient un serveur qu&apos;une fois son veto terminé.
            Activez le veto ci-dessous, sinon aucun match ne recevra de serveur.
          </Notice>
        )}

        {current && s ? (
          <Glass className="p-6 md:p-8">
            <h2 className="mb-2 flex flex-wrap items-center gap-3 text-lg font-semibold">
              Veto — {current.tournament.name} <Badge tone={s.veto_enabled ? "good" : "muted"}>{s.veto_enabled ? "Activé" : "Désactivé"}</Badge>
            </h2>
            <p className="mb-6 text-sm text-dim">
              Séquence : <code>BAN A</code>, <code>BAN B</code>, <code>PICK A</code>… séparés par des virgules ; A est l&apos;équipe qui commence.
              La dernière carte restante est jouée : le pool compte une carte de plus que d&apos;étapes, et la séquence choisit autant de cartes que le
              format en joue moins une. Un veto déjà ouvert garde son pool et sa séquence.
            </p>
            {(problems as string[] | null)?.length ? (
              <div className="mb-6">
                <Notice tone={s.veto_enabled ? "bad" : "muted"}>
                  <strong>{s.veto_enabled ? "Veto impossible à ouvrir :" : "À corriger avant d'activer le veto :"}</strong>
                  <ul className="mt-1 list-disc pl-5">{(problems as string[]).map((p) => <li key={p}>{p}</li>)}</ul>
                </Notice>
              </div>
            ) : null}
            <RpcForm fn="admin_update_veto_settings" asJson="p" fixed={{ p_tournament: current.tournament.id }} submit="Enregistrer le veto" success="Réglages du veto enregistrés."
              fields={[
                { name: "veto_enabled", label: "Veto des cartes activé", type: "checkbox", defaultValue: s.veto_enabled, wide: true,
                  hint: "Refusé tant que les pools et les séquences ne sont pas cohérents." },
                { name: "map_pool", label: "Pool des poules", type: "multi", defaultValue: s.map_pool, options: options(s.map_pool),
                  hint: "Seules les cartes du pool Premier peuvent être cochées." },
                { name: "playoff_map_pool", label: "Pool de la phase finale", type: "multi", defaultValue: s.playoff_map_pool, options: options(s.playoff_map_pool),
                  hint: "Aucune carte cochée = même pool que les poules." },
                { name: "veto_bo1", label: "Séquence BO1", defaultValue: s.veto_sequences.bo1, required: true },
                { name: "veto_bo3", label: "Séquence BO3", defaultValue: s.veto_sequences.bo3, required: true },
                { name: "veto_bo5", label: "Séquence BO5", defaultValue: s.veto_sequences.bo5, required: true },
                { name: "veto_starter", label: "Équipe qui commence", type: "select", required: true, defaultValue: s.veto_starter, options: [
                  { value: "seed", label: "Meilleure tête de série (phase finale), première équipe du calendrier (poules)" },
                  { value: "other", label: "L'autre équipe" },
                ] },
                { name: "veto_side_rule", label: "Côtés de départ", type: "select", required: true, defaultValue: s.veto_side_rule, options: [
                  { value: "choice", label: "Choisis sur le site : l'adversaire de l'équipe qui choisit une carte ; sur la carte restante, l'équipe qui n'a pas fait le dernier ban" },
                  { value: "knife", label: "Round au couteau dans la partie (rien à choisir sur le site)" },
                ] },
                { name: "veto_replay_starter", label: "Partie de départage (après un match nul)", type: "select", required: true, defaultValue: s.veto_replay_starter, options: [
                  { value: "swap", label: "Nouveau veto complet, l'autre équipe commence" },
                  { value: "same", label: "Nouveau veto complet, la même équipe commence" },
                ] },
              ]} />
          </Glass>
        ) : (
          <Notice>Créez d&apos;abord une édition pour régler son veto.</Notice>
        )}

        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 text-lg font-semibold">Catalogue des cartes</h2>
          <p className="mb-6 text-sm text-dim">
            Liste commune à toutes les éditions. Une carte sortie du pool Premier bloque l&apos;ouverture des nouveaux vetos
            qui l&apos;utilisent, sans toucher aux vetos en cours. L&apos;image d&apos;une carte (PNG, JPEG ou WebP, 1 Mo au maximum, format paysage)
            remplace le dégradé de sa tuile dans le veto : utilisez une image que vous avez le droit de diffuser (votre propre capture du jeu par exemple). Historique dans le <Link href="/admin/journal?action=map" className="text-charge">journal</Link>.
          </p>
          <RpcForm fn="admin_save_map" fixed={{ p_id: null }} submit="Ajouter la carte" success="Carte ajoutée." resetOnSuccess className="sm:grid-cols-3"
            fields={[
              { name: "p_name", label: "Nom de la carte", required: true, placeholder: "Nom affiché dans CS2" },
              { name: "p_note", label: "Note (facultatif)", placeholder: "Ex. : saison 5" },
              { name: "p_pm_available", label: "Dans le pool Premier", type: "checkbox", defaultValue: true },
            ]} />
          {maps.length === 0 ? <p className="mt-6 text-sm text-dim">Aucune carte au catalogue.</p> : (
            <ul className="mt-6 grid gap-2">
              {maps.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-white/[0.03] px-4 py-3 text-sm">
                  <span className="font-medium">{m.name}</span>
                  <Badge tone={m.pm_available ? "good" : "bad"}>{m.pm_available ? "Pool Premier" : "Hors pool Premier"}</Badge>
                  <span className="text-dim">vérifiée le {formatDateTime(m.pm_checked_at)}{m.note ? ` · ${m.note}` : ""}</span>
                  <span className="ml-auto flex flex-wrap gap-2">
                    <MapImage map={m} />
                    <RpcButton fn="admin_save_map" args={{ p_id: m.id, p_name: null, p_pm_available: !m.pm_available, p_note: null }} className="h-9 px-3"
                      label={m.pm_available ? "Retirer du pool" : "Ajouter au pool"} success="Pool Premier enregistré."
                      confirm={m.pm_available ? `Retirer ${m.name} du pool Premier ? Les vetos qui l'utilisent ne pourront plus s'ouvrir.` : `Ajouter ${m.name} au pool Premier ?`} />
                    <RpcButton fn="admin_delete_map" args={{ p_id: m.id }} label="Supprimer" variant="danger" className="h-9 px-3" success="Carte supprimée."
                      confirm={`Supprimer ${m.name} du catalogue ? Refusé si elle est dans le pool d'une édition.`} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Glass>
      </div>
    </>
  );
}
