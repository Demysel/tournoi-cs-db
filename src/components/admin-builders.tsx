"use client";
// Préparation des poules et de l'arbre : propositions calculées dans le navigateur, création validée par la base.
import { useState } from "react";
import { ArrowDown, ArrowUp, Shuffle } from "lucide-react";
import { bracketSize, distributeGroups, seedOrder, suggestGroupCount, type StandingRef, type TeamRef } from "@/lib/engine";
import { Feedback, useRpc } from "./rpc";
import { Button, Input, Select, cx } from "./ui";

type T = TeamRef & { name: string };
const letter = (i: number) => String.fromCharCode(65 + i);

export function GroupBuilder({ tournamentId, teams, target }: { tournamentId: string; teams: T[]; target: number }) {
  const [count, setCount] = useState(() => suggestGroupCount(teams.length, target));
  const [groups, setGroups] = useState(() => distributeGroups(teams, count));
  const { run, state, pending } = useRpc();
  const name = new Map(teams.map((t) => [t.id, t.name]));
  const regroup = (n: number) => { setCount(n); setGroups(distributeGroups(teams, n)); };
  const move = (id: string, to: number) => setGroups((gs) => gs.map((g, i) => (i === to ? [...g.filter((x) => x !== id), id] : g.filter((x) => x !== id))));
  const tooSmall = groups.some((g) => g.length < 2);

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1.5 block text-sm text-dim">Nombre de poules</span>
          <Input type="number" min={1} max={Math.max(1, Math.floor(teams.length / 2))} value={count} onChange={(e) => regroup(Math.max(1, Number(e.target.value) || 1))} className="w-28" />
        </label>
        <Button variant="glass" onClick={() => setGroups(distributeGroups(teams, count))}><Shuffle className="size-4" /> Mélanger</Button>
        <p className="text-sm text-dim">Tailles équilibrées (écart d&apos;une équipe au plus) ; les équipes d&apos;une même agence sont séparées quand c&apos;est possible.</p>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((g, gi) => (
          <div key={gi} className={cx("rounded-2xl bg-white/[0.03] p-4 ring-1", g.length < 2 ? "ring-bad/50" : "ring-white/10")}>
            <p className="display mb-3 text-2xl">Poule {letter(gi)} <span className="text-base text-dim">({g.length})</span></p>
            <ul className="grid gap-1.5">
              {g.map((id) => (
                <li key={id} className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate">{name.get(id)}</span>
                  <Select aria-label={`Déplacer ${name.get(id)}`} value={gi} onChange={(e) => move(id, Number(e.target.value))} className="h-8 w-24 text-xs">
                    {groups.map((_, i) => <option key={i} value={i}>Poule {letter(i)}</option>)}
                  </Select>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <Feedback state={state} />
      <div>
        <Button disabled={pending || tooSmall || teams.length < 2}
          onClick={() => run("admin_create_groups", { p_tournament: tournamentId, p_groups: groups.map((g, i) => ({ name: `Poule ${letter(i)}`, teams: g })) },
            "Poules créées : les matchs sont générés et le tournoi est lancé.")}>
          Lancer la phase de poules
        </Button>
        {tooSmall && <p className="mt-2 text-sm text-bad">Chaque poule doit contenir au moins 2 équipes.</p>}
      </div>
    </div>
  );
}

export function BracketBuilder({ tournamentId, seeds, names, groupNames, incomplete }: {
  tournamentId: string; seeds: StandingRef[]; names: Record<string, string>; groupNames: Record<string, string>; incomplete: boolean;
}) {
  const [order, setOrder] = useState(seeds);
  const [force, setForce] = useState(false);
  const { run, state, pending } = useRpc();
  const size = bracketSize(order.length);
  const pos = seedOrder(size);
  const swap = (i: number, j: number) => setOrder((o) => { const c = [...o]; [c[i], c[j]] = [c[j], c[i]]; return c; });
  const label = (seed: number) => (seed <= order.length ? `${seed}. ${names[order[seed - 1].teamId]}` : "Exemption");

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div>
        <p className="eyebrow mb-3">Têtes de série</p>
        <ol className="grid gap-1.5">
          {order.map((s, i) => (
            <li key={s.teamId} className="flex items-center gap-2 rounded-xl bg-white/[0.03] px-3 py-2 text-sm">
              <span className="tabular w-6 text-charge">{i + 1}</span>
              <span className="flex-1 truncate">{names[s.teamId]} <span className="text-dim">· {s.rank}e {groupNames[s.groupId]} · {s.points} pts</span></span>
              <Button variant="ghost" className="size-8 px-0" aria-label="Monter" disabled={i === 0} onClick={() => swap(i, i - 1)}><ArrowUp className="size-4" /></Button>
              <Button variant="ghost" className="size-8 px-0" aria-label="Descendre" disabled={i === order.length - 1} onClick={() => swap(i, i + 1)}><ArrowDown className="size-4" /></Button>
            </li>
          ))}
        </ol>
      </div>
      <div>
        <p className="eyebrow mb-3">Premier tour ({size} places{size > order.length ? `, ${size - order.length} exemption${size - order.length > 1 ? "s" : ""}` : ""})</p>
        <ul className="grid gap-1.5">
          {Array.from({ length: size / 2 }, (_, i) => (
            <li key={i} className="rounded-xl bg-white/[0.03] px-3 py-2 text-sm">
              <span className="text-charge">{label(pos[2 * i])}</span> <span className="text-faint">contre</span> <span className="text-steel">{label(pos[2 * i + 1])}</span>
            </li>
          ))}
        </ul>
        {incomplete && (
          <label className="mt-4 flex items-start gap-3 text-sm">
            <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} className="mt-0.5 size-5 accent-[var(--color-charge)]" />
            <span>Des matchs de poule ne sont pas terminés : générer l&apos;arbre quand même (classement actuel).</span>
          </label>
        )}
        <div className="mt-5 grid gap-3">
          <Feedback state={state} />
          <div>
            <Button disabled={pending || order.length < 2 || (incomplete && !force)}
              onClick={() => run("admin_create_bracket", { p_tournament: tournamentId, p_seeds: order.map((s) => s.teamId), p_force: force }, "Arbre créé : les playoffs commencent.")}>
              Générer l&apos;arbre
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
