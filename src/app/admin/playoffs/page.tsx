import { BracketBuilder } from "@/components/admin-builders";
import { Bracket } from "@/components/competition";
import { RpcButton } from "@/components/rpc";
import { Glass, Notice, PageHeader } from "@/components/ui";
import { getBoard, getTeams, getTournament } from "@/lib/data";
import { seedQualifiers } from "@/lib/engine";

export const metadata = { title: "Playoffs" };

export default async function AdminPlayoffsPage() {
  const current = await getTournament();
  if (!current) return <PageHeader eyebrow="Administration" title="Playoffs">Créez d&apos;abord un tournoi.</PageHeader>;
  const { tournament: t, settings: s } = current;
  const [board, teams] = await Promise.all([getBoard(t.id), getTeams()]);

  if (board.slots.length > 0) {
    return (
      <>
        <PageHeader eyebrow="Administration" title="Playoffs">
          Gérez chaque match depuis l&apos;onglet Matchs ou en cliquant dessus. Arbre automatique : chaque case se remplit quand sa poule est terminée
          (les meilleurs 3es quand toutes le sont) et se recale après une correction tant que le match n&apos;a pas commencé.
        </PageHeader>
        <Bracket rounds={board.rounds} slots={board.slots} matches={board.matches} teams={teams} groups={board.groups} />
        <Glass className="mt-8 border-bad/30 p-6">
          <h2 className="mb-2 text-lg font-semibold text-bad">Réinitialiser l&apos;arbre</h2>
          <p className="mb-4 text-sm text-dim">Supprime l&apos;arbre et ses matchs, tant qu&apos;aucun résultat n&apos;y est saisi ; le tournoi revient à la phase de poules. Vous pourrez ensuite recréer l&apos;arbre automatique ou le construire à la main.</p>
          <RpcButton fn="admin_reset_bracket" args={{ p_tournament: t.id }} label="Réinitialiser l'arbre" variant="danger"
            confirm="Supprimer l'arbre et tous les matchs de playoffs ?" success="Arbre réinitialisé." />
        </Glass>
      </>
    );
  }
  if (board.groups.length === 0) {
    return <><PageHeader eyebrow="Administration" title="Playoffs" /><Notice>Lancez d&apos;abord la phase de poules.</Notice></>;
  }
  const seeds = seedQualifiers(
    board.standings.map((x) => ({ teamId: x.team_id, groupId: x.group_id, rank: x.rank, played: x.played, points: x.points, roundDiff: x.round_diff, roundsFor: x.rounds_for })),
    s.qualifiers_per_group,
  );
  const incomplete = board.matches.some((m) => m.phase === "groups" && !m.is_bye && !["completed", "forfeit"].includes(m.status));
  return (
    <>
      <PageHeader eyebrow="Administration" title="Playoffs">
        {s.qualifiers_per_group} qualifiés par poule, soit {seeds.length} équipes. Ordre proposé : 1ers de poule puis 2es…, départagés en moyenne par match (points, différence, manches) ;
        deux équipes d&apos;une même poule sont séparées au premier tour quand c&apos;est possible. Ajustez l&apos;ordre si besoin.
      </PageHeader>
      <Glass className="mb-8 p-6 md:p-8">
        <h2 className="mb-2 text-lg font-semibold">Arbre automatique</h2>
        <p className="mb-4 text-sm text-dim">Cases « 1er Poule A », « 2e Poule B »… avec les croisements classiques, remplies dès que chaque poule est terminée.</p>
        <RpcButton fn="admin_auto_bracket" args={{ p_tournament: t.id }} label="Créer l'arbre automatique" success="Arbre créé." />
      </Glass>
      <Glass className="p-6 md:p-8">
        <h2 className="mb-4 text-lg font-semibold">Ou construire l&apos;arbre à la main</h2>
        <BracketBuilder tournamentId={t.id} seeds={seeds} incomplete={incomplete}
          names={Object.fromEntries([...teams].map(([id, x]) => [id, x.name]))}
          groupNames={Object.fromEntries(board.groups.map((g) => [g.id, g.name]))} />
      </Glass>
    </>
  );
}
