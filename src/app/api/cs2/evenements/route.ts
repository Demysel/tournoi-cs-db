// Événements envoyés par MatchZy (matchzy_remote_log_url) : début, score de chaque carte, fin de série.
import { bearer, gameServerDb, noStore } from "@/lib/supabase/server-jeu";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const token = bearer(req);
  const event = await req.json().catch(() => null);
  const no = Number(event?.matchid);
  if (!token || !event || typeof event !== "object" || !Number.isInteger(no) || no <= 0) {
    return Response.json({ error: "Accès refusé" }, { status: 401, headers: noStore });
  }
  const { data, error } = await gameServerDb().rpc("server_event", { p_no: no, p_token: token, p_event: event });
  if (error) return Response.json({ error: "Indisponible" }, { status: 503, headers: noStore });
  return Response.json({ ok: data }, { status: data ? 200 : 401, headers: noStore });
}
