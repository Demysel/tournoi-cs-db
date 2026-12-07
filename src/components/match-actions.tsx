"use client";
// Actions des capitaines sur un match : déclaration d'une partie (score et carte jouée) et dépôt de captures.
import { useState } from "react";
import { Minus, Plus, Upload } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import type { MapScore, MatchFormat } from "@/lib/types";
import { Feedback, friendly, useRpc } from "./rpc";
import { Button, Input, Select, Textarea, cx } from "./ui";

const MAPS: Record<MatchFormat, number> = { bo1: 1, bo3: 3, bo5: 5 };

/**
 * Issue calculée comme en base (private.series) : BO1 = une partie, nulle possible (départage) ;
 * BO3/BO5 = cartes gagnées, une carte nulle ne compte pas (elle se rejoue).
 */
export function seriesOutcome(format: MatchFormat, maps: MapScore[]): { error?: string; draw?: boolean; winner?: "a" | "b"; score?: [number, number] } {
  const need = Math.ceil(MAPS[format] / 2);
  let a = 0, b = 0;
  for (const m of maps) { if (m.a > m.b) a++; else if (m.b > m.a) b++; }
  if (maps.some((m) => !m.map)) return { error: "Indiquez la carte jouée." };
  if (format === "bo1" && maps[0].a === maps[0].b) return { draw: true, score: [maps[0].a, maps[0].b] };
  if (a < need && b < need) return { error: `Série incomplète : ${need} carte${need > 1 ? "s" : ""} gagnée${need > 1 ? "s" : ""} nécessaire${need > 1 ? "s" : ""} (une carte nulle se rejoue).` };
  return { winner: a > b ? "a" : "b", score: format === "bo1" ? [maps[0].a, maps[0].b] : [a, b] };
}

