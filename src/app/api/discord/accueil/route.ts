// Accueil des arrivants dans #bienvenue : appelé chaque minute par la tâche planifiée de la base (jeton seulement).
import { discord, discordToken } from "@/lib/discord";
import { welcomeNewcomers, type WelcomeState } from "@/lib/discord-sync";
import { bearer, gameServerDb, noStore } from "@/lib/supabase/server-jeu";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const token = bearer(request);
  if (!token) return Response.json({ error: "Accès refusé" }, { status: 401, headers: noStore });
  if (!discordToken()) return Response.json({ error: "Robot absent" }, { status: 503, headers: noStore });
  const db = gameServerDb();
  const { data, error } = await db.rpc("discord_welcome_state", { p_token: token });
  if (error) return Response.json({ error: "Indisponible" }, { status: 503, headers: noStore });
  if (!data) return Response.json({ error: "Accès refusé" }, { status: 401, headers: noStore });
  if ((data as { busy?: boolean }).busy) return Response.json({ result: "occupe" }, { headers: noStore });
  const r = await welcomeNewcomers(data as WelcomeState, discord);
  await db.rpc("discord_welcome_save", { p_token: token, p_since: r.since, p_msg: r.message?.id ?? null, p_data: r.message?.data ?? null, p_error: r.error ?? null });
  return Response.json({ result: r.error ? "erreur" : r.message ? "accueil" : "ok" }, { headers: noStore });
}
