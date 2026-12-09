// Affichage de la compétition (composants serveur) : carte de match, classement de poule, arbre des playoffs.
import Link from "next/link";
import { Trophy } from "lucide-react";
import { FORMAT, displayStatus, formatDateTime, statusTone } from "@/lib/format";
import type { Group, Match, Round, Slot, SlotSource, Standing, Team } from "@/lib/types";
import { Badge, TeamMark, cx } from "./ui";

type Teams = Map<string, Team>;
const done = (m: Match) => m.status === "completed" || m.status === "forfeit";

function Side({ m, side, teams, size = 30, empty }: { m: Match; side: "a" | "b"; teams: Teams; size?: number; empty?: string }) {
  const id = side === "a" ? m.team_a_id : m.team_b_id;
  const team = id ? teams.get(id) : null;
  const score = side === "a" ? m.score_a : m.score_b;
  const won = done(m) && m.winner_id === id && !!id;
  const lost = done(m) && !!m.winner_id && m.winner_id !== id;
  return (
    <div className={cx("flex items-center gap-3 px-4 py-2.5", side === "a" ? "side-a" : "side-b", lost && "opacity-55")}>
      <TeamMark name={team?.name ?? (m.is_bye ? "—" : "?")} logo={team?.logo_url} side={side} size={size} />
      <span className="min-w-0 flex-1">
        <span className={cx("block truncate", won ? "font-semibold text-ink" : "text-ink/85", !team && "italic text-faint")}>
          {team?.name ?? (m.is_bye ? "Exemption" : empty ?? "TBD")}
        </span>
        {team?.agency && <span className="block truncate text-xs text-dim">{team.agency}</span>}
      </span>
      {score !== null && (
        <span className={cx("tabular text-lg", won ? (side === "a" ? "text-charge" : "text-steel") : "text-dim")}>{score}</span>
      )}
      {won && <Trophy className={cx("size-4", side === "a" ? "text-charge" : "text-steel")} aria-label="Vainqueur" />}
    </div>
  );
}

export function MatchCard({ m, teams, label, className, empty }: {
  m: Match; teams: Teams; label?: string; className?: string; empty?: [string | undefined, string | undefined];
}) {
  const status = displayStatus(m);
  const body = (
    <>
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
        <span className="eyebrow truncate">{label ?? FORMAT[m.format]}</span>
        <Badge tone={m.is_bye ? "muted" : statusTone(m.status)}>{status}</Badge>
      </div>
      <Side m={m} side="a" teams={teams} empty={empty?.[0]} />
      <Side m={m} side="b" teams={teams} empty={empty?.[1]} />
      <div className="flex items-center justify-between px-4 pb-3 pt-2 text-xs text-dim">
        <span>{m.scheduled_at ? formatDateTime(m.scheduled_at) : done(m) ? "" : "Date à fixer"}</span>
        <span className="tabular">{m.is_forfeit ? "Forfait" : FORMAT[m.format]}</span>
      </div>
    </>
  );
  if (m.is_bye) return <div className={cx("glass overflow-hidden opacity-70", className)}>{body}</div>;
  return (
    <Link href={`/matchs/${m.id}`} className={cx("glass block overflow-hidden transition duration-300 ease-out-soft hover:-translate-y-0.5 hover:border-white/20", className)}>
      {body}
    </Link>
  );
}

