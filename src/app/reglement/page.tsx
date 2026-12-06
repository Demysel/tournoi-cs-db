import type { Metadata } from "next";
import Markdown from "react-markdown";
import { ScrollText } from "lucide-react";
import { NoTournament } from "@/components/none";
import { Empty, Glass, PageHeader } from "@/components/ui";
import { getPublishedRules, getTournament } from "@/lib/data";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Règlement" };

export default async function ReglementPage() {
  const current = await getTournament();
  if (!current) return <><PageHeader eyebrow="Règlement" title="Règlement" /><NoTournament /></>;
  const rules = await getPublishedRules(current.tournament.id);
  return (
    <>
      <PageHeader eyebrow={current.tournament.name} title="Règlement">
        {rules ? <>Version {rules.version}, publiée le {formatDateTime(rules.published_at)}. Le capitaine l&apos;accepte au nom de son équipe lors de l&apos;inscription.</> : null}
      </PageHeader>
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
            {rules.sections.map((s, i) => (
              <Glass key={i} id={`art-${i + 1}`} className="scroll-mt-28 p-6 md:p-8">
                <h2 className="display mb-3 text-3xl"><span className="tabular mr-3 text-charge">{i + 1}</span>{s.title}</h2>
                <div className="prose-rules"><Markdown>{s.body}</Markdown></div>
              </Glass>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
