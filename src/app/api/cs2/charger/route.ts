// Chargement automatique d'un match sur un serveur DatHost (appelé par la tâche planifiée de la base, avec le jeton
// du match) : retrouve le serveur chez DatHost par son adresse, l'allume au besoin, puis envoie la commande
// matchzy_loadmatch_url dans sa console (API DatHost : authentification HTTP Basic, formulaire « line »).
import { bearer, gameServerDb, noStore } from "@/lib/supabase/server-jeu";

export const dynamic = "force-dynamic";

type DatHostServer = { id: string; ip?: string; raw_ip?: string; on?: boolean; booting?: boolean; ports?: { game?: number } };

async function sendToDatHost(host: string, port: number, line: string): Promise<string | null> {
  const email = process.env.DATHOST_EMAIL, password = process.env.DATHOST_PASSWORD;
  if (!email || !password) return "identifiants DatHost absents (variables DATHOST_EMAIL et DATHOST_PASSWORD dans Render).";
  const api = `${process.env.DATHOST_API_URL ?? "https://dathost.com"}/api/0.1/game-servers`;
  const headers = { authorization: `Basic ${Buffer.from(`${email}:${password}`).toString("base64")}` };
  const list = await fetch(api, { headers, cache: "no-store" });
  // fetch retire l'en-tête Authorization s'il suit une redirection vers un autre domaine : le dire, sinon on cherche le mauvais coupable.
  if (!list.ok) return `DatHost refuse l'accès (HTTP ${list.status})${list.redirected ? `, après redirection vers ${new URL(list.url).host}` : ""} : vérifiez l'e-mail et le mot de passe DatHost.`;
  const s = ((await list.json()) as DatHostServer[]).find((x) => (x.ip === host || x.raw_ip === host) && x.ports?.game === port);
  if (!s) return `aucun serveur ${host}:${port} sur le compte DatHost.`;
  if (!s.on) {
    const start = await fetch(`${api}/${s.id}/start`, { method: "POST", headers });
    return start.ok ? "serveur DatHost éteint : démarrage demandé, nouvel essai dans 2 minutes." : `DatHost refuse le démarrage (HTTP ${start.status}).`;
  }
  if (s.booting) return "serveur DatHost en cours de démarrage : nouvel essai dans 2 minutes.";
  const say = (l: string) => {
    const body = new FormData();
    body.append("line", l);
    return fetch(`${api}/${s.id}/console`, { method: "POST", headers, body });
  };
  // MatchZy refuse un chargement tant qu'un autre match est chargé (abandonné, libéré…) : le serveur n'est attribué
  // qu'à ce match, et rien de ce match n'est encore chargé (sinon pas de nouvel essai), donc on termine l'ancien.
  const end = await say("css_endmatch");
  if (!end.ok) return `DatHost refuse la commande (HTTP ${end.status}).`;
  await new Promise((r) => setTimeout(r, 5000)); // le temps que MatchZy se remette à zéro
  const sent = await say(line);
  return sent.ok ? null : `DatHost refuse la commande (HTTP ${sent.status}).`;
}

export async function POST(req: Request) {
  const token = bearer(req);
  const no = Number((await req.json().catch(() => null))?.matchid);
  if (!token || !Number.isInteger(no) || no <= 0) return Response.json({ error: "Accès refusé" }, { status: 401, headers: noStore });
  const db = gameServerDb();
  const { data, error } = await db.rpc("server_load", { p_no: no, p_token: token });
  if (error) return Response.json({ error: "Indisponible" }, { status: 503, headers: noStore });
  if (!data) return Response.json({ error: "Accès refusé" }, { status: 401, headers: noStore });
  const { host, port, line } = data as { host: string; port: number; line: string };
  const problem = await sendToDatHost(host, port, line).catch(() => "DatHost ne répond pas.");
  await db.rpc("server_load_result", { p_no: no, p_token: token, p_error: problem });
  return Response.json({ ok: !problem, error: problem }, { status: problem ? 502 : 200, headers: noStore });
}
