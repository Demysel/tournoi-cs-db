import type { Metadata } from "next";
import { Glass, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Confidentialité" };

const SECTIONS: [string, string[]][] = [
  ["Qui traite vos données", [
    "Le site est géré par les représentants du personnel qui organisent le tournoi. Les données servent uniquement à l'organisation du tournoi.",
  ]],
  ["Données collectées", [
    "À l'inscription : prénom, nom, adresse e-mail, agence, pseudonyme Steam et, si vous le souhaitez, votre identifiant Steam (SteamID64).",
    "Pendant le tournoi : votre équipe, vos propositions de dates, les résultats déclarés, les captures d'écran déposées comme preuves et les signalements.",
  ]],
  ["Qui voit quoi", [
    "Public : votre pseudonyme Steam, votre agence et votre équipe.",
    "Vos coéquipiers : en plus, vos prénom, nom et SteamID64.",
    "L'organisation (administrateurs) : toutes vos données, pour vérifier les inscriptions et arbitrer les litiges.",
    "Les captures d'écran ne sont visibles que par les deux équipes du match et l'organisation.",
  ]],
  ["Hébergement", [
    "Base de données et comptes : Supabase. Site : Render. Aucune publicité, aucun traceur, aucune police chargée depuis un service tiers.",
    "Un seul cookie technique conserve votre session de connexion.",
  ]],
  ["Durée de conservation", [
    "Les comptes sont conservés jusqu'à la fin de l'édition puis 12 mois, avant suppression des comptes inactifs. Les résultats sportifs restent attachés aux équipes, jamais aux personnes.",
  ]],
  ["Vos droits", [
    "Vous pouvez modifier vos informations et supprimer votre compte à tout moment depuis « Mon espace » → « Profil » (sauf pendant un tournoi en cours où votre équipe est engagée : contactez alors l'organisation).",
    "Pour toute autre demande (accès, rectification, opposition), adressez-vous aux représentants du personnel organisateurs.",
  ]],
];

export default function ConfidentialitePage() {
  return (
    <>
      <PageHeader eyebrow="Données personnelles" title="Confidentialité" />
      <div className="max-w-3xl space-y-4">
        {SECTIONS.map(([title, items]) => (
          <Glass key={title} className="p-6">
            <h2 className="mb-3 text-lg font-semibold">{title}</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-dim">{items.map((x) => <li key={x}>{x}</li>)}</ul>
          </Glass>
        ))}
      </div>
    </>
  );
}
