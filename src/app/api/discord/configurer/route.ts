// Configuration du serveur Discord par le robot du site (superadmin) : vérifie les droits du robot, construit tout
// le serveur (synchronisation : rôles, catégories, salons, messages d'accueil, règlement, bouton des tickets), crée un
// webhook par salon de publication (adresses gardées dans la base, jamais renvoyées au navigateur), envoie un essai
// et règle l'adresse des interactions (boutons) sur le site. Relançable sans rien dupliquer.
import { getViewer } from "@/lib/data";
import { discord, DiscordError, discordToken, INVITE_PERMISSIONS } from "@/lib/discord";
import { runDiscordSync } from "@/lib/discord-run";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Webhook = { id: string; name: string | null; token?: string };
const back = (code: string) => new Response(null, { status: 303, headers: { Location: `/admin/discord?discord=${code}` } });
const HOOKS = { annonces: "ch:annonces", matchs: "ch:matchs", resultats: "ch:resultats", organisation: "ch:organisation" } as const;

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== request.headers.get("host")) return new Response("Origine refusée", { status: 403 });
  const viewer = await getViewer();
  if (!viewer?.isSuperadmin) return back("superadmin");
  if (!discordToken()) return back("jeton");
  const supabase = await createClient();
  try {
    const me = await discord<{ id: string }>("/users/@me");
    const guilds = await discord<{ id: string; name: string }[]>("/users/@me/guilds");
    if (guilds.length === 0) return back("invite");
    if (guilds.length > 1) return back("plusieurs");
    const guild = guilds[0];
    // Droits du robot : ceux demandés à l'invitation (ou administrateur).
    const roles = await discord<{ id: string; permissions: string }[]>(`/guilds/${guild.id}/roles`);
    const member = await discord<{ roles: string[] }>(`/guilds/${guild.id}/members/${me.id}`);
    const perms = roles.filter((r) => r.id === guild.id || member.roles.includes(r.id)).reduce((a, r) => a | BigInt(r.permissions), BigInt(0));
    if (!(perms & BigInt(8)) && (perms & BigInt(INVITE_PERMISSIONS)) !== BigInt(INVITE_PERMISSIONS)) return back("droits");

    const current = (await supabase.rpc("admin_discord_status")).data as { guild: string | null } | null;
    if (current?.guild !== guild.id) {
      const first = await supabase.rpc("admin_discord_save", { p: { guild: guild.id, name: guild.name } });
      if (first.error) return back("erreur");
    }
    const sync = await runDiscordSync(supabase, null);
    if (!sync.objects?.["ch:organisation"]) return back(sync.code === "occupe" ? "sync_occupe" : "erreur");

    const urls: Record<string, string> = {};
    for (const [key, objKey] of Object.entries(HOOKS)) {
      const channel = sync.objects[objKey]?.id;
      if (!channel) continue;
      const hooks = await discord<Webhook[]>(`/channels/${channel}/webhooks`);
      const hook = hooks.find((h) => h.name === "Tournoi CS2" && h.token)
        ?? await discord<Webhook>(`/channels/${channel}/webhooks`, { method: "POST", body: { name: "Tournoi CS2" } });
      urls[key] = `https://discord.com/api/webhooks/${hook.id}/${hook.token}`;
    }
    const saved = await supabase.rpc("admin_discord_save", { p: { guild: guild.id, name: guild.name, ...urls } });
    if (saved.error) return back("erreur");
    await supabase.rpc("admin_discord_test");

    // Boutons (tickets) : Discord appelle le site ; il vérifie l'adresse en l'appelant aussitôt (PING signé).
    const site = ((await supabase.rpc("admin_site_config")).data as { site_url: string | null } | null)?.site_url;
    const tickets = site?.startsWith("https://")
      ? await discord("/applications/@me", { method: "PATCH", body: { interactions_endpoint_url: `${site}/api/discord/interactions` } }).then(() => true, () => false)
      : false;
    return back(sync.code !== "ok" ? "ok_erreurs" : tickets ? "ok" : "ok_sans_tickets");
  } catch (e) {
    if (e instanceof DiscordError) return back(e.status === 401 ? "jeton" : e.status === 403 ? "droits" : "erreur");
    return back("erreur");
  }
}
