// Liaison du compte Discord, étape 2 : code échangé contre un jeton (secret de l'application, Render), la base fait
// confirmer par Discord à qui il appartient, puis le robot ajoute le joueur au serveur avec ses rôles et son pseudo.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { discord, discordApi, discordApp, DiscordError } from "@/lib/discord";
import { requireViewer } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Plan = { guild: string; discord_id: string; nick: string; roles: string[]; managed: string[] };

export async function GET(request: NextRequest) {
  await requireViewer("/espace/profil");
  const sp = request.nextUrl.searchParams;
  const code = sp.get("code"), state = sp.get("state") ?? "";
  const redirectUri = (await cookies()).get("discord_redirect")?.value;
  if (!code || !redirectUri) redirect("/espace/profil?discord=annule");
  const app = await discordApp().catch(() => null);
  const tok = app && await fetch(`${discordApi()}/oauth2/token`, {
    method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${Buffer.from(`${app.id}:${process.env.DISCORD_CLIENT_SECRET}`).toString("base64")}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri }),
  }).then((r) => (r.ok ? r.json() : null), () => null) as { access_token?: string } | null;
  if (!tok?.access_token) redirect("/espace/profil?discord=refuse");

  const supabase = await createClient();
  const { data: problem, error } = await supabase.rpc("discord_link_check", { p_state: state, p_token: tok.access_token });
  if (error) redirect("/espace/profil?discord=expire");
  let result = (problem as string | null) ?? "attente";
  for (let i = 0; result === "attente" && i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const { data } = await supabase.rpc("discord_link_finish", { p_state: state });
    result = (data as string | null) ?? "muet";
  }
  if (result !== "ok") redirect(`/espace/profil?discord=${result === "attente" ? "muet" : result}`);

  // Ajout au serveur (ou mise à jour s'il y est déjà) : rôles du site, pseudo « Pseudo [Équipe] ».
  const { data: plan } = await supabase.rpc("discord_member_plan");
  const p = plan as Plan | null;
  let joined = true;
  if (p?.guild && p.discord_id) {
    try {
      const path = `/guilds/${p.guild}/members/${p.discord_id}`;
      const added = await discord<unknown>(path, { method: "PUT", body: { access_token: tok.access_token, nick: p.nick, roles: p.roles } });
      if (added === undefined) { // déjà membre : ses autres rôles sont gardés
        const m = await discord<{ roles: string[] }>(path);
        const roles = [...new Set([...m.roles.filter((r) => !p.managed.includes(r)), ...p.roles])];
        await discord(path, { method: "PATCH", body: { roles, nick: p.nick } })
          .catch((e) => { if (e instanceof DiscordError && e.status === 403) return discord(path, { method: "PATCH", body: { roles } }); throw e; });
      }
    } catch { joined = false; } // la synchronisation suivante rattrapera les rôles
  }
  redirect(`/espace/profil?discord=${joined ? "ok" : "ok_sans_serveur"}`);
}
