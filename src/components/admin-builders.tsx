"use client";
// Préparation des poules et de l'arbre : propositions calculées dans le navigateur, création validée par la base.
import { useState } from "react";
import { ArrowDown, ArrowUp, Shuffle } from "lucide-react";
import { bracketSize, seedOrder, type StandingRef, type TeamRef } from "@/lib/engine";
import { Confirm, Feedback, useRpc } from "./rpc";
import { Button, Select, cx } from "./ui";

type T = TeamRef & { name: string };
const letter = (i: number) => String.fromCharCode(65 + i);

/**
 * Brouillon du tirage au sort (fait par la base, journalisé) : l'administration peut déplacer des équipes,
 * enregistrer, relancer le tirage, puis valider ; la validation crée les poules et les matchs.
 */
export function DrawEditor({ tournamentId, teams, initial }: { tournamentId: string; teams: T[]; initial: { name: string; teams: string[] }[] }) {
  const [groups, setGroups] = useState(() => initial.map((g) => g.teams));
  const [dirty, setDirty] = useState(false);
  const { run, state, pending } = useRpc();
  const name = new Map(teams.map((t) => [t.id, t.name]));
  const agency = new Map(teams.map((t) => [t.id, t.agencyId]));
  const move = (id: string, to: number) => {
    setDirty(true);
    setGroups((gs) => gs.map((g, i) => (i === to ? [...g.filter((x) => x !== id), id] : g.filter((x) => x !== id))));
  };
  const tooSmall = groups.some((g) => g.length < 2);
  const payload = () => groups.map((g, i) => ({ name: initial[i]?.name ?? `Poule ${letter(i)}`, teams: g }));

  return (
    <div className="grid gap-5">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((g, gi) => (
          <div key={gi} className={cx("rounded-2xl bg-white/[0.03] p-4 ring-1", g.length < 2 ? "ring-bad/50" : "ring-white/10")}>
            <p className="display mb-3 text-2xl">{initial[gi]?.name ?? `Poule ${letter(gi)}`} <span className="text-base text-dim">({g.length})</span></p>
            <ul className="grid gap-1.5">
              {g.map((id) => {
                const twin = g.some((x) => x !== id && agency.get(x) && agency.get(x) === agency.get(id));
                return (
                  <li key={id} className="flex items-center justify-between gap-2 text-sm">
                    <span className={cx("truncate", twin && "text-charge")} title={twin ? "Même agence qu'une autre équipe de la poule" : undefined}>{name.get(id)}</span>
                    <Select aria-label={`Déplacer ${name.get(id)}`} value={gi} onChange={(e) => move(id, Number(e.target.value))} className="h-8 w-28 text-xs">
                      {groups.map((_, i) => <option key={i} value={i}>{initial[i]?.name ?? `Poule ${letter(i)}`}</option>)}
                    </Select>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <Feedback state={state} />
      {tooSmall && <p className="text-sm text-bad">Chaque poule doit contenir au moins 2 équipes.</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="glass" disabled={pending || !dirty || tooSmall}
          onClick={async () => { if (await run("admin_edit_draw", { p_tournament: tournamentId, p_groups: payload() }, "Modifications du tirage enregistrées.")) setDirty(false); }}>
          Enregistrer les modifications
        </Button>
        <Confirm text="Valider ce tirage ? Les poules et les matchs seront créés et les équipes notifiées. La compétition commencera quand vous la lancerez."
          onConfirm={() => run("admin_validate_draw", { p_tournament: tournamentId }, "Tirage validé : poules et matchs créés.")}>
          {(open) => <Button disabled={pending || dirty || tooSmall} onClick={open}><Shuffle className="size-4" /> Valider le tirage</Button>}
        </Confirm>
        {dirty && <p className="self-center text-xs text-faint">Enregistrez vos modifications avant de valider.</p>}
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
              onClick={() => run("admin_create_bracket", { p_tournament: tournamentId, p_seeds: order.map((s) => s.teamId), p_force: force }, "Arbre créé.")}>
              Générer l&apos;arbre
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
