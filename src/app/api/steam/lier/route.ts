// Liaison du compte Steam, étape 1 : jeton à usage unique (base), puis connexion sur steamcommunity.com (OpenID 2.0).
import { redirect } from "next/navigation";
import { requireViewer } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET() {
  await requireViewer("/espace/profil");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("steam_link_begin");
  if (error || !data) redirect("/espace/profil?steam=site");
  const { realm, return_to } = data as { realm: string; return_to: string };
  const id = "http://specs.openid.net/auth/2.0/identifier_select";
  redirect(`https://steamcommunity.com/openid/login?${new URLSearchParams({
    "openid.ns": "http://specs.openid.net/auth/2.0", "openid.mode": "checkid_setup",
    "openid.return_to": return_to, "openid.realm": realm, "openid.identity": id, "openid.claimed_id": id,
  })}`);
}
