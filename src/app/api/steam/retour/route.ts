// Liaison du compte Steam, étape 2 : la base contrôle la réponse de Steam et en fait vérifier la signature par Steam
// (mode check_authentication) ; on attend sa réponse quelques secondes, puis retour au profil avec le résultat.
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { requireViewer } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  await requireViewer("/espace/profil");
  const sp = request.nextUrl.searchParams;
  const state = sp.get("state") ?? "";
  const openid = Object.fromEntries([...sp].filter(([k]) => k.startsWith("openid.")));
  const supabase = await createClient();
  const { data: problem, error } = await supabase.rpc("steam_link_check", { p_state: state, p: openid });
  if (error) redirect("/espace/profil?steam=expire");
  let result = (problem as string | null) ?? "attente";
  for (let i = 0; result === "attente" && i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const { data } = await supabase.rpc("steam_link_finish", { p_state: state });
    result = (data as string | null) ?? "muet";
  }
  redirect(`/espace/profil?steam=${result === "attente" ? "muet" : result}`);
}
