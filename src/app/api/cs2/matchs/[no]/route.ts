// Configuration du match lue par MatchZy (matchzy_loadmatch_url) : JSON au format « Match Setup ».
import { bearer, gameServerDb, noStore } from "@/lib/supabase/server-jeu";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: RouteContext<"/api/cs2/matchs/[no]">) {
  const no = Number((await ctx.params).no);
  const token = bearer(req);
  if (!Number.isInteger(no) || no <= 0 || !token) return Response.json({ error: "Accès refusé" }, { status: 401, headers: noStore });
  const { data, error } = await gameServerDb().rpc("server_match_config", { p_no: no, p_token: token });
  if (error) return Response.json({ error: "Indisponible" }, { status: 503, headers: noStore });
  if (!data) return Response.json({ error: "Accès refusé" }, { status: 401, headers: noStore });
  return Response.json(data, { headers: noStore });
}
