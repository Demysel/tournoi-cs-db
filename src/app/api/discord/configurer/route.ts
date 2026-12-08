// Configuration du serveur Discord par le robot du site (superadmin) : catégorie « Tournoi CS2 », salons
// annonces, matchs, résultats (lecture seule pour tous) et organisation (privé), un webhook par salon ;
// les adresses des webhooks sont enregistrées dans la base (jamais renvoyées au navigateur), puis un message d'essai part.
// Un salon qui existe déjà (même nom) est réutilisé tel quel, sans toucher à ses permissions.
import { getViewer } from "@/lib/data";
import { discord, DiscordError, discordToken, MANAGE_WEBHOOKS, SEND, VIEW } from "@/lib/discord";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Channel = { id: string; name: string; type: number; parent_id?: string | null };
type Webhook = { id: string; name: string | null; token?: string };
const back = (code: string) => new Response(null, { status: 303, headers: { Location: `/admin/discord?discord=${code}` } });

const CHANNELS = [
  { key: "annonces", name: "annonces", topic: "Annonces et étapes du tournoi, publiées par le site.", private: false },
  { key: "matchs", name: "matchs", topic: "Dates des matchs et début des rencontres, publiés par le site.", private: false },
  { key: "resultats", name: "résultats", topic: "Résultats confirmés, publiés par le site.", private: false },
  { key: "organisation", name: "organisation", topic: "Alertes de l'administration du site (privé).", private: true },
] as const;

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== request.headers.get("host")) return new Response("Origine refusée", { status: 403 });
  const viewer = await getViewer();
  if (!viewer?.isSuperadmin) return back("superadmin");
  if (!discordToken()) return back("jeton");
  try {
    const me = await discord<{ id: string }>("/users/@me");
    const guilds = await discord<{ id: string; name: string }[]>("/users/@me/guilds");
    if (guilds.length === 0) return back("invite");
    if (guilds.length > 1) return back("plusieurs");
    const guild = guilds[0];
    const existing = await discord<Channel[]>(`/guilds/${guild.id}/channels`);
    const category = existing.find((c) => c.type === 4 && c.name.toLowerCase() === "tournoi cs2")
      ?? await discord<Channel>(`/guilds/${guild.id}/channels`, { method: "POST", body: { name: "Tournoi CS2", type: 4 } });
    const urls: Record<string, string> = {};
    for (const ch of CHANNELS) {
      const channel = existing.find((c) => c.type === 0 && c.name === ch.name)
        ?? await discord<Channel>(`/guilds/${guild.id}/channels`, { method: "POST", body: {
          name: ch.name, type: 0, topic: ch.topic, parent_id: category.id,
          permission_overwrites: [
            { id: guild.id, type: 0, allow: "0", deny: String(ch.private ? VIEW : SEND) }, // @everyone : rôle dont l'id est celui du serveur
            { id: me.id, type: 1, allow: String(VIEW + SEND + MANAGE_WEBHOOKS), deny: "0" }, // le robot garde l'accès
          ],
        } });
      const hooks = await discord<Webhook[]>(`/channels/${channel.id}/webhooks`);
      const hook = hooks.find((h) => h.name === "Tournoi CS2" && h.token)
        ?? await discord<Webhook>(`/channels/${channel.id}/webhooks`, { method: "POST", body: { name: "Tournoi CS2" } });
      urls[ch.key] = `https://discord.com/api/webhooks/${hook.id}/${hook.token}`;
    }
    const supabase = await createClient();
    const saved = await supabase.rpc("admin_discord_save", { p: { guild: guild.id, name: guild.name, ...urls } });
    if (saved.error) return back("erreur");
    await supabase.rpc("admin_discord_test");
    return back("ok");
  } catch (e) {
    if (e instanceof DiscordError) return back(e.status === 401 ? "jeton" : e.status === 403 ? "droits" : "erreur");
    return back("erreur");
  }
}
