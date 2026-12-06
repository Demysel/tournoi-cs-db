import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Glass, TeamMark, cx } from "@/components/ui";
import { getBoard, getTeams, matchLabel } from "@/lib/data";
import { FORMAT, displayStatus, formatDateTime, statusTone } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Match } from "@/lib/types";

const UUID = /^[0-9a-f-]{36}$/i;

async function getMatch(id: string) {
  if (!UUID.test(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("matches").select("*").eq("id", id).maybeSingle<Match>();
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
  const [teams, board] = await Promise.all([getTeams(), getBoard(m.tournament_id)]);
  const a = m.team_a_id ? teams.get(m.team_a_id) : null;
  const b = m.team_b_id ? teams.get(m.team_b_id) : null;
  const done = m.status === "completed" || m.status === "forfeit";

  return (
    <>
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
    </>
  );
}

function TeamSide({ team, side, won }: { team: { id: string; name: string; logo_url: string | null } | null | undefined; side: "a" | "b"; won: boolean }) {
  const inner = (
    <>
      <TeamMark name={team?.name ?? "?"} logo={team?.logo_url} side={side} size={72} />
      <span className={cx("display text-2xl md:text-4xl", won ? (side === "a" ? "text-charge" : "text-steel") : "")}>{team?.name ?? "À déterminer"}</span>
    </>
  );
  const cls = cx("flex flex-col items-center gap-3 text-center", side === "a" ? "md:flex-row md:text-left" : "md:flex-row-reverse md:text-right");
  return team ? <Link href={`/equipes/${team.id}`} className={cls}>{inner}</Link> : <div className={cls}>{inner}</div>;
}
