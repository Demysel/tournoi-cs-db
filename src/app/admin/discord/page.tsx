import { RpcButton } from "@/components/rpc";
import { Badge, Button, Glass, Notice, PageHeader } from "@/components/ui";
import { getViewer } from "@/lib/data";
import { discord, discordToken, INVITE_PERMISSIONS } from "@/lib/discord";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Discord" };

type Status = { guild: string | null; name: string | null; channels: string[]; sync_at: string | null; sync_error: string | null; welcome_error?: string | null;
  dirty: string | null; linked: number; teams: number;
  log: { channel: string; content: string; at: string; status: number | null; error: string | null }[] };

const CODES: Record<string, [string, "good" | "bad"]> = {
  ok: ["Serveur Discord configuré : rôles, catégories, salons, accueil, règlement et tickets en place. Un message d'essai est parti dans #organisation.", "good"],
  ok_sans_tickets: ["Serveur Discord configuré. Les boutons de ticket ne répondront qu'une fois l'adresse du site en https réglée (Réglages → Site) : relancez « Configurer le serveur » ensuite.", "bad"],
  ok_erreurs: ["Serveur Discord configuré, avec des erreurs (voir « Dernière synchronisation ») : relancez « Synchroniser maintenant ».", "bad"],
  jeton: ["Jeton du robot absent ou refusé par Discord : vérifiez la variable DISCORD_BOT_TOKEN dans Render (étape 2).", "bad"],
  invite: ["Le robot n'est dans aucun serveur : ajoutez-le à votre serveur (étape 4), puis recommencez.", "bad"],
  plusieurs: ["Le robot est dans plusieurs serveurs : retirez-le de ceux qui ne servent pas au tournoi, puis recommencez.", "bad"],
  droits: ["Le robot n'a pas tous les droits nécessaires : ajoutez-le à nouveau avec le lien de l'étape 4 (sans le retirer), puis recommencez.", "bad"],
  superadmin: ["Réservé au superadmin.", "bad"],
  erreur: ["Discord n'a pas répondu comme prévu : réessayez dans quelques minutes.", "bad"],
  sync_ok: ["Synchronisation terminée.", "good"],
  sync_occupe: ["Une synchronisation est déjà en cours : réessayez dans une minute.", "bad"],
  sync_erreur: ["Synchronisation terminée avec des erreurs : voir ci-dessous.", "bad"],
  sync_refuse: ["Synchronisation refusée.", "bad"],
  sync_jeton: ["Jeton du robot absent : variable DISCORD_BOT_TOKEN dans Render.", "bad"],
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
  const secret = !!process.env.DISCORD_CLIENT_SECRET;
  const site = ((await supabase.rpc("admin_site_config")).data as { site_url: string | null } | null)?.site_url ?? null;
  // Lu à chaque affichage (pas le cache) : l'option « Message Content Intent » peut changer dans le portail.
  const app = token ? await discord<{ id: string; flags?: number; interactions_endpoint_url?: string | null }>("/applications/@me").catch(() => null) : null;
  const intent = !!app && !!((app.flags ?? 0) & ((1 << 18) | (1 << 19)));
  const membersIntent = !!app && !!((app.flags ?? 0) & ((1 << 14) | (1 << 15))); // liste des membres : accueil des arrivants
  const invite = app && `https://discord.com/oauth2/authorize?client_id=${app.id}&scope=bot&permissions=${INVITE_PERMISSIONS}`;

  return (
    <>
      <PageHeader eyebrow="Administration" title="Discord">
        Le site construit et tient à jour votre serveur Discord : rôles, salons d&apos;équipe, accueil, communauté, aide et diffusion ;
        il y publie annonces, matchs et résultats confirmés, et les alertes de l&apos;administration dans un salon privé. Jamais de nom réel, de litige ni de résultat non confirmé dans les salons publics.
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
                <dl className="mb-5 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
                  <dt className="text-dim">Joueurs liés</dt><dd>{s.linked}</dd>
                  <dt className="text-dim">Équipes sur Discord</dt><dd>{s.teams}</dd>
                  <dt className="text-dim">Dernière synchronisation</dt>
                  <dd>{s.sync_at ? formatDateTime(s.sync_at) : "jamais"}{s.dirty && <Badge className="ml-2">Changement en attente</Badge>}</dd>
                  {app && <>
                    <dt className="text-dim">Boutons des tickets</dt>
                    <dd>{site && app.interactions_endpoint_url === `${site}/api/discord/interactions` ? <Badge tone="good">Branchés</Badge>
                      : <Badge>Non branchés : relancez « Configurer le serveur » (Mise en place)</Badge>}</dd>
                    <dt className="text-dim">Message Content Intent</dt>
                    <dd>{intent ? <Badge tone="good">Activé</Badge> : <Badge>Non activé : les tickets ne peuvent pas être archivés</Badge>}</dd>
                    <dt className="text-dim">Server Members Intent</dt>
                    <dd>{membersIntent ? <Badge tone="good">Activé</Badge> : <Badge>Non activé : les arrivants ne sont pas accueillis dans #bienvenue</Badge>}</dd>
                  </>}
                </dl>
                {s.sync_error && <div className="mb-5"><Notice tone="bad">Dernière synchronisation : {s.sync_error}</Notice></div>}
                {s.welcome_error && <div className="mb-5"><Notice tone="bad">Accueil des arrivants : {s.welcome_error}</Notice></div>}
                <div className="flex flex-wrap gap-3">
                  <form method="post" action="/api/discord/sync"><Button type="submit" variant="glass">Synchroniser maintenant</Button></form>
                  <RpcButton fn="admin_discord_test" args={{}} label="Envoyer un essai" success="Message d'essai envoyé dans #organisation." />
                  {superadmin && <RpcButton fn="admin_discord_save" args={{ p: null }} label="Délier" variant="danger"
                    confirm="Délier Discord ? Le site ne publiera plus rien. Les salons restent dans votre serveur." success="Discord délié." />}
                </div>
              </>
            ) : <p className="text-sm text-dim">Suivez les étapes ci-dessous : le site construit lui-même le serveur et s&apos;y relie.</p>}
          </Glass>
        )}

        <Glass className="p-6 md:p-8">
          <details>
            <summary className="cursor-pointer text-lg font-semibold">Ce que le robot crée et tient à jour</summary>
            <ul className="mt-4 grid gap-2 text-sm text-dim">
              <li><span className="text-ink">Rôles</span> : Organisation (administrateurs du site), Caster (à donner à la main), Capitaine, Joueur, et un rôle par équipe.</li>
              <li><span className="text-ink">📌 Accueil</span> : #bienvenue (le site, comment lier son compte, les salons ; chaque arrivant y est tagué en tête du message, qui est republié tout en bas) et #règlement (repris du site, refait à chaque nouvelle version).</li>
              <li><span className="text-ink">🏆 Tournoi CS2</span> : #annonces, #matchs, #résultats, en lecture seule, publiés par le site.</li>
              <li><span className="text-ink">💬 Communauté</span> : #général, #recherche-joueurs, #clips-et-highlights, vocaux Salon 1 et Salon 2.</li>
              <li><span className="text-ink">🎙️ Diffusion</span> : #stream (casters) et vocal Plateau cast (casters et organisation).</li>
              <li><span className="text-ink">🛟 Aide</span> : #aide, en lecture seule, avec le bouton « Ouvrir un ticket » : salon privé entre le membre et l&apos;organisation, dans 🎫 Tickets. Fermé par son auteur ou l&apos;organisation, le ticket est recopié en entier dans un fil de #archives-tickets (organisation seulement), puis supprimé.</li>
              <li><span className="text-ink">👥 Équipes</span> : pour chaque équipe active, un salon texte et un vocal privés (l&apos;équipe et l&apos;organisation). Le salon texte reçoit les infos des matchs de l&apos;équipe : date, rappel 30 min avant (rôle de l&apos;équipe mentionné), début, veto et cartes, serveur prêt (commande « connect »), résultat validé, délais ; jamais les litiges ni les résultats à confirmer. Équipe qui ne joue plus : texte archivé dans 🗄️ Archives, vocal et rôle supprimés.</li>
              <li><span className="text-ink">🛡️ Organisation</span> : #organisation (alertes du site) et un vocal, privés.</li>
              <li><span className="text-ink">Joueurs liés</span> : rôles et pseudo « Pseudo [Équipe] » mis à jour seuls après chaque changement sur le site (effectif, inscription, nom d&apos;équipe, rôle). Jamais le nom réel.</li>
              <li>Ce que vous ajoutez à la main (autres salons, rôles, permissions) est gardé. Un salon du robot supprimé est recréé à la synchronisation suivante.</li>
            </ul>
          </details>
        </Glass>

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
                </p>
                <p className="mt-2 text-dim">
                  Toujours dans l&apos;onglet « Bot », section « Privileged Gateway Intents » : activez « Message Content Intent » puis « Save Changes ».
                  Sans lui, le robot ne peut pas relire les tickets pour les archiver (ils ne se ferment pas).{" "}
                  {app && (intent ? <Badge tone="good">Activé</Badge> : <Badge>Non activé</Badge>)}
                </p>
                <p className="mt-2 text-dim">
                  Même section : activez aussi « Server Members Intent » puis « Save Changes ». Le robot voit alors les arrivées et
                  tague chaque nouveau membre dans #bienvenue, au-dessus du message d&apos;accueil.{" "}
                  {app && (membersIntent ? <Badge tone="good">Activé</Badge> : <Badge>Non activé</Badge>)}
                </p>
              </li>
              <li>
                <p className="font-semibold">3. Permettre aux joueurs de lier leur compte {secret ? <Badge tone="good">Secret présent</Badge> : <Badge>Secret absent</Badge>}</p>
                <p className="text-dim">
                  Même application, onglet « OAuth2 » : « Reset Secret », copiez-le dans Render sous <code>DISCORD_CLIENT_SECRET</code>. Dans « Redirects »,
                  ajoutez exactement <code className="select-all text-ink">{site ? `${site}/api/discord/retour` : "(réglez d'abord l'adresse du site : Réglages → Site)"}</code> puis « Save Changes ».
                </p>
              </li>
              <li>
                <p className="font-semibold">4. Ajouter le robot au serveur</p>
                {invite ? (
                  <p><a className="text-charge" href={invite} target="_blank" rel="noreferrer">Ajouter le robot à mon serveur Discord</a>
                    <span className="text-dim"> : choisissez votre serveur et gardez les droits proposés (salons, rôles, pseudos, webhooks, vocal ; pas d&apos;administrateur).
                    Déjà ajouté avec moins de droits : refaites-le simplement.</span></p>
                ) : <p className="text-dim">{token ? "Discord refuse le jeton : vérifiez-le (étape 2)." : "Disponible une fois le jeton enregistré (étape 2)."}</p>}
              </li>
              <li>
                <p className="font-semibold">5. Configurer le serveur</p>
                <p className="mb-3 text-dim">Le robot construit tout le serveur (voir « Ce que le robot crée »). Relançable sans rien dupliquer.</p>
                {superadmin ? (
                  <form method="post" action="/api/discord/configurer"><Button type="submit" disabled={!token}>Configurer le serveur</Button></form>
                ) : <p className="text-dim">Réservé au superadmin.</p>}
              </li>
              <li>
                <p className="font-semibold">6. Dans Discord</p>
                <p className="text-dim">
                  Liez vous-même votre compte (profil du site) : vous recevez le rôle Organisation. Donnez le rôle Caster aux commentateurs.
                  Le propriétaire du serveur garde son pseudo (Discord interdit au robot de le changer).
                </p>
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
