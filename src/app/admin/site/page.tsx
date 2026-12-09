import { RpcButton, RpcForm } from "@/components/rpc";
import { Badge, Glass, Notice, PageHeader } from "@/components/ui";
import { getViewer } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Site" };

type Config = { site_url: string | null; mail_from: string | null; mail_from_name: string; keep_awake: boolean; brevo_key: boolean;
  maintenance: boolean; maintenance_message: string | null;
  brevo_template_id: number | null; brevo_template_request: number | null; brevo_template_error: string | null;
  steam_key: boolean; steam_avatars: number; steam_checked_at: string | null; steam_error: string | null };

/** Réglages du site (private.app_config) : adresse publique, expéditeur des e-mails, réveil de 8 h à 22 h, maintenance. */
export default async function AdminSitePage() {
  const supabase = await createClient();
  const [{ data, error }, viewer] = await Promise.all([supabase.rpc("admin_site_config"), getViewer()]);
  const superadmin = !!viewer?.isSuperadmin;
  const c = data as Config | null;
  return (
    <>
      <PageHeader eyebrow="Administration" title="Site">Adresse du site, expéditeur des e-mails, réveil du serveur et mode maintenance. Chaque modification est inscrite au journal.</PageHeader>
      {error || !c ? <Notice tone="bad">Réglages illisibles : {error?.message ?? "aucune donnée"}.</Notice> : (<div className="grid gap-6">
        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 flex items-center gap-3 text-lg font-semibold">Mode maintenance {c.maintenance && <Badge tone="accent">Actif</Badge>}</h2>
          <p className="mb-6 text-sm text-dim">
            Bloque pour tous, administration comprise : inscriptions des équipes, saisie et confirmation des résultats (forfaits compris)
            et création de matchs. Rien n&apos;est supprimé ; le site reste consultable avec un bandeau et les relances automatiques s&apos;arrêtent.
          </p>
          <RpcForm fn="admin_set_maintenance" submit="Appliquer" success="Mode maintenance mis à jour."
            confirm="Appliquer ce réglage ? Il prend effet immédiatement pour tout le monde."
            fields={[
              { name: "p_on", label: "Site en maintenance", type: "checkbox", defaultValue: c.maintenance, wide: true },
              { name: "p_message", label: "Message du bandeau", type: "textarea", defaultValue: c.maintenance_message,
                hint: "Facultatif, 500 caractères au maximum. Exemple : mise à jour du site jusqu'à 14 h." },
            ]} />
        </Glass>
        <Glass className="p-6 md:p-8">
          {!c.brevo_key && <div className="mb-6"><Notice tone="accent">Clé API Brevo absente : aucun e-mail ne part. Saisissez-la dans « E-mails Brevo » ci-dessous.</Notice></div>}
          <RpcForm fn="admin_update_site_config" asJson="p" submit="Enregistrer" success="Réglages enregistrés."
            fields={[
              { name: "site_url", label: "Adresse du site", defaultValue: c.site_url, placeholder: "https://…", hint: "Utilisée dans les liens des e-mails et par le réveil." },
              { name: "mail_from", label: "Adresse d'expédition", type: "email", defaultValue: c.mail_from, hint: "Doit être validée dans Brevo." },
              { name: "mail_from_name", label: "Nom de l'expéditeur", defaultValue: c.mail_from_name },
              { name: "keep_awake", label: "Garder le site éveillé de 8 h à 22 h (heure de Paris)", type: "checkbox", defaultValue: c.keep_awake,
                hint: "Évite l'attente de 30 à 60 s au réveil du serveur gratuit. Consomme des heures gratuites Render." },
            ]} />
        </Glass>
        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 text-lg font-semibold">E-mails Brevo</h2>
          <dl className="mb-6 grid gap-2 text-sm sm:grid-cols-[10rem_1fr]">
            <dt className="text-dim">Clé API</dt>
            <dd>{c.brevo_key ? <Badge tone="good">Enregistrée dans le coffre</Badge> : <Badge tone="bad">Absente</Badge>}</dd>
            <dt className="text-dim">Modèle d&apos;e-mail</dt>
            <dd>
              {c.brevo_template_id ? <>Modèle Brevo n° {c.brevo_template_id} : modifiable dans Brevo (Transactionnel → Modèles).</>
                : c.brevo_template_error ? <span className="text-bad">{c.brevo_template_error}</span>
                : c.brevo_template_request ? "Création en cours : rechargez la page dans quelques secondes."
                : "Aucun : mise en page intégrée au site."}
            </dd>
          </dl>
          {superadmin ? (
            <div className="grid gap-6">
              <RpcForm fn="admin_set_brevo_key" submit={c.brevo_key ? "Remplacer la clé" : "Enregistrer la clé"} success="Clé API enregistrée dans le coffre." resetOnSuccess
                fields={[{ name: "p_key", label: "Clé API Brevo", type: "password", required: true, placeholder: "xkeysib-…", wide: true,
                  hint: "Brevo → Paramètres → SMTP et API → Clés API. Rangée chiffrée dans Supabase, jamais réaffichée." }]} />
              <div className="flex flex-wrap gap-3">
                <RpcButton fn="admin_create_brevo_template" args={{}} label={c.brevo_template_id ? "Recréer le modèle par défaut" : "Créer le modèle dans Brevo"}
                  success="Demande envoyée à Brevo : rechargez la page." variant="ghost"
                  confirm={c.brevo_template_id ? "Créer un nouveau modèle par défaut dans Brevo ? L'actuel reste dans votre compte mais ne sera plus utilisé." : undefined} />
                <RpcButton fn="admin_send_test_email" args={{}} label="M'envoyer un e-mail d'essai" success="E-mail d'essai envoyé à votre adresse." variant="ghost" />
              </div>
              <RpcForm fn="admin_set_brevo_template" submit="Utiliser ce modèle" success="Modèle enregistré."
                fields={[{ name: "p_id", label: "Numéro d'un autre modèle Brevo (vide = mise en page intégrée)", type: "number", min: 1,
                  defaultValue: c.brevo_template_id, hint: "Le modèle reçoit params.title, params.body, params.button, params.link et params.logo." }]} />
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <RpcButton fn="admin_send_test_email" args={{}} label="M'envoyer un e-mail d'essai" success="E-mail d'essai envoyé à votre adresse." variant="ghost" />
              <p className="text-sm text-dim">La clé et le modèle se règlent par le super-administrateur.</p>
            </div>
          )}
        </Glass>
        <Glass className="p-6 md:p-8">
          <h2 className="mb-2 text-lg font-semibold">Avatars Steam</h2>
          <p className="mb-4 text-sm text-dim">Facultatif : avec une clé API Web Steam, l&apos;image de profil Steam des comptes vérifiés remplace leurs initiales (menu, équipes). Relue chaque jour.</p>
          <dl className="mb-6 grid gap-2 text-sm sm:grid-cols-[10rem_1fr]">
            <dt className="text-dim">Clé API</dt>
            <dd>{c.steam_key ? <Badge tone="good">Enregistrée dans le coffre</Badge> : <Badge tone="muted">Absente : initiales affichées</Badge>}</dd>
            <dt className="text-dim">Dernière lecture</dt>
            <dd>{c.steam_error ? <span className="text-bad">{c.steam_error}</span> : <>{formatDateTime(c.steam_checked_at)} · {c.steam_avatars} avatar{c.steam_avatars > 1 ? "s" : ""}</>}</dd>
          </dl>
          {superadmin ? (
            <RpcForm fn="admin_set_steam_key" submit={c.steam_key ? "Remplacer la clé" : "Enregistrer la clé"} success="Clé enregistrée : avatars lus dans les 5 minutes." resetOnSuccess
              fields={[{ name: "p_key", label: "Clé API Web Steam", type: "password", required: true, placeholder: "32 caractères", wide: true,
                hint: "steamcommunity.com/dev/apikey (nom de domaine : celui du site). Rangée chiffrée dans Supabase, jamais réaffichée." }]} />
          ) : (
            <p className="text-sm text-dim">La clé se règle par le super-administrateur.</p>
          )}
        </Glass>
      </div>)}
    </>
  );
}
