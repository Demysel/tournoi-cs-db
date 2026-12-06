"use client";
// Actions des capitaines sur un match : déclaration du score carte par carte et dépôt de captures.
import { useState } from "react";
import { Minus, Plus, Upload } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import type { MapScore, MatchFormat } from "@/lib/types";
import { Feedback, friendly, useRpc } from "./rpc";
import { Button, Input, Textarea, cx } from "./ui";

const MAPS: Record<MatchFormat, number> = { bo1: 1, bo3: 3, bo5: 5 };

/** Vainqueur calculé comme en base : cartes gagnées (BO3/BO5) ou manches (BO1). */
export function seriesOutcome(format: MatchFormat, maps: MapScore[]) {
  const need = Math.ceil(MAPS[format] / 2);
  let a = 0, b = 0;
  for (const m of maps) { if (m.a > m.b) a++; else if (m.b > m.a) b++; }
  if (maps.some((m) => m.a === m.b)) return { error: "Égalité impossible sur une carte." };
  if (a < need && b < need) return { error: `Série incomplète : ${need} carte${need > 1 ? "s" : ""} gagnée${need > 1 ? "s" : ""} nécessaire${need > 1 ? "s" : ""}.` };
  return { winner: a > b ? ("a" as const) : ("b" as const), score: format === "bo1" ? [maps[0].a, maps[0].b] : [a, b] };
}

export function DeclareResult({ matchId, format, teamA, teamB, previous, admin }: {
  matchId: string; format: MatchFormat; teamA: string; teamB: string; previous?: MapScore[];
  admin?: boolean; // saisie par l'administration : appliquée directement (admin_set_result)
}) {
  const need = Math.ceil(MAPS[format] / 2);
  const [maps, setMaps] = useState<{ map: string; a: string; b: string }[]>(
    previous?.map((m) => ({ map: m.map ?? "", a: String(m.a), b: String(m.b) })) ?? Array.from({ length: need }, () => ({ map: "", a: "", b: "" })),
  );
  const [comment, setComment] = useState("");
  const { run, state, pending } = useRpc();
  const parsed: MapScore[] = maps.map((m) => ({ map: m.map.trim() || null, a: Number(m.a), b: Number(m.b) }));
  const filled = maps.every((m) => m.a !== "" && m.b !== "");
  const outcome = filled ? seriesOutcome(format, parsed) : null;
  const set = (i: number, k: "map" | "a" | "b", val: string) => setMaps((ms) => ms.map((m, j) => (j === i ? { ...m, [k]: val } : m)));

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (admin) run("admin_set_result", { p_match: matchId, p_maps: parsed, p_note: comment.trim() || null }, "Résultat enregistré : classement et arbre mis à jour.");
        else run("declare_result", { p_match: matchId, p_maps: parsed, p_comment: comment.trim() || null }, "Résultat envoyé : l'équipe adverse doit le confirmer.");
      }}
    >
      <div className="grid grid-cols-[1fr_5.5rem_5.5rem] items-end gap-2 text-sm">
        <span className="eyebrow">Carte</span>
        <span className="eyebrow truncate text-center text-charge" title={teamA}>{teamA}</span>
        <span className="eyebrow truncate text-center text-steel" title={teamB}>{teamB}</span>
        {maps.map((m, i) => (
          <div key={i} className="contents">
            <Input aria-label={`Nom de la carte ${i + 1} (facultatif)`} placeholder={`Carte ${i + 1} (facultatif)`} value={m.map} maxLength={40} onChange={(e) => set(i, "map", e.target.value)} />
            <Input aria-label={`Manches de ${teamA}, carte ${i + 1}`} type="number" min={0} max={99} required value={m.a} onChange={(e) => set(i, "a", e.target.value)} className="tabular text-center" />
            <Input aria-label={`Manches de ${teamB}, carte ${i + 1}`} type="number" min={0} max={99} required value={m.b} onChange={(e) => set(i, "b", e.target.value)} className="tabular text-center" />
          </div>
        ))}
      </div>
      {MAPS[format] > 1 && (
        <div className="flex gap-2">
          <Button type="button" variant="ghost" disabled={maps.length >= MAPS[format]} onClick={() => setMaps((ms) => [...ms, { map: "", a: "", b: "" }])}><Plus className="size-4" /> Carte</Button>
          <Button type="button" variant="ghost" disabled={maps.length <= need} onClick={() => setMaps((ms) => ms.slice(0, -1))}><Minus className="size-4" /> Carte</Button>
        </div>
      )}
      <p className={cx("rounded-xl px-4 py-3 text-sm ring-1 ring-inset", outcome?.winner ? "bg-good/8 ring-good/30" : "bg-white/5 ring-white/10 text-dim")} aria-live="polite">
        {!outcome ? "Saisissez les manches de chaque carte." : outcome.error ? outcome.error
          : <>Vainqueur : <strong>{outcome.winner === "a" ? teamA : teamB}</strong> ({outcome.score![0]}–{outcome.score![1]}{format === "bo1" ? " en manches" : " en cartes"})</>}
      </p>
      <Textarea placeholder={admin ? "Motif de la décision (facultatif, inscrit au journal)" : "Commentaire (facultatif)"} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} rows={2} />
      <Feedback state={state} />
      <div><Button type="submit" disabled={pending || !outcome?.winner}>{admin ? "Enregistrer le résultat officiel" : previous ? "Corriger le résultat" : "Déclarer le résultat"}</Button></div>
    </form>
  );
}

/** Capture d'écran : envoi dans le stockage privé du match, puis enregistrement. */
export function EvidenceUpload({ matchId, resultId }: { matchId: string; resultId?: string }) {
  const { run, state, setState, pending } = useRpc();
  const [busy, setBusy] = useState(false);
  async function upload(file: File) {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return setState({ error: "Format accepté : PNG, JPEG ou WebP." });
    if (file.size > 5 * 1024 * 1024) return setState({ error: "Image trop lourde : 5 Mo au maximum." });
    setBusy(true);
    const path = `${matchId}/${crypto.randomUUID()}.${file.type.split("/")[1]}`;
    const { error } = await supabaseBrowser().storage.from("match-evidence").upload(path, file, { contentType: file.type });
    if (error) setState({ error: friendly(error.message) });
    else await run("add_match_evidence", { p_match: matchId, p_path: path, p_result: resultId ?? null }, "Capture ajoutée.");
    setBusy(false);
  }
  return (
    <div className="grid gap-2">
      <label className={cx("glass inline-flex h-11 w-fit cursor-pointer items-center gap-2 !rounded-full px-5 text-sm hover:bg-white/10", (busy || pending) && "pointer-events-none opacity-50")}>
        <Upload className="size-4" /> {busy ? "Envoi…" : "Ajouter une capture d'écran"}
        <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
      </label>
      <p className="text-xs text-faint">Visible seulement par les deux équipes et l&apos;organisation. 5 Mo au maximum.</p>
      <Feedback state={state} />
    </div>
  );
}
