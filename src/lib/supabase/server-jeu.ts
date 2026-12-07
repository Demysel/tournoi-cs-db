// Accès des serveurs de jeu (MatchZy) : clé publique du site, sans session ; le jeton du match est vérifié par la base.
import { createClient } from "@supabase/supabase-js";

export const gameServerDb = () =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

/** Jeton de l'en-tête « Authorization: Bearer … » (null si absent ou mal formé). */
export const bearer = (req: Request) => /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;

export const noStore = { "Cache-Control": "no-store" };
