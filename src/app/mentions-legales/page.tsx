import type { Metadata } from "next";
import Link from "next/link";
import { Glass, PageHeader } from "@/components/ui";
import { CONTACT, EDITEUR } from "@/lib/site";

export const metadata: Metadata = { title: "Mentions légales" };

export default function MentionsLegalesPage() {
  const mail = <a href={`mailto:${CONTACT}`} className="text-ink underline">{CONTACT}</a>;
  const sections: [string, React.ReactNode[]][] = [
    ["Éditeur", [
      <>Site non commercial du tournoi CS2 inter-agences, organisé par les représentants du personnel. Édité par {EDITEUR}.</>,
      <>Contact : {mail}</>,
    ]],
    ["Directeur de la publication", [EDITEUR]],
    ["Hébergement", [
      <>Site : Render Services, Inc. (<a href="https://render.com" className="text-ink underline" target="_blank" rel="noreferrer">render.com</a>), serveurs situés à Francfort (Allemagne).</>,
      <>Base de données et comptes : Supabase, Inc. (<a href="https://supabase.com" className="text-ink underline" target="_blank" rel="noreferrer">supabase.com</a>), serveurs situés à Paris (France).</>,
    ]],
    ["Données personnelles", [
      <>Les données collectées, leur usage, leur sécurité et vos droits sont détaillés dans la page <Link href="/confidentialite" className="text-ink underline">Confidentialité</Link>. Pour toute demande : {mail}</>,
    ]],
    ["Marques", [
      "Counter-Strike 2 et Steam sont des marques de Valve Corporation ; Discord est une marque de Discord Inc. Ce site n'est ni affilié à ces sociétés ni approuvé par elles.",
    ]],
  ];
  return (
    <>
      <PageHeader eyebrow="Informations" title="Mentions légales" />
      <div className="max-w-3xl space-y-4">
        {sections.map(([title, items]) => (
          <Glass key={title} className="p-6">
            <h2 className="mb-3 text-lg font-semibold">{title}</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-dim">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
          </Glass>
        ))}
      </div>
    </>
  );
}
