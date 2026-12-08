import type { Metadata } from "next";
import { NewPasswordForm } from "@/components/auth-forms";
import { DeleteAccount, SignOutButtons } from "@/components/espace";
import { RpcButton, RpcForm } from "@/components/rpc";
import { Glass, Notice, PageHeader, buttonClass } from "@/components/ui";
import { agencyOptions, getAgencies, requireViewer } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Profil" };

// Résultat de la connexion Steam (codes renvoyés par /api/steam/retour ; jamais de texte libre dans l'adresse).
const STEAM: Record<string, [string, "good" | "bad"]> = {
  ok: ["Compte Steam lié : SteamID64 et lien de profil enregistrés et vérifiés.", "good"],
  expire: ["Lien expiré ou déjà utilisé : recommencez.", "bad"],
  invalide: ["Réponse de Steam incorrecte : recommencez.", "bad"],
  refuse: ["Steam n'a pas confirmé la connexion : recommencez.", "bad"],
  muet: ["Steam ne répond pas pour l'instant : réessayez dans quelques minutes.", "bad"],
  pris: ["Ce compte Steam est déjà lié à un autre joueur : contactez l'organisation.", "bad"],
  site: ["Liaison Steam indisponible pour l'instant : l'organisation doit régler l'adresse du site.", "bad"],
};

// Résultat de la liaison Discord (codes renvoyés par /api/discord/retour).
const DISCORD: Record<string, [string, "good" | "bad"]> = {
  ok: ["Compte Discord lié : vous avez rejoint le serveur du tournoi avec le rôle de votre équipe et votre pseudo du site.", "good"],
  ok_sans_serveur: ["Compte Discord lié. L'ajout au serveur n'a pas abouti : réessayez « Lier mon compte Discord » dans quelques minutes.", "good"],
  annule: ["Liaison Discord annulée.", "bad"],
  refuse: ["Discord n'a pas confirmé la connexion : recommencez.", "bad"],
  expire: ["Lien expiré ou déjà utilisé : recommencez.", "bad"],
  muet: ["Discord ne répond pas pour l'instant : réessayez dans quelques minutes.", "bad"],
  pris: ["Ce compte Discord est déjà lié à un autre joueur : contactez l'organisation.", "bad"],
  invalide: ["Réponse de Discord incorrecte : recommencez.", "bad"],
  indisponible: ["Liaison Discord indisponible pour l'instant : l'organisation n'a pas encore relié le serveur Discord.", "bad"],
};

export default async function ProfilPage({ searchParams }: PageProps<"/espace/profil">) {
  const sp = await searchParams;
  const steam = STEAM[String(sp.steam ?? "")];
  const discordMsg = DISCORD[String(sp.discord ?? "")];
  const discordOn = !!process.env.DISCORD_BOT_TOKEN && !!process.env.DISCORD_CLIENT_SECRET;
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
          <h2 className="mb-1 text-lg font-semibold">Compte Steam</h2>
          <p className="mb-5 text-sm text-dim">
            {priv?.steam_verified_at
              ? <>Steam vérifié : SteamID64 <code className="select-all text-ink">{priv.steam_id64}</code>.</>
              : "Connectez-vous sur Steam : le site récupère votre SteamID64 (rien d'autre) et le marque vérifié. Le mot de passe Steam n'est jamais transmis au site."}
          </p>
          {steam && <div className="mb-5"><Notice tone={steam[1]}>{steam[0]}</Notice></div>}
          {/* Lien simple (pas de préchargement) : la route redirige vers steamcommunity.com. */}
          <a href="/api/steam/lier" className={buttonClass(priv?.steam_verified_at ? "glass" : "primary")}>
            {priv?.steam_verified_at ? "Lier un autre compte Steam" : "Lier mon compte Steam"}
          </a>
        </Glass>
        {(discordOn || priv?.discord_id || discordMsg) && (
          <Glass className="p-6 md:p-8 lg:col-span-2">
            <h2 className="mb-1 text-lg font-semibold">Compte Discord</h2>
            <p className="mb-5 text-sm text-dim">
              {priv?.discord_id
                ? <>Lié au compte Discord <span className="text-ink">{priv.discord_name}</span> : rôle de votre équipe, accès à ses salons privés et pseudo du site sur le serveur du tournoi.</>
                : "Connectez-vous à Discord : vous rejoignez le serveur du tournoi avec le rôle de votre équipe, l'accès à ses salons privés (texte et vocal) et votre pseudo du site. Le site ne lit que votre identifiant Discord."}
            </p>
            {discordMsg && <div className="mb-5"><Notice tone={discordMsg[1]}>{discordMsg[0]}</Notice></div>}
            <div className="flex flex-wrap gap-3">
              {discordOn && <a href="/api/discord/lier" className={buttonClass(priv?.discord_id ? "glass" : "primary")}>
                {priv?.discord_id ? "Lier un autre compte Discord" : "Lier mon compte Discord"}
              </a>}
              {priv?.discord_id && <RpcButton fn="discord_unlink" args={{}} label="Délier" variant="ghost"
                confirm="Délier votre compte Discord ? Vous gardez votre place sur le serveur, mais perdez les rôles et salons de votre équipe."
                success="Compte Discord délié : vos rôles seront retirés dans quelques minutes." />}
            </div>
          </Glass>
        )}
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
                hint: priv?.steam_verified_at ? "Vérifié. Le modifier à la main annule la vérification." : "Plus simple : « Lier mon compte Steam » ci-dessus. Saisi à la main, il est vérifié par l'organisation. Obligatoire pour inscrire l'équipe." },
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
