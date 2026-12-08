// Lancement d'une synchronisation : état voulu lu dans la base (jeton de la tâche planifiée, ou administrateur
// connecté si token = null), appliqué par le robot, résultat enregistré (même en cas d'erreur : rien n'est recréé).
import type { SupabaseClient } from "@supabase/supabase-js";
import { discord } from "@/lib/discord";
import { syncDiscord, type SyncState } from "@/lib/discord-sync";

type Result = { code: "ok" | "refuse" | "occupe" | "erreur"; objects?: SyncState["objects"]; error?: string | null };

export async function runDiscordSync(db: SupabaseClient, token: string | null): Promise<Result> {
  const { data, error } = await db.rpc("discord_sync_state", { p_token: token });
  if (error || !data) return { code: "refuse" };
  const s = data as SyncState & { busy?: boolean; error?: string };
  if (s.busy) return { code: "occupe" };
  if (s.error) return { code: "erreur", error: s.error };
  const r = await syncDiscord(s, discord);
  const saved = await db.rpc("discord_sync_save", { p_token: token, p_objects: r.objects, p_members: r.members, p_dirty: s.dirty, p_error: r.error });
  return { code: r.error || saved.error ? "erreur" : "ok", objects: r.objects, error: r.error ?? saved.error?.message };
}
