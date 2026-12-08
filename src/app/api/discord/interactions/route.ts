// Interactions Discord (boutons des tickets d'aide). Adresse réglée par « Configurer le serveur » ; chaque requête
// est signée par Discord et vérifiée avec la clé publique de l'application (sinon 401, comme l'exige Discord).
import { after } from "next/server";
import { discord, discordApp, discordToken } from "@/lib/discord";
import { handleInteraction, verifyInteraction } from "@/lib/discord-tickets";
import { gameServerDb } from "@/lib/supabase/server-jeu";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await request.text();
  if (!discordToken()) return new Response("Discord non configuré", { status: 503 });
  const { verify_key } = await discordApp();
  if (!verifyInteraction(body, request.headers.get("x-signature-ed25519"), request.headers.get("x-signature-timestamp"), verify_key)) {
    return new Response("Signature invalide", { status: 401 });
  }
  const { data } = await gameServerDb().rpc("discord_ticket_info");
  try {
    const r = await handleInteraction(JSON.parse(body), discord, (data ?? {}) as { guild: string | null; tickets: string | null; orga: string | null; archives: string | null });
    if (r.after) after(r.after);
    return Response.json(r.response);
  } catch {
    return Response.json({ type: 4, data: { content: "Discord n'a pas répondu comme prévu : réessayez dans un instant.", flags: 64 } });
  }
}
