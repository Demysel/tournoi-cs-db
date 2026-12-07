import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SignupForm } from "@/components/auth-forms";
import { AuthShell } from "@/components/auth-shell";
import { getAgencies, getViewer } from "@/lib/data";

export const metadata: Metadata = { title: "Inscription" };

export default async function InscriptionPage() {
  if (await getViewer()) redirect("/espace");
  const agencies = await getAgencies();
  return (
    <AuthShell eyebrow="Rejoindre le tournoi" title="Créer un compte" wide
      intro="Un compte par salarié. Vous pourrez ensuite créer votre équipe ou en rejoindre une avec son code d'invitation.">
      <SignupForm agencies={agencies.filter((a) => a.is_active)} />
    </AuthShell>
  );
}
