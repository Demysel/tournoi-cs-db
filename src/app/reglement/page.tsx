import type { Metadata } from "next";
import { PrintBar } from "@/components/print";
import Markdown from "react-markdown";
import { ScrollText } from "lucide-react";
import { NoTournament } from "@/components/none";
import { Empty, Glass, Notice, PageHeader } from "@/components/ui";
import Link from "next/link";
import { getPublishedRules, getRulesVersions, getTournament, editionOf } from "@/lib/data";
import { FORMAT, RANK_CRITERIA, formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Règlement" };

export default async function ReglementPage({ searchParams }: PageProps<"/reglement">) {
  const edition = await editionOf(searchParams);
  const current = await getTournament(edition);
  if (!current) return <><PageHeader eyebrow="Règlement" title="Règlement" /><NoTournament /></>;
  const v = Number((await searchParams).version);
  const [rules, versions] = await Promise.all([
    getPublishedRules(current.tournament.id, Number.isInteger(v) && v > 0 ? v : undefined), getRulesVersions(current.tournament.id)]);
  const archived = !!rules && rules.version !== versions[0]?.version;
  const href = (n: number) => `/reglement?${new URLSearchParams({ ...(edition ? { edition } : {}), version: String(n) })}`;
  const s = current.settings;
  const params: [string, string][] = [
    ["Composition", `${s.starters} titulaires, ${s.max_substitutes} remplaçant(s) au maximum ; ${s.min_players} joueurs minimum pour disputer un match`],
    ["Équipes", s.require_same_agency ? "Tous les joueurs d'une équipe appartiennent à la même agence" : "Les équipes peuvent réunir des joueurs de plusieurs agences"],
    ["Date limite des effectifs", s.roster_deadline ? `${formatDateTime(s.roster_deadline)} ; ensuite, tout changement est demandé par le capitaine et validé par l'organisation` : "Clôture des inscriptions ; ensuite, tout changement est demandé par le capitaine et validé par l'organisation"],
    ["Formats", `Poules en ${FORMAT[s.group_format]}, phase finale en ${FORMAT[s.playoff_format]}, finale en ${FORMAT[s.final_format]}${s.third_place_match ? ", match pour la 3e place" : ""}`],
    ["Classement des poules", s.ranking_criteria.map((c, i) => `${i + 1}. ${RANK_CRITERIA[c] ?? c}`).join(" · ")],
    ["Qualification", `${s.qualifiers_per_group} qualifié(s) par poule`],
    ["Cartes", s.map_pool.length ? `${s.map_pool.join(", ")}${s.playoff_map_pool.length ? ` ; phase finale : ${s.playoff_map_pool.join(", ")}` : ""}` : "Pool de cartes non encore défini"],
    ...(s.veto_enabled ? [["Veto des cartes", `Bans et choix par les capitaines sur le site, à tour de rôle (BO1 : ${s.veto_sequences.bo1}) ; la dernière carte restante est jouée. ${
      s.veto_starter === "seed" ? "La meilleure tête de série (phase finale) ou la première équipe du calendrier (poules) commence" : "L'équipe opposée à la tête de série ou à la première équipe du calendrier commence"}. ${
      s.veto_side_rule === "choice" ? "Côté de départ choisi par l'adversaire de l'équipe qui choisit la carte ; sur la carte restante, par l'équipe qui n'a pas fait le dernier ban" : "Côtés décidés par un round au couteau"}. Après un match nul, nouveau veto complet ${
      s.veto_replay_starter === "swap" ? "commencé par l'autre équipe" : "commencé par la même équipe"}.`] as [string, string]] : []),
    ["Délai de réponse", `${s.response_hours} h pour répondre à une proposition ou confirmer un résultat`],
  ];
  return (
    <>
      <PrintBar edition={current.tournament.name} document={rules ? `Règlement — version ${rules.version}${archived ? " (archivée)" : ""}` : "Règlement"} />
      <PageHeader eyebrow={current.tournament.name} title="Règlement">
        {rules ? <>Version {rules.version}, publiée le {formatDateTime(rules.published_at)}. Le capitaine l&apos;accepte au nom de son équipe lors de l&apos;inscription.</> : null}
      </PageHeader>
      {archived && <div className="mb-6"><Notice tone="accent">Version archivée, remplacée par la version {versions[0].version}. <Link href={href(versions[0].version)} className="underline">Lire la version en vigueur</Link></Notice></div>}
      {!rules ? (
        <Empty icon={<ScrollText className="size-8" />} title="Le règlement n'est pas encore publié">Il sera disponible avant l&apos;ouverture des inscriptions.</Empty>
      ) : (
        <div className="grid gap-10 lg:grid-cols-[14rem_1fr]">
          <nav aria-label="Sommaire du règlement" className="hidden lg:block">
            <ol className="sticky top-28 space-y-2 text-sm">
              {rules.sections.map((s, i) => (
                <li key={i}><a href={`#art-${i + 1}`} className="text-dim hover:text-ink"><span className="tabular mr-2 text-faint">{i + 1}.</span>{s.title}</a></li>
              ))}
            </ol>
          </nav>
          <div className="space-y-4">
            <Glass className="p-6 md:p-8">
              <h2 className="display mb-4 text-3xl">Paramètres de l&apos;édition</h2>
              <dl className="grid gap-3 text-sm sm:grid-cols-[12rem_1fr]">
                {params.map(([k, v]) => <div key={k} className="contents"><dt className="text-dim">{k}</dt><dd>{v}</dd></div>)}
                {s.substitution_rules && <div className="contents"><dt className="text-dim">Remplacements</dt><dd className="whitespace-pre-line">{s.substitution_rules}</dd></div>}
                {s.match_rules && <div className="contents"><dt className="text-dim">Paramètres de match</dt><dd className="whitespace-pre-line">{s.match_rules}</dd></div>}
              </dl>
            </Glass>
            {rules.change_note && <Notice tone="accent">Modification exceptionnelle (version {rules.version}) : {rules.change_note}</Notice>}
            {rules.sections.map((s, i) => (
              <Glass key={i} id={`art-${i + 1}`} className="scroll-mt-28 p-6 md:p-8">
                <h2 className="display mb-3 text-3xl"><span className="tabular mr-3 text-charge">{i + 1}</span>{s.title}</h2>
                <div className="prose-rules"><Markdown>{s.body}</Markdown></div>
              </Glass>
            ))}
            {versions.length > 1 && (
              <Glass className="p-6 print:hidden md:p-8">
                <h2 className="mb-3 text-lg font-semibold">Versions publiées</h2>
                <ul className="grid gap-1 text-sm">
                  {versions.map((x) => (
                    <li key={x.version}>
                      <Link href={href(x.version)} aria-current={x.version === rules.version ? "page" : undefined}
                        className={x.version === rules.version ? "text-charge" : "text-dim hover:text-ink"}>
                        Version {x.version} — publiée le {formatDateTime(x.published_at)}{x.change_note ? " (modification exceptionnelle)" : ""}
                      </Link>
                    </li>
                  ))}
                </ul>
              </Glass>
            )}
          </div>
        </div>
      )}
    </>
  );
}
