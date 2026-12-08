"use client";
// Veto des cartes sur la page du match : tuiles avec l'image de la carte déposée par l'administration (sinon un dégradé),
// tour de jeu, côtés, validation, annulation.
// Les règles (tour, carte disponible, droits) sont vérifiées par la base ; la page se rafraîchit pendant le veto.
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ImageUp, Trash2 } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import { supabaseBrowser } from "@/lib/supabase/client";
import { nextStep, plannedMaps, remainingMaps, type Veto, type VetoAction } from "@/lib/veto";
import { Feedback, RpcButton, RpcForm, friendly, useRpc } from "./rpc";
import { Badge, Button, Notice, Textarea, cx } from "./ui";

type TeamLite = { id: string; name: string };
const STATUS: Record<Veto["status"], string> = { in_progress: "En cours", done: "À valider", validated: "Validé", cancelled: "Annulé" };
const DOING = { ban: "bannir une carte", pick: "choisir une carte", side: "choisir son côté de départ", decider: "" } as const;

export function VetoPanel({ matchId, vetoes, actions, teamA, teamB, myTeam, captain, admin, game, canStart, locked, images, onServer }: {
  matchId: string; vetoes: Veto[]; actions: VetoAction[]; teamA: TeamLite; teamB: TeamLite;
  images: Record<string, string>; // nom de carte en minuscules → image du catalogue
  onServer: boolean; // partie jouée sur un serveur du site (attribué ou attribution automatique)
  myTeam: string | null; captain: boolean; admin: boolean;
  game: number; // partie en cours (après d'éventuels matchs nuls)
  canStart: boolean; // veto activé, compétition lancée, match ouvert, pas de résultat pour cette partie
  locked: boolean; // résultat déjà déclaré pour cette partie : plus d'annulation
}) {
  const router = useRouter();
  const current = vetoes.filter((v) => v.game_no === game && v.status !== "cancelled").at(-1) ?? null;
  const acts = (v: Veto) => actions.filter((a) => a.veto_id === v.id);
  const live = !!current && current.status !== "validated";
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => document.visibilityState === "visible" && router.refresh(), 4000);
    return () => clearInterval(t);
  }, [live, router]);
  const name = (id: string | null) => (id === teamA.id ? teamA.name : id === teamB.id ? teamB.name : "Organisation");
  const iCaptain = captain && !!myTeam;

  return (
    <div className="grid gap-6">
      {current ? (
        <Board veto={current} acts={acts(current)} teamA={teamA} name={name} myTeam={myTeam} iCaptain={iCaptain} admin={admin} locked={locked} images={images} onServer={onServer} />
      ) : canStart && (iCaptain || admin) ? (
        <div className="grid gap-3">
          <p className="text-sm text-dim">
            Le veto de la partie n° {game} n&apos;est pas ouvert. Une fois ouvert, le pool est figé et chaque capitaine joue à son tour.
          </p>
          {admin ? (
            <RpcForm fn="start_veto" fixed={{ p_match: matchId }} submit={`Ouvrir le veto de la partie n° ${game}`} success="Veto ouvert, capitaines prévenus."
              fields={[
                { name: "p_starter", label: "Équipe qui commence (facultatif)", type: "select", options: [teamA, teamB].map((t) => ({ value: t.id, label: t.name })),
                  hint: "Vide = règle de l'édition." },
                { name: "p_note", label: "Justification", hint: "Obligatoire si vous changez l'équipe qui commence." },
              ]} />
          ) : (
            <div><RpcButton fn="start_veto" args={{ p_match: matchId }} label={`Ouvrir le veto de la partie n° ${game}`} variant="primary" success="Veto ouvert, capitaine adverse prévenu."
              confirm="Ouvrir le veto ? Le pool de cartes est figé et l'équipe désignée par le règlement commence." /></div>
          )}
        </div>
      ) : (
        <p className="text-sm text-dim">Aucun veto en cours pour la partie n° {game}.</p>
      )}

      {vetoes.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-charge">Historique du veto ({vetoes.length})</summary>
          <ol className="mt-4 grid gap-4">
            {vetoes.map((v) => (
              <li key={v.id} className="rounded-xl bg-white/[0.03] px-4 py-3 text-sm">
                <p className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="font-medium">Partie n° {v.game_no}</span>
                  <Badge tone={v.status === "validated" ? "good" : v.status === "cancelled" ? "bad" : "accent"}>{STATUS[v.status]}</Badge>
                  <span className="text-dim">ouvert le {formatDateTime(v.created_at)} · {name(v.team_a)} commence · pool : {v.pool.join(", ")}</span>
                </p>
                <ol className="grid gap-1 text-dim">
                  {acts(v).map((a) => (
                    <li key={a.id}>
                      <span className="tabular text-faint">{formatDateTime(a.created_at)}</span> · {line(a, name)}
                      {a.by_admin && <span className="text-charge"> · par l&apos;organisation{a.note ? ` (« ${a.note} »)` : ""}</span>}
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}

function line(a: VetoAction, name: (id: string | null) => string) {
  switch (a.kind) {
    case "ban": return `${name(a.team_id)} bannit ${a.map}`;
    case "pick": return `${name(a.team_id)} choisit ${a.map}`;
    case "decider": return `Carte restante : ${a.map}`;
    case "side": return `${name(a.team_id)} commence ${a.side} sur ${a.map}`;
    case "validate": return `${name(a.team_id)} valide le veto`;
    case "cancel_request": return `${name(a.team_id)} demande l'annulation : « ${a.note} »`;
    case "cancel": return `${a.team_id ? name(a.team_id) : "L'organisation"} annule le veto${a.note && !a.by_admin ? ` : « ${a.note} »` : ""}`;
  }
}

/** Teinte stable par nom de carte : les tuiles se distinguent sans reprendre de visuel du jeu. */
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

function Board({ veto, acts, teamA, name, myTeam, iCaptain, admin, locked, images, onServer }: {
  veto: Veto; acts: VetoAction[]; teamA: TeamLite; name: (id: string | null) => string;
  myTeam: string | null; iCaptain: boolean; admin: boolean; locked: boolean; images: Record<string, string>; onServer: boolean;
}) {
  const { run, pending, state } = useRpc();
  const [sel, setSel] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const next = nextStep(acts);
  const step = veto.status === "in_progress" ? veto.plan[next - 1] : null;
  const turnTeam = step ? (step.team === "A" ? veto.team_a : veto.team_b) : null;
  const myTurn = iCaptain && myTeam === turnTeam;
  const canAct = !!step && (myTurn || admin);
  const asAdmin = canAct && !myTurn;
  const sideMap = step?.action === "side" ? acts.find((a) => a.step === step.of)?.map : null;
  const left = remainingMaps(veto.pool, acts);
  const planned = plannedMaps(acts, teamA.id);
  const tc = (id: string | null) => (id === teamA.id ? "text-charge" : "text-steel"); // équipe A du match en ambre, B en acier
  const validated = acts.filter((a) => a.kind === "validate").map((a) => a.team_id);
  const request = acts.filter((a) => a.kind === "cancel_request").at(-1);
  const total = veto.plan.length;
  const doneSteps = Math.min(next - 1, total);

  const send = async (args: Record<string, unknown>, ok: string) => {
    if (await run("veto_act", { p_veto: veto.id, p_step: next, p_note: asAdmin ? note.trim() : null, ...args }, ok)) { setSel(null); setNote(""); }
  };

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={veto.status === "validated" ? "good" : "accent"}>{STATUS[veto.status]}</Badge>
        <span className="text-sm text-dim">Partie n° {veto.game_no} · {name(veto.team_a)} commence</span>
        <span className="tabular ml-auto text-sm text-dim" aria-label={`Étape ${doneSteps} sur ${total}`}>{doneSteps}/{total}</span>
        <div className="h-1 w-full overflow-hidden rounded-full bg-white/5" aria-hidden>
          <div className="h-full bg-charge transition-[width] duration-500" style={{ width: `${(doneSteps / total) * 100}%` }} />
        </div>
      </div>

      {step && (
        <p className={cx("rounded-xl px-4 py-3 text-sm ring-1 ring-inset", myTurn ? "bg-charge/10 ring-charge/40" : "bg-white/[0.03] ring-white/10")} aria-live="polite">
          {myTurn ? <strong>À vous : </strong> : <>Au tour de <strong className={tc(turnTeam)}>{name(turnTeam)}</strong> : </>}
          {DOING[step.action]}{sideMap ? ` sur ${sideMap}` : ""}.
          {!myTurn && !admin && " La page se met à jour toute seule."}
        </p>
      )}

      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-label="Cartes du pool">
        {veto.pool.map((map) => {
          const a = acts.find((x) => ["ban", "pick", "decider"].includes(x.kind) && x.map === map);
          const side = acts.find((x) => x.kind === "side" && x.map === map);
          const pickable = canAct && (step?.action === "ban" || step?.action === "pick") && left.includes(map);
          const ring = a?.kind === "pick" ? (a.team_id === teamA.id ? "ring-2 ring-charge shadow-[0_0_24px_-6px_var(--color-charge)]" : "ring-2 ring-steel shadow-[0_0_24px_-6px_var(--color-steel)]")
            : a?.kind === "decider" ? "outline-2 outline-dashed -outline-offset-2 outline-ink/60" : sel === map ? "ring-2 ring-ink" : "ring-1 ring-white/10";
          return (
            <li key={map}>
              <button type="button" disabled={!pickable} aria-pressed={sel === map} onClick={() => setSel(map)}
                aria-label={`${map} : ${!a ? (pickable ? "disponible, sélectionner" : "disponible") : a.kind === "ban" ? `bannie par ${name(a.team_id)}` : a.kind === "pick" ? `choisie par ${name(a.team_id)}` : "carte restante"}`}
                className={cx("relative flex aspect-[4/3] w-full flex-col justify-between overflow-hidden rounded-2xl p-3 text-left transition duration-200", ring,
                  a?.kind === "ban" && "opacity-40 grayscale", pickable && "cursor-pointer hover:-translate-y-0.5 hover:ring-white/40")}
                style={images[map.toLowerCase()]
                  // voile sombre en haut et en bas : textes lisibles sur n'importe quelle image
                  ? { background: `linear-gradient(180deg, rgb(13 15 20 / .75), rgb(13 15 20 / .1) 40%, rgb(13 15 20 / .85)), center / cover no-repeat url("${images[map.toLowerCase()]}")` }
                  : { background: `repeating-radial-gradient(circle at 80% 20%, hsl(${hue(map)} 40% 22%) 0 2px, transparent 2px 14px), linear-gradient(150deg, hsl(${hue(map)} 35% 16%), #0d0f14)` }}>
                <span className="flex items-start justify-between gap-2 text-[10px] uppercase tracking-[0.2em]">
                  <span className={a ? (a.kind === "decider" ? "text-ink" : tc(a.team_id)) : "text-dim"}>
                    {!a ? "Disponible" : a.kind === "ban" ? "Bannie" : a.kind === "pick" ? "Choisie" : "Carte restante"}
                  </span>
                  {a && <span className="tabular text-faint">#{a.step}</span>}
                </span>
                <span className={cx("display text-2xl uppercase leading-none break-words", a?.kind === "ban" && "line-through decoration-bad decoration-2")}>{map}</span>
                <span className="min-h-4 text-xs text-dim">
                  {a && a.kind !== "decider" && `par ${name(a.team_id)}`}
                  {side && <>{a?.kind !== "decider" && " · "}<span className="text-charge">{teamA.name}</span> commence {side.team_id === teamA.id ? side.side : side.side === "CT" ? "T" : "CT"}</>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {canAct && (
        <div className="grid gap-3">
          {asAdmin && (
            <Textarea aria-label="Justification de l'intervention" placeholder={`Justification : vous agissez à la place de ${name(turnTeam)} (capitaine absent…), 5 caractères minimum`}
              value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} />
          )}
          {step!.action === "side" ? (
            <div className="flex flex-wrap gap-2">
              {(["CT", "T"] as const).map((s) => (
                <Button key={s} disabled={pending || (asAdmin && note.trim().length < 5)} onClick={() => send({ p_side: s }, `Côté enregistré : ${s}.`)}>
                  Commencer {s} sur {sideMap}
                </Button>
              ))}
            </div>
          ) : (
            <div>
              <Button disabled={pending || !sel || (asAdmin && note.trim().length < 5)} variant={step!.action === "ban" ? "danger" : "primary"}
                onClick={() => send({ p_map: sel }, step!.action === "ban" ? `${sel} bannie.` : `${sel} choisie.`)}>
                {!sel ? "Sélectionnez une carte" : step!.action === "ban" ? `Bannir ${sel}` : `Choisir ${sel}`}
              </Button>
            </div>
          )}
          <Feedback state={state} />
        </div>
      )}

      {veto.status !== "in_progress" && planned.length > 0 && (
        <Notice tone={veto.status === "validated" ? "good" : "accent"}>
          <strong>Cartes à jouer :</strong>{" "}
          {planned.map((p, i) => `${i + 1}. ${p.map}${p.sideA ? ` (${teamA.name} commence ${p.sideA})` : ""}`).join(" · ")}.
          {veto.status === "validated" && onServer ? " Le serveur de jeu chargera ces cartes et ces côtés : rien à configurer."
            : veto.status === "validated"
            ? " Le capitaine qui crée la partie privée dans CS2 y sélectionne ces cartes ; tout écart sera signalé à la déclaration du résultat."
            : ` Chaque capitaine valide le veto${validated.length ? ` (déjà validé par ${validated.map(name).join(", ")})` : ""}.`}
        </Notice>
      )}

      {veto.status === "done" && iCaptain && !validated.includes(myTeam) && (
        <div><RpcButton fn="veto_validate" args={{ p_veto: veto.id }} label="Valider le veto" variant="primary" success="Veto validé pour votre équipe."
          confirm={`Valider ce veto ? Cartes à jouer : ${planned.map((p) => p.map).join(", ")}.`} /></div>
      )}
      {veto.status === "done" && admin && (
        <details>
          <summary className="cursor-pointer text-sm text-charge">Valider à la place d&apos;un capitaine (administration)</summary>
          <div className="mt-3">
            <RpcForm fn="veto_validate" fixed={{ p_veto: veto.id }} submit="Valider le veto" success="Veto validé." className="sm:grid-cols-1"
              fields={[{ name: "p_note", label: "Justification", required: true, hint: "5 caractères minimum, inscrite au journal." }]} />
          </div>
        </details>
      )}

      {!locked && (
        <div className="grid gap-3">
          {request && iCaptain && request.team_id !== myTeam && (
            <>
              <Notice tone="accent">{name(request.team_id)} demande l&apos;annulation du veto : « {request.note} »</Notice>
              <div><RpcButton fn="veto_cancel" args={{ p_veto: veto.id }} label="Accepter l'annulation" variant="danger" success="Veto annulé."
                confirm="Annuler ce veto ? Il reste dans l'historique et un nouveau veto pourra être ouvert." /></div>
            </>
          )}
          {request && iCaptain && request.team_id === myTeam && <p className="text-sm text-dim">Demande d&apos;annulation envoyée : en attente de l&apos;équipe adverse.</p>}
          {!request && iCaptain && (
            <details>
              <summary className="cursor-pointer text-sm text-dim">Demander l&apos;annulation du veto</summary>
              <div className="mt-3">
                <RpcForm fn="veto_cancel" fixed={{ p_veto: veto.id }} submit="Demander l'annulation" success="Demande envoyée au capitaine adverse." className="sm:grid-cols-1"
                  fields={[{ name: "p_reason", label: "Motif", type: "textarea", required: true, hint: "L'annulation exige l'accord du capitaine adverse, ou une décision de l'organisation." }]} />
              </div>
            </details>
          )}
          {admin && (
            <details>
              <summary className="cursor-pointer text-sm text-dim">Annuler ce veto (administration)</summary>
              <div className="mt-3">
                <RpcForm fn="veto_cancel" fixed={{ p_veto: veto.id }} submit="Annuler le veto" success="Veto annulé." className="sm:grid-cols-1"
                  confirm="Annuler ce veto ? Il reste dans l'historique et un nouveau veto pourra être ouvert."
                  fields={[{ name: "p_reason", label: "Justification de l'annulation", type: "textarea", required: true }]} />
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/** Admin → Cartes : image d'une carte (bucket public « map-images »), affichée dans les tuiles du veto. */
export function MapImage({ map }: { map: { id: string; name: string; image_url: string | null } }) {
  const { run, state, setState, pending } = useRpc();
  const [busy, setBusy] = useState(false);
  const save = (url: string | null, msg: string) => run("admin_set_map_image", { p_id: map.id, p_url: url }, msg);
  async function upload(file: File) {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return setState({ error: "Format accepté : PNG, JPEG ou WebP." });
    if (file.size > 1024 * 1024) return setState({ error: "Image trop lourde : 1 Mo au maximum." });
    setBusy(true);
    const db = supabaseBrowser();
    const path = `${map.id}/image-${Date.now()}.${file.type.split("/")[1]}`;
    const { error } = await db.storage.from("map-images").upload(path, file, { contentType: file.type });
    if (error) { setBusy(false); return setState({ error: friendly(error.message) }); }
    await save(db.storage.from("map-images").getPublicUrl(path).data.publicUrl, `Image de ${map.name} enregistrée.`);
    setBusy(false);
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {map.image_url && <img src={map.image_url} alt={`Image de ${map.name}`} className="h-9 w-12 rounded-md object-cover" />}
      <label className={cx("glass inline-flex h-9 cursor-pointer items-center gap-2 !rounded-full px-3 text-sm hover:bg-white/10", (busy || pending) && "pointer-events-none opacity-50")}>
        <ImageUp className="size-4" /> {busy ? "Envoi…" : map.image_url ? "Changer l'image" : "Ajouter une image"}
        <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label={`Image de ${map.name}`}
          onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      </label>
      {map.image_url && <Button variant="ghost" className="h-9 px-3" disabled={pending} onClick={() => save(null, `Image de ${map.name} retirée.`)}><Trash2 className="size-4" /> Retirer l&apos;image</Button>}
      <Feedback state={state} />
    </span>
  );
}