export function DeclareResult({ matchId, format, teamA, teamB, previous, admin, pool = [], sides, planned = [] }: {
  matchId: string; format: MatchFormat; teamA: string; teamB: string; previous?: MapScore[];
  admin?: boolean; // décision de l'administration : appliquée directement (admin_set_result), motif obligatoire
  pool?: string[]; // cartes autorisées de la phase (vide = saisie libre)
  sides?: boolean; // saisie du côté de départ obtenu dans CS2 (comparé au veto)
  planned?: string[]; // cartes prévues par le veto, proposées par défaut
}) {
  const need = Math.ceil(MAPS[format] / 2);
  const [maps, setMaps] = useState<{ map: string; a: string; b: string; side: string }[]>(
    previous?.map((m) => ({ map: m.map ?? "", a: String(m.a), b: String(m.b), side: m.side_a ?? "" }))
      ?? Array.from({ length: need }, (_, i) => ({ map: planned[i] ?? "", a: "", b: "", side: "" })),
  );
  const [comment, setComment] = useState("");
  const { run, state, pending } = useRpc();
  const parsed: MapScore[] = maps.map((m) => ({ map: m.map.trim() || null, a: Number(m.a), b: Number(m.b), ...(m.side ? { side_a: m.side as "CT" | "T" } : {}) }));
  const filled = maps.every((m) => m.a !== "" && m.b !== "");
  const outcome = filled ? seriesOutcome(format, parsed) : null;
  const ready = !!(outcome?.winner || outcome?.draw) && (!admin || comment.trim().length >= 3);
  const set = (i: number, k: "map" | "a" | "b" | "side", val: string) => setMaps((ms) => ms.map((m, j) => (j === i ? { ...m, [k]: val } : m)));

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (admin) run("admin_set_result", { p_match: matchId, p_maps: parsed, p_note: comment.trim() }, "Décision enregistrée.");
        else run("declare_result", { p_match: matchId, p_maps: parsed, p_comment: comment.trim() || null }, "Partie déclarée : l'équipe adverse doit la confirmer.");
      }}
    >
      <div className={cx("grid items-end gap-2 text-sm", sides ? "grid-cols-[1fr_4.5rem_5.5rem_5.5rem]" : "grid-cols-[1fr_5.5rem_5.5rem]")}>
        <span className="eyebrow">Carte</span>
        {sides && <span className="eyebrow truncate text-center" title={`Côté de départ de ${teamA}`}>Côté</span>}
        <span className="eyebrow truncate text-center text-charge" title={teamA}>{teamA}</span>
        <span className="eyebrow truncate text-center text-steel" title={teamB}>{teamB}</span>
        {maps.map((m, i) => (
          <div key={i} className="contents">
            {pool.length > 0 ? (
              <Select aria-label={`Carte jouée ${i + 1}`} required value={m.map} onChange={(e) => set(i, "map", e.target.value)}>
                <option value="">Carte jouée…</option>
                {pool.map((x) => <option key={x} value={x}>{x}</option>)}
              </Select>
            ) : (
              <Input aria-label={`Carte jouée ${i + 1}`} placeholder={`Carte ${i + 1}`} required value={m.map} maxLength={30} onChange={(e) => set(i, "map", e.target.value)} />
            )}
            {sides && (
              <Select aria-label={`Côté de départ de ${teamA}, carte ${i + 1}`} value={m.side} onChange={(e) => set(i, "side", e.target.value)} className="px-2">
                <option value="">—</option><option value="CT">CT</option><option value="T">T</option>
              </Select>
            )}
            <Input aria-label={`Manches de ${teamA}, carte ${i + 1}`} type="number" min={0} max={99} required value={m.a} onChange={(e) => set(i, "a", e.target.value)} className="tabular text-center" />
            <Input aria-label={`Manches de ${teamB}, carte ${i + 1}`} type="number" min={0} max={99} required value={m.b} onChange={(e) => set(i, "b", e.target.value)} className="tabular text-center" />
          </div>
        ))}
      </div>
      {sides && <p className="-mt-2 text-xs text-faint">Côté : côté de départ de {teamA} dans la partie (facultatif) ; un écart avec le veto est signalé, jamais corrigé.</p>}
      {MAPS[format] > 1 && (
        <div className="flex gap-2">
          <Button type="button" variant="ghost" disabled={maps.length >= MAPS[format] + 2} onClick={() => setMaps((ms) => [...ms, { map: planned[ms.length] ?? "", a: "", b: "", side: "" }])}><Plus className="size-4" /> Carte</Button>
          <Button type="button" variant="ghost" disabled={maps.length <= need} onClick={() => setMaps((ms) => ms.slice(0, -1))}><Minus className="size-4" /> Carte</Button>
        </div>
      )}
      <p className={cx("rounded-xl px-4 py-3 text-sm ring-1 ring-inset", outcome?.winner ? "bg-good/8 ring-good/30" : outcome?.draw ? "bg-charge/8 ring-charge/30" : "bg-white/5 ring-white/10 text-dim")} aria-live="polite">
        {!outcome ? "Saisissez la carte et les manches." : outcome.error ? outcome.error
          : outcome.draw ? <>Match nul ({outcome.score![0]}–{outcome.score![1]}) : une fois confirmé, une partie de départage sera à jouer. Les scores ne s&apos;additionnent pas.</>
          : <>Vainqueur : <strong>{outcome.winner === "a" ? teamA : teamB}</strong> ({outcome.score![0]}–{outcome.score![1]}{format === "bo1" ? " en manches" : " en cartes"})</>}
      </p>
      <Textarea placeholder={admin ? "Justification de la décision (obligatoire, inscrite au journal)" : "Commentaire (facultatif)"} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} rows={2}
        aria-label={admin ? "Justification de la décision" : "Commentaire"} required={admin} />
      <Feedback state={state} />
      <div><Button type="submit" disabled={pending || !ready}>{admin ? "Enregistrer la décision" : previous ? "Corriger la déclaration" : "Déclarer la partie"}</Button></div>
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
