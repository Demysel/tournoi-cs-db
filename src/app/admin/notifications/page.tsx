import { RpcForm, type FieldSpec } from "@/components/rpc";
import { Glass, PageHeader } from "@/components/ui";
import { getBoard, getTeams, getTournament } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import { NOTIF_CATEGORIES } from "@/lib/types";

export const metadata = { title: "Notifications" };

const message: FieldSpec[] = [
  { name: "p_title", label: "Titre", required: true, wide: true },
  { name: "p_body", label: "Message", type: "textarea" },
  { name: "p_link", label: "Lien interne (facultatif)", placeholder: "/calendrier", hint: "Adresse du site commençant par « / »." , wide: true },
];

export default async function AdminNotificationsPage() {
  const supabase = await createClient();
  const [teams, current, { data: cfg }] = await Promise.all([getTeams(), getTournament(), supabase.rpc("admin_site_config")]);
  const off: string[] = cfg?.email_off ?? [];
  const board = current ? await getBoard(current.tournament.id) : null;
  const teamOptions = [...teams.values()].sort((a, b) => a.name.localeCompare(b.name, "fr")).map((t) => ({ value: t.id, label: t.name }));
  const matchOptions = (board?.matches ?? []).filter((m) => !m.is_bye && m.team_a_id && m.team_b_id && !["completed", "forfeit"].includes(m.status))
    .map((m) => ({ value: m.id, label: `${teams.get(m.team_a_id!)?.name} – ${teams.get(m.team_b_id!)?.name}` }));
  const forms: { title: string; audience: string; target?: FieldSpec }[] = [
    { title: "Tous les joueurs", audience: "all" },
    { title: "Une équipe (tous ses membres)", audience: "team", target: { name: "p_target", label: "Équipe", type: "select", required: true, options: teamOptions, wide: true } },
    { title: "Le capitaine d'une équipe", audience: "captain", target: { name: "p_target", label: "Équipe", type: "select", required: true, options: teamOptions, wide: true } },
    { title: "Les joueurs d'un match", audience: "match", target: { name: "p_target", label: "Match", type: "select", required: true, options: matchOptions, wide: true } },
  ];
  return (
    <>
      <PageHeader eyebrow="Administration" title="Notifications">Messages affichés dans le site (cloche et « Mon espace »). Les changements de règlement et de match sont notifiés automatiquement.</PageHeader>
      <div className="grid gap-6 lg:grid-cols-2">
        <Glass className="p-6 md:p-8 lg:col-span-2">
          <h2 className="mb-2 text-lg font-semibold">Réglages des notifications</h2>
          <p className="mb-5 text-sm text-dim">
            Une catégorie décochée n&apos;est plus envoyée par e-mail à personne, quel que soit le choix des joueurs ; elle reste affichée
            dans le site. Les décisions disciplinaires partent toujours par e-mail. Chaque modification est inscrite au journal.
          </p>
          <RpcForm fn="admin_set_notification_settings" submit="Enregistrer les réglages" success="Réglages des notifications enregistrés."
            fields={[
              { name: "p_email_on", label: "E-mails envoyés", type: "multi", options: NOTIF_CATEGORIES,
                defaultValue: NOTIF_CATEGORIES.map((c) => c.value).filter((c) => !off.includes(c)), wide: true },
              { name: "p_reminder_hours", label: "Rappel avant une rencontre (heures)", type: "number", required: true, min: 0, max: 168,
                defaultValue: cfg?.match_reminder_hours ?? 24, hint: "Tous les joueurs des deux équipes, une fois par horaire. 0 = aucun rappel ; 168 au plus." },
            ]} />
        </Glass>
        {forms.map((f) => (
          <Glass key={f.audience} className="p-6 md:p-8">
            <h2 className="mb-5 text-lg font-semibold">{f.title}</h2>
            <RpcForm fn="admin_send_notification" fixed={{ p_audience: f.audience, ...(f.target ? {} : { p_target: null }) }} submit="Envoyer" resetOnSuccess
              confirm={f.audience === "all" ? "Envoyer ce message à tous les joueurs ?" : undefined} success="Notification envoyée."
              fields={[...(f.target ? [f.target] : []), ...message]} />
          </Glass>
        ))}
      </div>
    </>
  );
}
