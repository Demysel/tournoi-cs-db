import { RpcForm } from "@/components/rpc";
import { Glass, Notice, PageHeader } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Site" };

type Config = { site_url: string | null; mail_from: string | null; mail_from_name: string; keep_awake: boolean; brevo_key: boolean };

/** Réglages du site (private.app_config) : adresse publique, expéditeur des e-mails, réveil de 8 h à 22 h. */
export default async function AdminSitePage() {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_site_config");
  const c = data as Config | null;
  return (
    <>
      <PageHeader eyebrow="Administration" title="Site">Adresse du site, expéditeur des e-mails et réveil du serveur. Chaque modification est inscrite au journal.</PageHeader>
      {error || !c ? <Notice tone="bad">Réglages illisibles : {error?.message ?? "aucune donnée"}.</Notice> : (
        <Glass className="p-6 md:p-8">
          {!c.brevo_key && <div className="mb-6"><Notice tone="accent">Clé Brevo absente du coffre Supabase : aucun e-mail ne part (voir le README, étape 4).</Notice></div>}
          <RpcForm fn="admin_update_site_config" asJson="p" submit="Enregistrer" success="Réglages enregistrés."
            fields={[
              { name: "site_url", label: "Adresse du site", defaultValue: c.site_url, placeholder: "https://…", hint: "Utilisée dans les liens des e-mails et par le réveil." },
              { name: "mail_from", label: "Adresse d'expédition", type: "email", defaultValue: c.mail_from, hint: "Doit être validée dans Brevo." },
              { name: "mail_from_name", label: "Nom de l'expéditeur", defaultValue: c.mail_from_name },
              { name: "keep_awake", label: "Garder le site éveillé de 8 h à 22 h (heure de Paris)", type: "checkbox", defaultValue: c.keep_awake,
                hint: "Évite l'attente de 30 à 60 s au réveil du serveur gratuit. Consomme des heures gratuites Render." },
            ]} />
        </Glass>
      )}
    </>
  );
}
