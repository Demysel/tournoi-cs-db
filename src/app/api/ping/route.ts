// Réveil appelé par la tâche pg_cron « tournoi-reveil » (private.keep_awake) : ne lit rien, ne renvoie rien de sensible.
export const dynamic = "force-dynamic";
export function GET() {
  return new Response("ok", { headers: { "Cache-Control": "no-store" } });
}
