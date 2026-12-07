// Une décision disciplinaire : motif, durée, statut, recours et historique ; formulaires selon qui regarde.
import Link from "next/link";
import {
  EVENT_LABEL, OUTCOME_LABEL, STATUS_LABEL, appealDeadline, decisionStatus, kindLabel,
  type Appeal, type Decision, type DecisionEvent,
} from "@/lib/discipline";
import { formatDateTime, toParisInput } from "@/lib/format";
import { RpcForm } from "./rpc";
import { Badge, Glass, Notice } from "./ui";

const until = (iso: string | null | undefined) => (iso ? `jusqu'au ${formatDateTime(iso)}` : "jusqu'à levée par l'administration");

function change(e: DecisionEvent) {
  if (e.kind === "answer") return OUTCOME_LABEL[e.after?.outcome as keyof typeof OUTCOME_LABEL] ?? "";
  if (e.kind !== "update" || !e.before || !e.after) return "";
  const b = e.before, a = e.after, out: string[] = [];
  if (b.status !== a.status) out.push(`${STATUS_LABEL[b.status as Decision["status"]]} → ${STATUS_LABEL[a.status as Decision["status"]]}`);
  if (b.points !== a.points) out.push(`${b.points} → ${a.points} point(s)`);
  if (b.ends_at !== a.ends_at) out.push(`fin : ${until(b.ends_at as string | null)} → ${until(a.ends_at as string | null)}`);
  return out.join(" · ");
}

export function DecisionCard({ d, appeal, events, names, match, mode, appealable }: {
  d: Decision; appeal?: Appeal | null; events: DecisionEvent[];
  names: Map<string, string>; // profils et équipes : id → nom affiché
  match?: { id: string; label: string } | null;
  mode: "admin" | "player"; appealable?: boolean;
}) {
  const st = decisionStatus(d, appeal);
  const who = (id: string | null) => (id ? names.get(id) ?? "Joueur" : "compte supprimé");
  const target = d.team_id ? `Équipe ${names.get(d.team_id) ?? ""}` : `Joueur ${who(d.profile_id)}`;
  const noUndo = ["forfeit", "disqualification", "exclusion"].includes(d.kind);

  return (
    <Glass role="article" className="grid gap-4 p-5" aria-label={`${kindLabel(d)} — ${target}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{kindLabel(d)}</h3>
        <Badge tone={st.tone}>{st.label}</Badge>
        <span className="text-sm text-dim">{target}</span>
      </div>
      <p className="text-sm text-dim">
        Décidée le {formatDateTime(d.created_at)} par {who(d.created_by)}
        {d.kind === "suspension" && <> · {until(d.ends_at)}</>}
        {match && <> · match <Link href={`/matchs/${match.id}`} className="text-charge">{match.label}</Link></>}
      </p>
      <p className="whitespace-pre-line text-sm"><span className="eyebrow mr-2">Motif</span>{d.reason}</p>

      {appeal && (
        <div className="grid gap-2 rounded-xl bg-white/[0.03] px-4 py-3 text-sm">
          <p><span className="eyebrow mr-2">Recours</span>déposé le {formatDateTime(appeal.created_at)} par {who(appeal.filed_by)}</p>
          <p className="whitespace-pre-line">{appeal.body}</p>
          {appeal.outcome ? (
            <p className="whitespace-pre-line"><strong>Réponse du {formatDateTime(appeal.answered_at)} : {OUTCOME_LABEL[appeal.outcome]}.</strong> {appeal.answer}</p>
          ) : <p className="text-dim">En cours d&apos;examen par l&apos;administration ; la décision s&apos;applique en attendant.</p>}
        </div>
      )}

      {mode === "player" && appealable && (
        <RpcForm fn="file_appeal" fixed={{ p_sanction: d.id }} submit="Déposer le recours" success="Recours déposé : l'administration va l'examiner."
          className="grid" confirm="Déposer ce recours ? Un seul recours est possible par décision."
          fields={[{ name: "p_body", label: "Votre recours, motivé", type: "textarea", required: true,
            hint: `Un seul recours, jusqu'au ${formatDateTime(appealDeadline(d).toISOString())}. La décision s'applique pendant l'examen.` }]} />
      )}

      {mode === "admin" && appeal && !appeal.outcome && (
        <RpcForm fn="admin_answer_appeal" fixed={{ p_appeal: appeal.id }} submit="Répondre au recours" success="Réponse envoyée."
          fields={[
            { name: "p_outcome", label: "Issue du recours", type: "select", required: true, options: [
              { value: "upheld", label: "Décision maintenue" },
              { value: "modified", label: "Décision modifiée (modifiez-la d'abord ci-dessous)" },
              { value: "annulled", label: "Décision annulée" },
            ] },
            { name: "p_answer", label: "Réponse motivée", type: "textarea", required: true },
          ]} />
      )}

      {mode === "admin" && (
        <details className="text-sm">
          <summary className="cursor-pointer text-dim">Modifier la décision</summary>
          <div className="mt-3 grid gap-3">
            {noUndo && <Notice>Annuler cette décision ne rejoue pas les matchs et ne réinscrit personne : corrigez avec la décision de résultat, l&apos;inscription ou l&apos;effectif.</Notice>}
            <RpcForm fn="admin_update_sanction" fixed={{ p_sanction: d.id }} submit="Enregistrer la modification" success="Décision modifiée."
              fields={[
                { name: "p_status", label: "Statut", type: "select", required: true, defaultValue: d.status, options: [
                  { value: "active", label: "En vigueur" },
                  ...(["suspension", "exclusion"].includes(d.kind) ? [{ value: "lifted", label: "Levée" }] : []),
                  { value: "annulled", label: "Annulée" },
                ] },
                ...(d.kind === "points" ? [{ name: "p_points", label: "Points retirés", type: "number" as const, min: 1, max: 99, required: true, defaultValue: d.points }] : []),
                ...(d.kind === "suspension" ? [{ name: "p_ends_at", label: "Fin de la suspension (heure de Paris)", type: "datetime-local" as const,
                  defaultValue: toParisInput(d.ends_at), hint: "Vide : jusqu'à levée." }] : []),
                { name: "p_reason", label: "Justification de la modification", type: "textarea", required: true },
              ]} />
          </div>
        </details>
      )}

      <details className="text-sm">
        <summary className="cursor-pointer text-dim">Historique ({events.length})</summary>
        <ol className="mt-3 grid gap-2 border-l border-line pl-4">
          {events.map((e) => (
            <li key={e.id}>
              <span className="text-dim">{formatDateTime(e.created_at)} · {who(e.actor)} · </span>
              <strong>{EVENT_LABEL[e.kind]}</strong>
              {change(e) && <> : {change(e)}</>}
              {e.note && <span className="block whitespace-pre-line text-dim">{e.note}</span>}
            </li>
          ))}
        </ol>
      </details>
    </Glass>
  );
}
