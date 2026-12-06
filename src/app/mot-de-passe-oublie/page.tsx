import type { Metadata } from "next";
import { ForgotForm } from "@/components/auth-forms";
import { AuthShell } from "@/components/auth-shell";

export const metadata: Metadata = { title: "Mot de passe oublié" };

export default function OubliPage() {
  return (
    <AuthShell eyebrow="Mon espace" title="Mot de passe oublié" intro="Indiquez l'adresse de votre compte : vous recevrez un lien pour choisir un nouveau mot de passe.">
      <ForgotForm />
    </AuthShell>
  );
}
