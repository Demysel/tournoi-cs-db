import { RpcButton } from "@/components/rpc";
import { Badge, Button, Glass, Notice, PageHeader } from "@/components/ui";
import { getViewer } from "@/lib/data";
import { discord, discordToken, INVITE_PERMISSIONS } from "@/lib/discord";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Discord" };

type Status = { guild: string | null; name: string | null; channels: string[];
  log: { channel: string; content: string; at: string; status: number | null; error: string | null }[] };

const CODES: Record<string, [string, "good" | "bad"]> = {
  ok: ["Serveur Discord configuré : salons créés et reliés au site. Un message d'essai est parti dans #organisation.", "good"],
  jeton: ["Jeton du robot absent ou refusé par Discord : vérifiez la variable DISCORD_BOT_TOKEN dans Render (étape 2).", "bad"],
  invite: ["Le robot n'est dans aucun serveur : ajoutez-le à votre serveur (étape 3), puis recommencez.", "bad"],
  plusieurs: ["Le robot est dans plusieurs serveurs : retirez-le de ceux qui ne servent pas au tournoi, puis recommencez.", "bad"],
  droits: ["Discord refuse : le robot n'a pas les droits demandés. Ajoutez-le à nouveau avec le lien de l'étape 3.", "bad"],
  superadmin: ["Réservé au superadmin.", "bad"],
  erreur: ["Discord n'a pas répondu comme prévu : réessayez dans quelques minutes.", "bad"],
};
const LABEL: Record<string, string> = { annonces: "#annonces", matchs: "#matchs", resultats: "#résultats", organisation: "#organisation (privé)" };

/** Liaison avec un serveur Discord : le site y publie annonces, matchs, résultats confirmés et alertes de l'administration. */
export default async function AdminDiscordPage({ searchParams }: PageProps<"/admin/discord">) {
  const code = CODES[String((await searchParams).discord ?? "")];
  const supabase = await createClient();
  const [{ data, error }, viewer] = await Promise.all([supabase.rpc("admin_discord_status"), getViewer()]);
  const s = data as Status | null;
  const linked = !!s && s.channels.length > 0;
  const superadmin = !!viewer?.isSuperadmin;
  const token = !!discordToken();
  const app = token ? await discord<{ id: string }>("/oauth2/applications/@me").catch(() => null) : null;
  const invite = app && `https://discord.com/oauth2/authorize?client_id=${app.id}&scope=bot&permissions=${INVITE_PERMISSIONS}`;

  return (
    <>
      <PageHeader eyebrow="Administration" title="Discord">
        Le site publie seul dans votre serveur Discord : annonces et étapes du tournoi, date et début des matchs, résultats confirmés.
        Les alertes de l&apos;administration vont dans un salon privé. Jamais de nom réel, de litige ni de résultat non confirmé dans les salons publics.
      </PageHeader>
      <div className="grid gap-6">
        {code && <Notice tone={code[1]}>{code[0]}</Notice>}
        {error || !s ? <Notice tone="bad">État illisible : {error?.message ?? "aucune donnée"}.</Notice> : (
          <Glass className="p-6 md:p-8">
            <h2 className="mb-2 flex flex-wrap items-center gap-3 text-lg font-semibold">
              Liaison {linked ? <Badge tone="good">Reliée{s.name ? ` à « ${s.name} »` : ""}</Badge> : <Badge>Non reliée</Badge>}
            </h2>
            {linked ? (
              <>
                <p className="mb-4 flex flex-wrap gap-2 text-sm">{s.channels.map((c) => <Badge key={c} tone="steel">{LABEL[c] ?? c}</Badge>)}</p>
                <div className="flex flex-wrap gap-3">
                  <RpcButton fn="admin_discord_test" args={{}} label="Envoyer un essai" success="Message d'essai envoyé dans #organisation." />
                  {superadmin && <RpcButton fn="admin_discord_save" args={{ p: null }} label="Délier" variant="danger"
                    confirm="Délier Discord ? Le site ne publiera plus rien. Les salons restent dans votre serveur." success="Discord délié." />}
                </div>
              </>
            ) : <p className="text-sm text-dim">Suivez les étapes ci-dessous : le site crée lui-même les salons et s&apos;y relie.</p>}
          </Glass>
        )}

        <Glass className="p-6 md:p-8">
          <details open={!linked}>
            <summary className="cursor-pointer text-lg font-semibold">Mise en place (une seule fois)</summary>
            <ol className="mt-4 grid gap-5 text-sm">
              <li>
                <p className="font-semibold">1. Créer le serveur Discord</p>
                <p className="text-dim">Dans Discord : bouton « + » à gauche, « Créer le mien », puis donnez-lui un nom.</p>
              </li>
              <li>
                <p className="font-semibold">2. Créer le robot du site {token ? <Badge tone="good">Jeton présent</Badge> : <Badge>Jeton absent</Badge>}</p>
                <p className="text-dim">
                  Sur <a className="text-charge" href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">discord.com/developers/applications</a> :
                  « New Application » (nom : Tournoi CS2), onglet « Bot », « Reset Token », copiez le jeton. Dans Render, service du site,
                  « Environment » : ajoutez la variable <code>DISCORD_BOT_TOKEN</code> avec ce jeton, puis enregistrez (le site redémarre).
                  Ne collez ce jeton nulle part ailleurs.
                </p>
              </li>
              <li>
                <p className="font-semibold">3. Ajouter le robot au serveur</p>
                {invite ? (
                  <p><a className="text-charge" href={invite} target="_blank" rel="noreferrer">Ajouter le robot à mon serveur Discord</a>
                    <span className="text-dim"> : choisissez votre serveur, gardez les droits proposés (gérer les salons, voir, écrire, gérer les webhooks).</span></p>
                ) : <p className="text-dim">{token ? "Discord refuse le jeton : vérifiez-le (étape 2)." : "Disponible une fois le jeton enregistré (étape 2)."}</p>}
              </li>
              <li>
                <p className="font-semibold">4. Configurer le serveur</p>
                <p className="mb-3 text-dim">
                  Crée la catégorie « Tournoi CS2 » et les salons #annonces, #matchs, #résultats (lecture seule pour les membres) et
                  #organisation (invisible des membres : donnez-y accès aux organisateurs dans Discord). Les salons qui existent déjà sont réutilisés.
                </p>
                {superadmin ? (
                  <form method="post" action="/api/discord/configurer"><Button type="submit" disabled={!token}>Configurer le serveur</Button></form>
                ) : <p className="text-dim">Réservé au superadmin.</p>}
              </li>
            </ol>
          </details>
        </Glass>

        {s && s.log.length > 0 && (
          <Glass className="p-6 md:p-8">
            <h2 className="mb-4 text-lg font-semibold">Derniers messages publiés</h2>
            <ul className="grid gap-3 text-sm">
              {s.log.map((l, i) => (
                <li key={i} className="rounded-xl border border-white/10 px-4 py-3">
                  <p className="mb-1 flex flex-wrap items-center gap-2 text-xs text-dim">
                    {LABEL[l.channel] ?? l.channel} · {formatDateTime(l.at)}
                    {l.status === null && !l.error ? <Badge>Envoyé</Badge> : l.status && l.status < 300 ? <Badge tone="good">Publié</Badge>
                      : <Badge tone="bad">Échec{l.status ? ` (${l.status})` : ""}</Badge>}
                  </p>
                  <p className="whitespace-pre-line">{l.content}</p>
                  {l.error && <p className="mt-1 text-xs text-bad">{l.error}</p>}
                </li>
              ))}
            </ul>
          </Glass>
        )}
      </div>
    </>
  );
}
