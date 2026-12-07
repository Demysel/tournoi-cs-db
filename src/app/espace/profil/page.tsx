import type { Metadata } from "next";
import { NewPasswordForm } from "@/components/auth-forms";
import { DeleteAccount, SignOutButtons } from "@/components/espace";
import { RpcForm } from "@/components/rpc";
import { Glass, PageHeader } from "@/components/ui";
import { agencyOptions, getAgencies, requireViewer } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Profil" };

export default async function ProfilPage() {
  const v = await requireViewer("/espace/profil");
  const supabase = await createClient();
  const [agencies, { data: priv }, { data: claims }] = await Promise.all([
    getAgencies(),
    supabase.from("profile_private").select("*").eq("id", v.userId).maybeSingle(),
    supabase.auth.getClaims(),
  ]);
  return (
    <>
      <PageHeader eyebrow="Mon espace" title="Profil">Adresse du compte : <strong className="text-ink">{String(claims?.claims?.email ?? "")}</strong></PageHeader>
      <div className="grid gap-6 lg:grid-cols-2">
        <Glass className="p-6 md:p-8 lg:col-span-2">
          <h2 className="mb-1 text-lg font-semibold">Mes informations</h2>
          <p className="mb-6 text-sm text-dim">Le pseudo Steam et l&apos;agence sont publics ; nom, prénom, SteamID64 et lien Steam ne sont visibles que par vos coéquipiers et l&apos;organisation.</p>
          <RpcForm
            fn="update_my_profile"
            submit="Enregistrer"
            success="Profil mis à jour."
            fields={[
              { name: "p_first_name", label: "Prénom", required: true, defaultValue: priv?.first_name },
              { name: "p_last_name", label: "Nom", required: true, defaultValue: priv?.last_name },
              { name: "p_steam_name", label: "Pseudo Steam", required: true, defaultValue: v.profile.steam_name },
              { name: "p_steam_id64", label: "SteamID64", defaultValue: priv?.steam_id64, placeholder: "7656119…", hint: "17 chiffres. Obligatoire pour inscrire l'équipe." },
              { name: "p_steam_profile_url", label: "Lien du profil Steam", defaultValue: priv?.steam_profile_url, placeholder: "https://steamcommunity.com/profiles/…",
                hint: priv?.steam_verified_at ? "Vérifié par l'organisation. Le modifier annule la vérification." : "Vérifié à la main par l'organisation (pas de connexion Steam). Obligatoire pour inscrire l'équipe." },
              { name: "p_agency_id", label: "Agence", type: "select", required: true, defaultValue: v.profile.agency_id, options: agencyOptions(agencies, v.profile.agency_id) },
            ]}
          />
        </Glass>
        <Glass className="p-6 md:p-8">
          <h2 className="mb-6 text-lg font-semibold">Changer de mot de passe</h2>
          <NewPasswordForm redirectTo="/espace/profil" />
        </Glass>
        <div className="grid gap-6">
          <Glass className="p-6 md:p-8">
            <h2 className="mb-4 text-lg font-semibold">Sessions</h2>
            <SignOutButtons />
          </Glass>
          <Glass className="border-bad/30 p-6 md:p-8">
            <h2 className="mb-3 text-lg font-semibold text-bad">Supprimer mon compte</h2>
            <DeleteAccount />
          </Glass>
        </div>
      </div>
    </>
  );
}
