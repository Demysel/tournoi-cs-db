// Synchronisation du serveur Discord : appelée par la tâche planifiée de la base (jeton) après un changement, ou
// par le bouton « Synchroniser maintenant » de l'administration (session d'un administrateur).
import { discordToken } from "@/lib/discord";
import { runDiscordSync } from "@/lib/discord-run";
import { createClient } from "@/lib/supabase/server";
import { bearer, gameServerDb, noStore } from "@/lib/supabase/server-jeu";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const token = bearer(request);
  if (!token) { // formulaire de l'administration
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host")) return new Response("Origine refusée", { status: 403 });
  }
  const back = (code: string) => token
    ? Response.json({ result: code }, { status: code === "ok" ? 200 : code === "refuse" ? 401 : 503, headers: noStore })
    : new Response(null, { status: 303, headers: { Location: `/admin/discord?discord=sync_${code}` } });
  if (!discordToken()) return back("jeton");
  return back((await runDiscordSync(token ? gameServerDb() : await createClient(), token)).code);
}
