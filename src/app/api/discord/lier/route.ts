// Liaison du compte Discord, étape 1 : jeton à usage unique (base), puis autorisation sur discord.com
// (identité et ajout au serveur du tournoi : scopes « identify guilds.join »).
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { discordApp, discordToken } from "@/lib/discord";
import { requireViewer } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET() {
  await requireViewer("/espace/profil");
  if (!discordToken() || !process.env.DISCORD_CLIENT_SECRET) redirect("/espace/profil?discord=indisponible");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("discord_link_begin");
  if (error || !data) redirect("/espace/profil?discord=indisponible");
  const app = await discordApp().catch(() => null);
  if (!app) redirect("/espace/profil?discord=indisponible");
  const { state, redirect_uri } = data as { state: string; redirect_uri: string };
  (await cookies()).set("discord_redirect", redirect_uri, { httpOnly: true, sameSite: "lax", secure: redirect_uri.startsWith("https"), maxAge: 900, path: "/api/discord" });
  redirect(`https://discord.com/oauth2/authorize?${new URLSearchParams({
    response_type: "code", client_id: app.id, scope: "identify guilds.join", state, redirect_uri, prompt: "consent",
  })}`);
}
