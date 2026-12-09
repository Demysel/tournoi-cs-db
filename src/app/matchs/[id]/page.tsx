import type { Metadata } from "next";
import { PrintBar } from "@/components/print";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DeclareResult, EvidenceUpload } from "@/components/match-actions";
import { RpcButton, RpcForm } from "@/components/rpc";
import { JoinServer, PlayerStats, type MatchServer } from "@/components/serveur";
import { VetoPanel } from "@/components/veto";
import { Badge, Glass, Notice, TeamMark, cx } from "@/components/ui";
import { getBoard, getTeams, getViewer, matchLabel } from "@/lib/data";
import { FORMAT, displayStatus, formatDateTime, statusTone } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Dispute, Match, MatchMessage, Proposal, Result, Settings, Team } from "@/lib/types";
import { phasePool, plannedMaps, vetoGaps, type Veto, type VetoAction } from "@/lib/veto";

const UUID = /^[0-9a-f-]{36}$/i;

async function getMatch(id: string) {
  if (!UUID.test(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase.rpc("public_matches").eq("id", id).maybeSingle<Match>();
  return data;
}

export async function generateMetadata({ params }: PageProps<"/matchs/[id]">): Promise<Metadata> {
  const m = await getMatch((await params).id);
  if (!m) return { title: "Match" };
  const teams = await getTeams();
  return { title: `${teams.get(m.team_a_id ?? "")?.name ?? "?"} contre ${teams.get(m.team_b_id ?? "")?.name ?? "?"}` };
}

export default async function MatchPage({ params }: PageProps<"/matchs/[id]">) {
  const m = await getMatch((await params).id);
  if (!m) notFound();
  const supabase = await createClient();
  const [teams, board, viewer, { data: tour }] = await Promise.all([getTeams(), getBoard(m.tournament_id), getViewer(),
    supabase.from("tournaments").select("name").eq("id", m.tournament_id).single<{ name: string }>()]);
  const a = m.team_a_id ? teams.get(m.team_a_id) : null;
  const b = m.team_b_id ? teams.get(m.team_b_id) : null;
  const done = m.status === "completed" || m.status === "forfeit";

  return (
    <>
      <PrintBar edition={tour?.name ?? ""} document={`Feuille de match — ${a?.name ?? "?"} contre ${b?.name ?? "?"}`} />
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <p className="eyebrow">{matchLabel(m, board)}</p>
        <Badge tone={statusTone(m.status)}>{displayStatus(m)}</Badge>
        <Badge>{FORMAT[m.format]}</Badge>
        {m.is_forfeit && <Badge tone="bad">Forfait</Badge>}
      </div>

      {/* Tableau de score : équipe A côté ambre, équipe B côté acier */}
      <Glass className="sheen mb-10 grid grid-cols-[1fr_auto_1fr] items-center gap-4 overflow-hidden p-6 md:p-10">
        <TeamSide team={a} side="a" won={done && m.winner_id === a?.id} />
        <div className="text-center">
          {m.score_a !== null && m.score_b !== null ? (
            <p className="display tabular text-6xl md:text-8xl">
              <span className={cx(m.winner_id === a?.id ? "text-charge" : "text-dim")}>{m.score_a}</span>
              <span className="mx-2 text-faint md:mx-4">:</span>
              <span className={cx(m.winner_id === b?.id ? "text-steel" : "text-dim")}>{m.score_b}</span>
            </p>
          ) : (
            <p className="display text-5xl text-faint md:text-7xl">VS</p>
          )}
          <p className="mt-3 text-sm text-dim">{m.scheduled_at ? formatDateTime(m.scheduled_at) : "Date à fixer"}</p>
        </div>
        <TeamSide team={b} side="b" won={done && m.winner_id === b?.id} />
      </Glass>

      {done && m.maps && m.maps.length > 0 && (
        <section className="mb-10">
          <h2 className="display mb-4 text-3xl">Cartes</h2>
          <ol className="grid gap-3 sm:grid-cols-3">
            {m.maps.map((map, i) => (
              <li key={i} className="glass flex items-center justify-between px-5 py-4">
                <span className="text-dim">{map.map || `Carte ${i + 1}`}</span>
                <span className="tabular text-lg">
                  <span className={map.a > map.b ? "text-charge" : "text-dim"}>{map.a}</span>
                  <span className="mx-1.5 text-faint">–</span>
                  <span className={map.b > map.a ? "text-steel" : "text-dim"}>{map.b}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {done && a && b && <PlayerStats matchId={m.id} maps={m.maps ?? []} teams={new Map([[a.id, a.name], [b.id, b.name]])} />}

      {viewer && a && b && (viewer.isAdmin || viewer.teamId === a.id || viewer.teamId === b.id) && (
        <Backstage m={m} a={a} b={b} myTeam={viewer.teamId === a.id || viewer.teamId === b.id ? viewer.teamId : null} captain={viewer.isCaptain} admin={viewer.isAdmin && !(viewer.teamId === a.id || viewer.teamId === b.id)}
          deadline={board.rounds.find((r) => r.id === m.round_id)?.deadline ?? null} />
      )}
    </>
  );
}

const DISPUTE_KIND: Record<Dispute["kind"], string> = {
  result: "Résultat", no_show: "Absence de l'adversaire", forfeit_request: "Demande de forfait", unresponsive: "Équipe qui ne répond pas",
  scheduling: "Planification", behaviour: "Comportement", other: "Autre",
};
const PROPOSAL_STATUS: Record<Proposal["status"], string> = {
  pending: "En attente", accepted: "Acceptée", rejected: "Refusée", withdrawn: "Retirée", superseded: "Caduque",
};

/** Coulisses du match : visibles par les deux équipes et l'administration (RLS), actions réservées aux capitaines. */
async function Backstage({ m, a, b, myTeam, captain, admin, deadline }: {
  m: Match; a: Team; b: Team; myTeam: string | null; captain: boolean; admin: boolean; deadline: string | null;
}) {
  const supabase = await createClient();
  const [{ data: props }, { data: results }, { data: disputes }, { data: evidence }, { data: settings }, { data: msgs }, { data: tour }, { data: vetoRows }] = await Promise.all([
    supabase.from("match_scheduling_proposals").select("*").eq("match_id", m.id).order("created_at", { ascending: false }).limit(30),
    supabase.from("match_results").select("*").eq("match_id", m.id).order("created_at", { ascending: false }),
    supabase.from("match_disputes").select("*").eq("match_id", m.id).order("created_at", { ascending: false }),
    supabase.from("match_evidence").select("*").eq("match_id", m.id).order("created_at"),
    supabase.from("tournament_settings").select("*").eq("tournament_id", m.tournament_id).maybeSingle<Settings>(),
    supabase.from("match_messages").select("*").eq("match_id", m.id).order("created_at").limit(200),
    supabase.from("tournaments").select("status, suspended_phases").eq("id", m.tournament_id).maybeSingle<{ status: string; suspended_phases: string[] }>(),
    supabase.from("vetoes").select("*, veto_actions(*)").eq("match_id", m.id).order("created_at"),
  ]);
  const [{ data: srv }, { data: autoServers }, { data: mapRows }] = await Promise.all([supabase.rpc("match_server", { p_match: m.id }), supabase.rpc("servers_auto"),
    supabase.from("maps").select("name, image_url").not("image_url", "is", null)]);
  const mapImages = Object.fromEntries((mapRows ?? []).map((x) => [x.name.toLowerCase(), x.image_url as string]));
  const server = srv as MatchServer | null;
  // Serveurs pilotés par DatHost : la partie se jouera sur un serveur du site (attribué 15 min avant l'heure).
  const onServer = !!server || autoServers === true;
  const messages = (msgs ?? []) as MatchMessage[];
  const code = [...messages].reverse().find((x) => x.is_code);
  const games = ((results ?? []) as Result[]).filter((r) => r.status !== "superseded").sort((x, y) => x.game_no - y.game_no || x.created_at.localeCompare(y.created_at));
  const launched = tour?.status === "in_progress";
  const proposals = (props ?? []) as Proposal[];
  const pendingResult = ((results ?? []) as Result[]).find((r) => r.status === "pending");
  const paths = (evidence ?? []).map((e) => e.storage_path as string);
  const { data: signed } = paths.length ? await supabase.storage.from("match-evidence").createSignedUrls(paths, 600) : { data: [] };
  const name = (id: string | null) => (id === a.id ? a.name : id === b.id ? b.name : "Organisation");
  const iCaptain = captain && !!myTeam;
  const open = !["completed", "forfeit"].includes(m.status);
  // Veto : partie en cours (après les matchs nuls confirmés), cartes prévues et écarts avec les parties déclarées.
  const vetoes = (vetoRows ?? []) as Veto[];
  const vetoActs = (vetoRows ?? []).flatMap((v) => v.veto_actions as VetoAction[]).sort((x, y) => x.id - y.id);
  const game = ((results ?? []) as Result[]).filter((r) => r.status === "confirmed" && !r.winner_id).length + 1;
  const gameTaken = ((results ?? []) as Result[]).some((r) => r.game_no === game && ["pending", "confirmed"].includes(r.status));
  const vetoOf = (n: number) => vetoes.filter((v) => v.game_no === n && (v.status === "done" || v.status === "validated")).at(-1);
  const planOf = (n: number) => { const v = vetoOf(n); return v ? plannedMaps(vetoActs.filter((x) => x.veto_id === v.id), a.id) : []; };
  const gapsOf = (g: Result) => (vetoOf(g.game_no) ? vetoGaps(planOf(g.game_no), g.maps, a.name) : settings?.veto_enabled ? ["partie déclarée sans veto terminé"] : []);
  const phaseDeadline = m.deadline ?? deadline ?? (m.phase === "groups" ? settings?.group_deadline : settings?.playoff_deadline) ?? null;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {!launched && open && <div className="lg:col-span-2"><Notice tone="accent">La compétition n&apos;est pas encore lancée par l&apos;organisation : planification et résultats ouvriront au lancement.</Notice></div>}
      {open && tour?.suspended_phases.includes(m.phase) && (
        <div className="lg:col-span-2">
          <Notice tone="accent">Phase suspendue par l&apos;organisation : créneaux et résultats sont gelés jusqu&apos;à la reprise. Le salon du match reste ouvert.</Notice>
        </div>
      )}
      {m.status === "replay_needed" && (
        <div className="lg:col-span-2">
          <Notice tone="accent">
            <strong>Match nul — départage nécessaire.</strong> Une nouvelle partie doit être planifiée et jouée jusqu&apos;à un vainqueur.
            Seule la partie décisive compte : les scores ne s&apos;additionnent pas.
          </Notice>
        </div>
      )}

      {server && <JoinServer s={server} admin={admin} />}
      {(settings?.veto_enabled || vetoes.length > 0) && (
        <Glass className="p-6 md:p-8 lg:col-span-2">
          <h2 className="display mb-1 text-3xl">Veto des cartes</h2>
          <p className="mb-5 text-sm text-dim">
            Chaque capitaine bannit ou choisit une carte à son tour ; la dernière carte restante est jouée.{" "}
            {onServer ? "Le serveur de jeu joue ensuite les cartes et les côtés du veto." : "Le site ne configure pas la partie : le capitaine qui crée la partie privée dans CS2 y sélectionne les cartes du veto."}
          </p>
          <VetoPanel matchId={m.id} vetoes={vetoes} actions={vetoActs} teamA={a} teamB={b} myTeam={myTeam} captain={captain} admin={admin} game={game} images={mapImages} onServer={onServer}
            canStart={!!settings?.veto_enabled && launched && open && m.status !== "disputed" && !gameTaken} locked={gameTaken} />
        </Glass>
      )}
      <Glass className="p-6 md:p-8">
        <h2 className="display mb-1 text-3xl">Planification</h2>
        <p className="mb-5 text-sm text-dim">{phaseDeadline ? `À jouer avant le ${formatDateTime(phaseDeadline)} (heure de Paris).` : "Heures de Paris."}</p>
        {m.format !== "bo1" && (
          <div className="mb-5">
            <Notice tone="accent">
              <strong>{m.format.toUpperCase()} : les {m.format === "bo3" ? "3" : "5"} cartes se jouent à la suite</strong>, à partir de l&apos;heure choisie, le même jour.
              Prévoyez le temps de jouer tout le {m.format.toUpperCase()} : jusqu&apos;à {m.format === "bo3" ? "3" : "5"} cartes.
            </Notice>
          </div>
        )}
        {proposals.length === 0 && <p className="mb-5 text-sm text-dim">Aucune proposition pour l&apos;instant.</p>}
        <ul className="mb-6 grid gap-2">
          {proposals.map((p) => {
            const theirs = p.team_id !== myTeam;
            return (
              <li key={p.id} className={cx("rounded-xl px-4 py-3 ring-1 ring-inset", p.status === "pending" ? "bg-charge/8 ring-charge/30" : "bg-white/[0.03] ring-white/5")}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{p.kind === "postpone" ? "Demande de report" : formatDateTime(p.slot_at)}{p.kind === "postpone" && p.slot_at ? ` → ${formatDateTime(p.slot_at)}` : ""}</span>
                  <Badge tone={p.status === "accepted" ? "good" : p.status === "pending" ? "accent" : "muted"}>{PROPOSAL_STATUS[p.status]}</Badge>
                </div>
                <p className="mt-1 text-sm text-dim">par {name(p.team_id)}{p.message ? ` : « ${p.message} »` : ""}{p.response ? ` — réponse : « ${p.response} »` : ""}</p>
                {p.status === "pending" && ((iCaptain && theirs) || admin) && (
                  <div className="mt-3 grid gap-3">
                    <RpcButton fn="respond_proposal" args={{ p_proposal: p.id, p_accept: true }} label="Accepter" variant="primary" success="Créneau confirmé." />
                    <RpcForm fn="respond_proposal" fixed={{ p_proposal: p.id, p_accept: false }} submit="Refuser" className="sm:grid-cols-1"
                      fields={[{ name: "p_comment", label: "Motif du refus (facultatif)", placeholder: "Ex. : indisponibles ce soir-là, proposez jeudi" }]} />
                  </div>
                )}
                {p.status === "pending" && iCaptain && !theirs && (
                  <div className="mt-3"><RpcButton fn="withdraw_proposal" args={{ p_proposal: p.id }} label="Retirer" variant="ghost" className="h-9 px-3" /></div>
                )}
              </li>
            );
          })}
        </ul>
        {open && launched && iCaptain && ["to_schedule", "proposal_pending", "postponed", "replay_needed"].includes(m.status) && (
          <>
            <h3 className="mb-3 font-semibold">{m.status === "replay_needed" ? "Proposer un créneau pour la partie de départage" : "Proposer un créneau"}</h3>
            <RpcForm fn="propose_slot" fixed={{ p_match: m.id }} submit="Proposer" success="Proposition envoyée au capitaine adverse." resetOnSuccess
              fields={[
                { name: "p_slot_local", label: "Date et heure (Paris)", type: "datetime-local", required: true },
                { name: "p_message", label: "Message (facultatif)" },
              ]} />
          </>
        )}
        {open && launched && iCaptain && m.status === "scheduled" && (
          <>
            <h3 className="mb-3 font-semibold">Demander un report</h3>
            <RpcForm fn="request_postponement" fixed={{ p_match: m.id }} submit="Demander le report" resetOnSuccess
              success="Demande envoyée : le capitaine adverse ou l'organisation doit l'accepter."
              fields={[
                { name: "p_slot_local", label: "Nouvelle date (facultatif)", type: "datetime-local" },
                { name: "p_message", label: "Motif", required: true },
              ]} />
          </>
        )}
      </Glass>

      <Glass className="p-6 md:p-8">
        <h2 className="display mb-5 text-3xl">Résultat</h2>
        {games.length > 0 && (
          <ol className="mb-6 grid gap-2" aria-label="Parties jouées">
            {games.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/[0.03] px-4 py-2 text-sm">
                <span>Partie n° {g.game_no} · {g.maps.map((x) => `${x.map ?? "?"} ${x.a}-${x.b}${x.side_a ? ` (${a.name} ${x.side_a})` : ""}`).join(", ")}{g.team_id === null ? (g.declared_by ? " · décision de l'organisation" : " · transmis par le serveur de jeu") : ""}</span>
                <Badge tone={g.status === "confirmed" ? (g.winner_id ? "good" : "accent") : g.status === "contested" ? "bad" : "muted"}>
                  {g.status === "pending" ? "En attente de confirmation" : g.status === "contested" ? "Contestée" : g.winner_id ? `Gagnée par ${name(g.winner_id)}` : "Match nul"}
                </Badge>
                {gapsOf(g).length > 0 && <span className="w-full text-xs text-charge">Écart avec le veto : {gapsOf(g).join(" ; ")}. Signalé à l&apos;organisation, rien n&apos;est modifié.</span>}
              </li>
            ))}
          </ol>
        )}
        {pendingResult && (
          <div className="mb-6 grid gap-3">
            <Notice tone="accent">
              Partie n° {pendingResult.game_no} déclarée par {name(pendingResult.team_id)} : <strong>{a.name} {pendingResult.score_a} – {pendingResult.score_b} {b.name}</strong>
              {!pendingResult.winner_id && " (match nul)"}
              {pendingResult.maps.length > 1 && <> ({pendingResult.maps.map((x) => `${x.a}-${x.b}`).join(", ")})</>}
              {pendingResult.comment && <span className="mt-1 block text-dim">« {pendingResult.comment} »</span>}
            </Notice>
            {iCaptain && pendingResult.team_id !== myTeam && (
              <>
                <RpcButton fn="respond_result" args={{ p_result: pendingResult.id, p_confirm: true }} label="Confirmer cette partie" variant="primary"
                  confirm={pendingResult.winner_id ? "Confirmer ce score ? Le classement sera mis à jour immédiatement." : "Confirmer ce match nul ? Une partie de départage sera à planifier."}
                  success="Partie confirmée." />
                <RpcForm fn="respond_result" fixed={{ p_result: pendingResult.id, p_confirm: false }} submit="Contester" className="sm:grid-cols-1"
                  confirm="Contester ce résultat ? Le match passera en litige et l'organisation tranchera."
                  fields={[{ name: "p_comment", label: "Pourquoi contestez-vous ?", type: "textarea", required: true, hint: "5 caractères au moins. Ajoutez une capture si possible." }]} />
              </>
            )}
            {iCaptain && pendingResult.team_id === myTeam && <p className="text-sm text-dim">En attente de confirmation par {name(pendingResult.team_id === a.id ? b.id : a.id)}. Vous pouvez corriger votre déclaration ci-dessous.</p>}
          </div>
        )}
        {m.status === "disputed" && <div className="mb-6"><Notice tone="bad">Match en litige : l&apos;organisation va trancher.</Notice></div>}
        {open && onServer && !pendingResult && <p className="text-sm text-dim">Le score et les statistiques remontent automatiquement du serveur à la fin de la partie : rien à déclarer.</p>}
        {open && !server && launched && iCaptain && m.status !== "disputed" && (!pendingResult || pendingResult.team_id === myTeam) && (
          // serveurs automatiques : la déclaration à la main n'est qu'un secours (partie jouée en match privé), repliée
          <Fold on={onServer && !pendingResult} summary="Partie jouée hors serveur (secours) : déclarer le score à la main">
          <DeclareResult key={planOf(game).map((p) => p.map).join("|")} matchId={m.id} format={m.format} teamA={a.name} teamB={b.name} previous={pendingResult?.maps} pool={settings ? phasePool(settings, m.phase) : []}
            sides={!!settings?.veto_enabled && settings.veto_side_rule === "choice"} planned={planOf(game).map((p) => p.map)} />
          </Fold>
        )}
        {!open && <p className="text-sm text-dim">Match terminé{m.is_forfeit ? " par forfait" : ""}.</p>}

        <h3 className="mb-3 mt-8 font-semibold">Captures d&apos;écran</h3>
        {(signed ?? []).length > 0 ? (
          <ul className="mb-4 grid grid-cols-3 gap-2">
            {(signed ?? []).map((s, i) => s.signedUrl && (
              <li key={i}>
                <a href={s.signedUrl} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl ring-1 ring-white/10 hover:ring-charge/50">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={s.signedUrl} alt={`Capture ${i + 1}`} className="aspect-video w-full object-cover" />
                </a>
              </li>
            ))}
          </ul>
        ) : <p className="mb-4 text-sm text-dim">Aucune capture.</p>}
        {iCaptain && <EvidenceUpload matchId={m.id} resultId={pendingResult?.id} />}
      </Glass>

      <Glass className="p-6 md:p-8 lg:col-span-2">
        <h2 className="display mb-1 text-3xl">Salon du match</h2>
        <p className="mb-5 text-sm text-dim">
          {server ? "La partie se joue sur le serveur de jeu ci-dessus. "
            : onServer ? "La partie se jouera sur un serveur du site, attribué 15 minutes avant l'heure du match une fois le veto terminé : le bouton pour rejoindre apparaîtra alors ici. "
            : <>Les parties se jouent en <strong>match privé Valve</strong> dans CS2 : un capitaine crée la partie dans le jeu et partage ici son code.
          Le site ne crée ni ne contrôle aucune partie. </>}Visible seulement par les deux équipes et l&apos;organisation.
        </p>
        {code && !server && (
          <div className="mb-5 flex flex-wrap items-center gap-3 rounded-xl bg-charge/8 px-4 py-3 ring-1 ring-inset ring-charge/30">
            <span className="eyebrow text-charge">Code du match privé</span>
            <code className="tabular select-all text-lg">{code.body}</code>
            <span className="text-xs text-dim">partagé par {code.team_id ? name(code.team_id) : "l'organisation"} · {formatDateTime(code.created_at)}</span>
          </div>
        )}
        <ol className="mb-5 grid max-h-96 gap-2 overflow-y-auto" aria-label="Messages">
          {messages.length === 0 && <li className="text-sm text-dim">Aucun message.</li>}
          {messages.map((x) => (
            <li key={x.id} className={cx("rounded-xl px-4 py-2 text-sm", x.team_id === null ? "bg-steel/10" : x.team_id === myTeam ? "bg-charge/8" : "bg-white/[0.03]")}>
              <span className="text-xs text-dim">{x.team_id ? name(x.team_id) : "Organisation"} · {formatDateTime(x.created_at)}{x.is_code ? " · code de partie" : ""}</span>
              <p className="whitespace-pre-line">{x.body}</p>
            </li>
          ))}
        </ol>
        {(myTeam || admin) && (
          <RpcForm fn="post_match_message" fixed={{ p_match: m.id }} submit="Envoyer" success="Message envoyé." resetOnSuccess className="sm:grid-cols-1"
            fields={[
              { name: "p_body", label: "Message", type: "textarea", required: true },
              ...((iCaptain || admin) && !server ? [{ name: "p_is_code", label: "C'est le code du match privé (affiché en évidence, jamais envoyé par e-mail)", type: "checkbox" as const }] : []),
            ]} />
        )}
      </Glass>
      <Glass className="p-6 md:p-8 lg:col-span-2">
        <h2 className="display mb-4 text-3xl">Signalements</h2>
        {(disputes ?? []).length === 0 && <p className="mb-5 text-sm text-dim">Aucun signalement.</p>}
        <ul className="mb-6 grid gap-2">
          {((disputes ?? []) as Dispute[]).map((d) => (
            <li key={d.id} className="rounded-xl bg-white/[0.03] px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{DISPUTE_KIND[d.kind]} · par {name(d.team_id)}</span>
                <Badge tone={d.status === "open" ? "bad" : "muted"}>{d.status === "open" ? "En cours" : d.status === "resolved" ? "Traité" : "Rejeté"}</Badge>
              </div>
              <p className="mt-1 whitespace-pre-line text-sm text-dim">{d.reason}</p>
              {d.resolution && <p className="mt-2 text-sm">Décision : {d.resolution}</p>}
            </li>
          ))}
        </ul>
        {iCaptain && (
          <details className="group">
            <summary className="cursor-pointer text-sm text-charge">Signaler un problème à l&apos;organisation</summary>
            <div className="mt-4">
              <RpcForm fn="open_dispute" fixed={{ p_match: m.id }} submit="Envoyer le signalement" resetOnSuccess
                confirm="Envoyer ce signalement à l'organisation ? Un litige de résultat, une absence ou une demande de forfait bloquent le match jusqu'à sa décision ; aucun forfait n'est automatique."
                success="Signalement envoyé à l'organisation."
                fields={[
                  { name: "p_kind", label: "Type", type: "select", required: true, defaultValue: "other", options: Object.entries(DISPUTE_KIND).map(([value, label]) => ({ value, label })) },
                  { name: "p_reason", label: "Description", type: "textarea", required: true, hint: "5 caractères au moins." },
                ]} />
            </div>
          </details>
        )}
        {admin && <p className="mt-4 text-sm"><Link href={`/admin/matchs?match=${m.id}`} className="text-charge">Gérer ce match dans l&apos;administration →</Link></p>}
      </Glass>
    </div>
  );
}

function TeamSide({ team, side, won }: { team: Team | null | undefined; side: "a" | "b"; won: boolean }) {
  const inner = (
    <>
      <TeamMark name={team?.name ?? "?"} logo={team?.logo_url} side={side} size={72} />
      <span>
        <span className={cx("display block text-2xl md:text-4xl", won ? (side === "a" ? "text-charge" : "text-steel") : "")}>{team?.name ?? "À déterminer"}</span>
        {team?.agency && <span className="eyebrow mt-1 block">{team.agency}</span>}
      </span>
    </>
  );
  const cls = cx("flex flex-col items-center gap-3 text-center", side === "a" ? "md:flex-row md:text-left" : "md:flex-row-reverse md:text-right");
  return team ? <Link href={`/equipes/${team.id}`} className={cls}>{inner}</Link> : <div className={cls}>{inner}</div>;
}

/** Replie son contenu dans un bloc dépliable quand `on`, sinon l'affiche tel quel. */
function Fold({ on, summary, children }: { on: boolean; summary: string; children: React.ReactNode }) {
  return on ? <details className="mt-3"><summary className="cursor-pointer text-sm text-dim">{summary}</summary><div className="mt-3">{children}</div></details> : <>{children}</>;
}
