import { RpcForm, type FieldSpec } from "@/components/rpc";
import { Glass, PageHeader } from "@/components/ui";
import { getBoard, getTeams, getTournament } from "@/lib/data";

export const metadata = { title: "Notifications" };

const message: FieldSpec[] = [
  { name: "p_title", label: "Titre", required: true, wide: true },
  { name: "p_body", label: "Message", type: "textarea" },
  { name: "p_link", label: "Lien interne (facultatif)", placeholder: "/calendrier", hint: "Adresse du site commençant par « / »." , wide: true },
];

export default async function AdminNotificationsPage() {
  const [teams, current] = await Promise.all([getTeams(), getTournament()]);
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