export function StandingsTable({ group, rows, teams, qualifiers }: { group: Group; rows: Standing[]; teams: Teams; qualifiers: number }) {
  return (
    <div className="glass sheen overflow-hidden">
      <div className="flex items-baseline justify-between px-5 pb-2 pt-4">
        <h3 className="display text-3xl">{group.name}</h3>
        <span className="eyebrow">{qualifiers} qualifiée{qualifiers > 1 ? "s" : ""}</span>
      </div>
      <table className="w-full text-sm">
        <caption className="sr-only">Classement : {group.name}</caption>
        <thead>
          <tr className="eyebrow border-b border-line text-left [&>th]:px-2 [&>th]:py-2 [&>th]:font-normal">
            <th scope="col" className="!pl-5 w-10">#</th>
            <th scope="col">Équipe</th>
            <th scope="col" className="text-right" title="Matchs joués">J</th>
            <th scope="col" className="text-right" title="Victoires">V</th>
            <th scope="col" className="text-right" title="Défaites">D</th>
            <th scope="col" className="hidden text-right sm:table-cell" title="Manches gagnées – perdues">Manches</th>
            <th scope="col" title="Différence de manches" className="whitespace-nowrap text-right">+/−</th>
            <th scope="col" className="!pr-5 text-right" title="Points">Pts</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const t = teams.get(r.team_id);
            const q = r.played > 0 && r.rank <= qualifiers;
            return (
              <tr key={r.team_id} className="border-b border-line/60 last:border-0 [&>td]:px-2 [&>td]:py-2.5">
                <td className="!pl-5">
                  <span className={cx("tabular inline-grid size-6 place-items-center rounded-md text-xs", q ? "bg-charge/15 text-charge" : "text-dim")}>{r.rank}</span>
                </td>
                <td>
                  <Link href={`/equipes/${r.team_id}`} className="flex min-w-0 items-center gap-2.5 hover:text-charge">
                    <TeamMark name={t?.name} logo={t?.logo_url} size={24} />
                    <span className="truncate">{t?.name ?? "Équipe"}</span>
                  </Link>
                </td>
                <td className="tabular text-right text-dim">{r.played}</td>
                <td className="tabular text-right">{r.wins}</td>
                <td className="tabular text-right text-dim">{r.losses}</td>
                <td className="tabular hidden text-right text-dim sm:table-cell">{r.rounds_for}–{r.rounds_against}</td>
                <td className={cx("tabular text-right", r.round_diff > 0 ? "text-good" : r.round_diff < 0 ? "text-bad" : "text-dim")}>
                  {r.round_diff > 0 ? `+${r.round_diff}` : r.round_diff}
                </td>
                <td className="tabular !pr-5 text-right font-semibold text-ink">{r.points}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Case vide de l'arbre automatique : « 1er Poule A », « 2e Poule B », « Meilleur 3e ». */
function sourceLabel(src: SlotSource | null, groups: Group[]) {
  if (src?.best) return `${src.n && src.n > 1 ? `${src.n}e meilleur` : "Meilleur"} ${src.best}e`;
  if (!src?.group || !src.rank) return undefined;
  return `${src.rank === 1 ? "1er" : `${src.rank}e`} ${groups.find((g) => g.id === src.group)?.name ?? "de poule"}`;
}

/** Arbre : une colonne par tour, les matchs groupés par paires reliées au match suivant. */
export function Bracket({ rounds, slots, matches, teams, groups = [] }: { rounds: Round[]; slots: Slot[]; matches: Match[]; teams: Teams; groups?: Group[] }) {
  const byId = new Map(matches.map((m) => [m.id, m]));
  const cols = rounds
    .filter((r) => r.phase === "playoffs")
    .sort((a, b) => a.number - b.number)
    .map((r) => ({ round: r, slots: slots.filter((s) => s.round_id === r.id && !s.is_third_place).sort((a, b) => a.position - b.position) }))
    .filter((c) => c.slots.length);
  const third = slots.find((s) => s.is_third_place);
  const thirdMatch = third && byId.get(third.match_id);

  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-4 md:mx-0 md:px-0">
      <div className="flex min-w-max gap-8">
        {cols.map((c, ci) => {
          const last = ci === cols.length - 1;
          const pairs = last ? [c.slots] : chunk(c.slots, 2);
          return (
            <section key={c.round.id} className="flex w-64 flex-col" aria-label={c.round.name}>
              <header className="mb-3 flex items-baseline justify-between">
                <h3 className="display text-2xl">{c.round.name}</h3>
                <span className="eyebrow">{FORMAT[c.round.format]}</span>
              </header>
              <div className="flex flex-1 flex-col">
                {pairs.map((pair, pi) => (
                  <div key={pi} className="relative flex flex-1 flex-col">
                    {pair.map((s) => {
                      const m = byId.get(s.match_id);
                      return (
                        <div key={s.id} className={cx("relative flex flex-1 items-center py-2", !last && "after:absolute after:left-full after:top-1/2 after:h-px after:w-4 after:bg-white/15")}>
                          {m && <MatchCard m={m} teams={teams} className="w-full" empty={[sourceLabel(s.src_a, groups), sourceLabel(s.src_b, groups)]} />}
                        </div>
                      );
                    })}
                    {!last && pair.length === 2 && (
                      <>
                        <span aria-hidden className="absolute -right-4 bottom-1/4 top-1/4 w-px bg-white/15" />
                        <span aria-hidden className="absolute -right-8 top-1/2 h-px w-4 bg-white/15" />
                      </>
                    )}
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
      {thirdMatch && (
        // Sous la colonne de la finale (colonnes de 16rem séparées de 2rem)
        <div className="mt-8 w-64" style={{ marginLeft: `${(cols.length - 1) * 18}rem` }}>
          <p className="eyebrow mb-2">Match pour la 3e place</p>
          <MatchCard m={thirdMatch} teams={teams} />
        </div>
      )}
    </div>
  );
}

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
