import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth-forms";
import { AuthShell } from "@/components/auth-shell";
import { Notice } from "@/components/ui";
import { getViewer } from "@/lib/data";

export const metadata: Metadata = { title: "Connexion" };

const ERRORS: Record<string, string> = {
  lien: "Ce lien n'est plus valable (déjà utilisé ou expiré). Connectez-vous, ou demandez un nouveau lien.",
};

export default async function ConnexionPage({ searchParams }: PageProps<"/connexion">) {
  const sp = await searchParams;
  const suite = typeof sp.suite === "string" ? sp.suite : undefined;
  if (await getViewer()) redirect(suite?.startsWith("/") && !suite.startsWith("//") ? suite : "/espace");
  const err = typeof sp.erreur === "string" ? ERRORS[sp.erreur] : undefined;
  return (
    <AuthShell eyebrow="Mon espace" title="Connexion">
      {err && <div className="mb-5"><Notice tone="bad">{err}</Notice></div>}
      {sp.confirme === "1" && <div className="mb-5"><Notice tone="good">Adresse e-mail confirmée : vous pouvez vous connecter.</Notice></div>}
      <LoginForm next={suite} />
    </AuthShell>
  );
}
