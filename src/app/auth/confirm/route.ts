// Lien des e-mails (confirmation d'adresse, réinitialisation) : vérifié côté serveur, puis redirection.
import type { EmailOtpType } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

const TYPES: EmailOtpType[] = ["signup", "email", "recovery", "email_change", "invite"];

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const tokenHash = sp.get("token_hash");
  const type = sp.get("type") as EmailOtpType | null;
  const next = sp.get("next") ?? "/espace";
  const safe = next.startsWith("/") && !next.startsWith("//") ? next : "/espace";
  if (tokenHash && type && TYPES.includes(type)) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) redirect(safe);
  }
  redirect("/connexion?erreur=lien");
}
