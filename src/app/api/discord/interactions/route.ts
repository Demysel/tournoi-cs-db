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
  const app = await discordApp();
  if (!verifyInteraction(body, request.headers.get("x-signature-ed25519"), request.headers.get("x-signature-timestamp"), app.verify_key)) {
    return new Response("Signature invalide", { status: 401 });
  }
  const i = JSON.parse(body);
  if (i.type === 1) return Response.json({ type: 1 }); // PING
  // Discord exige une réponse en 3 secondes : « en cours » tout de suite, puis le vrai message à la place une fois le travail fait.
  after(async () => {
    const { data } = await gameServerDb().rpc("discord_ticket_info");
    let r: Awaited<ReturnType<typeof handleInteraction>>;
    try {
      r = await handleInteraction(i, discord, (data ?? {}) as { guild: string | null; tickets: string | null; orga: string | null; archives: string | null });
    } catch (e) {
      console.error("Discord, bouton", i.data?.custom_id, ":", e);
      r = { response: { data: { content: "Discord n'a pas répondu comme prévu : réessayez dans un instant." } } };
    }
    const d = (r.response as { data?: { content?: string; allowed_mentions?: unknown } }).data ?? {};
    await discord(`/webhooks/${app.id}/${i.token}/messages/@original`, { method: "PATCH", body: { content: d.content, allowed_mentions: d.allowed_mentions ?? { parse: [] } } })
      .catch((e) => console.error("Discord, réponse au bouton :", e));
    await r.after?.().catch((e) => console.error("Discord, fermeture du ticket :", e));
  });
  // Fermeture : message visible dans le ticket ; le reste (ouverture, refus) : visible du seul membre.
  return Response.json({ type: 5, data: { flags: i.data?.custom_id === "ticket:fermer" ? 0 : 1 << 6 } });
}
