import type { Metadata } from "next";
import { PrintBar } from "@/components/print";
import Link from "next/link";
import { Users } from "lucide-react";
import { Badge, Empty, LinkButton, PageHeader, TeamMark } from "@/components/ui";
import { getAgencies, getBoard, getRosters, getTeams, getTournament, editionOf } from "@/lib/data";
import type { Registration, Team } from "@/lib/types";

export const metadata: Metadata = { title: "Équipes" };

const REG: Record<Registration["status"], { label: string; tone: "good" | "accent" | "bad" | "muted" }> = {
  approved: { label: "Inscription validée", tone: "good" },
  pending: { label: "Inscription en attente", tone: "accent" },
  rejected: { label: "Inscription refusée", tone: "bad" },
  withdrawn: { label: "Désinscrite", tone: "muted" },
};

export default async function EquipesPage({ searchParams }: PageProps<"/equipes">) {
  const edition = await editionOf(searchParams);
  const [teams, agencies, rosters, current] = await Promise.all([getTeams(), getAgencies(), getRosters(), getTournament(edition)]);
  const regs = current ? (await getBoard(current.tournament.id)).registrations : [];
  const regOf = new Map(regs.map((r) => [r.team_id, r]));
  const agencyName = new Map(agencies.map((a) => [a.id, a.name]));
  const all = [...teams.values()].filter((t) => t.tournament_id === current?.tournament.id).sort((a, b) => a.name.localeCompare(b.name, "fr"));
  const engaged = all.filter((t) => ["approved", "pending"].includes(regOf.get(t.id)?.status ?? ""));
  const others = all.filter((t) => !engaged.includes(t));

  const Card = ({ t }: { t: Team }) => {
    const reg = regOf.get(t.id);
    const n = rosters.get(t.id)?.length ?? 0;
    return (
      <li>
        <Link href={`/equipes/${t.id}`} className="glass sheen flex h-full items-center gap-4 p-4 transition duration-300 ease-out-soft hover:-translate-y-0.5 hover:border-white/20">
          <TeamMark name={t.name} logo={t.logo_url} size={52} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{t.name}{t.tag && <span className="tabular ml-2 text-xs text-dim">[{t.tag}]</span>}</p>
            <p className="truncate text-sm text-dim">{(t.agency_id && agencyName.get(t.agency_id)) || "Agence non renseignée"} · {n} joueur{n > 1 ? "s" : ""}</p>
            {reg && <Badge tone={REG[reg.status].tone} className="mt-2">{REG[reg.status].label}</Badge>}
          </div>
        </Link>
      </li>
    );
  };

  return (
    <>
      <PrintBar edition={current?.tournament.name ?? "Toutes les éditions"} document="Équipes inscrites et effectifs" />
      <PageHeader eyebrow={current?.tournament.name ?? "Équipes"} title="Équipes">
        Les équipes s&apos;affichent avec le pseudonyme Steam de leurs joueurs ; les noms réels ne sont jamais publiés.
      </PageHeader>
      {all.length === 0 ? (
        <Empty icon={<Users className="size-8" />} title="Aucune équipe pour l'instant" action={<LinkButton href="/espace/equipe">Créer une équipe</LinkButton>}>
          Soyez la première équipe : créez-la depuis votre espace, puis invitez vos coéquipiers.
        </Empty>
      ) : (
        <div className="space-y-12">
          {current && (
            <section>
              <h2 className="display mb-4 text-3xl">Engagées dans le tournoi <span className="text-dim">({engaged.length})</span></h2>
              {engaged.length ? <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{engaged.map((t) => <Card key={t.id} t={t} />)}</ul>
                : <p className="text-dim">Aucune équipe inscrite pour l&apos;instant.</p>}
            </section>
          )}
          {others.length > 0 && (
            <section>
              <h2 className="display mb-4 text-3xl">{current ? "Autres équipes" : "Toutes les équipes"} <span className="text-dim">({others.length})</span></h2>
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{others.map((t) => <Card key={t.id} t={t} />)}</ul>
            </section>
          )}
        </div>
      )}
    </>
  );
}
