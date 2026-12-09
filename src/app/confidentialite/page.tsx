import type { Metadata } from "next";
import { Glass, PageHeader } from "@/components/ui";
import { CONTACT } from "@/lib/site";

export const metadata: Metadata = { title: "Confidentialité" };

const SECTIONS: [string, string[]][] = [
  ["Qui traite vos données", [
    "Le site est géré par les représentants du personnel qui organisent le tournoi. Les données servent uniquement à l'organisation du tournoi : elles ne sont jamais vendues ni cédées, et ne servent à aucune publicité.",
  ]],
  ["Données collectées", [
    "À l'inscription : prénom, nom, adresse e-mail, agence, pseudonyme Steam. Puis votre identifiant Steam (SteamID64), transmis par Steam quand vous liez votre compte : obligatoire pour jouer.",
    "Si vous liez votre compte Discord : votre identifiant et votre nom d'utilisateur Discord.",
    "Pendant le tournoi : votre équipe, vos propositions de dates, les résultats déclarés, les captures d'écran déposées comme preuves, les signalements et les statistiques de jeu envoyées par le serveur du match (éliminations, morts, dégâts…).",
  ]],
  ["Qui voit quoi", [
    "Public : votre pseudonyme Steam, votre agence, votre équipe et, une fois le match terminé, vos statistiques de jeu.",
    "Vos coéquipiers : en plus, vos prénom, nom et SteamID64.",
    "L'organisation (administrateurs) : toutes vos données, pour vérifier les inscriptions et arbitrer les litiges.",
    "Les captures d'écran ne sont visibles que par les deux équipes du match et l'organisation.",
    "Serveur Discord du tournoi (si vous liez votre compte) : votre pseudonyme du site suivi de votre équipe, et vos rôles (équipe, capitaine, agence). Jamais votre nom.",
  ]],
  ["Sécurité", [
    "Les échanges entre votre navigateur, le site et la base de données sont chiffrés (HTTPS).",
    "Votre mot de passe n'est jamais enregistré en clair : seule son empreinte (bcrypt) est conservée.",
    "Les droits d'accès sont vérifiés par la base de données elle-même : chacun ne lit que ce qu'il a le droit de voir.",
    "Le jeton remis par Discord lors de la liaison sert une seule fois et n'est pas conservé par le site.",
  ]],
  ["Hébergement et prestataires", [
    "Base de données et comptes : Supabase (région Paris). Site : Render (région Francfort). E-mails : Brevo.",
    "Serveur de jeu du match : il reçoit les pseudonymes et SteamID64 des joueurs inscrits au match, pour ne laisser entrer qu'eux.",
    "Steam et Discord : seulement si vous liez ces comptes. Compte Steam lié : le site affiche votre image de profil Steam (publique), chargée depuis les serveurs de Steam, qui voient alors l'adresse IP de la personne qui consulte la page.",
    "Aucune publicité, aucun traceur, aucune police chargée depuis un service tiers.",
    "Cookies techniques uniquement : votre session de connexion et, pendant la liaison de votre compte Discord (15 minutes au plus), un cookie de vérification.",
  ]],
  ["Durée de conservation", [
    "Les comptes sont conservés jusqu'à la fin de l'édition puis 12 mois, avant suppression des comptes inactifs. Les résultats sportifs restent attachés aux équipes, jamais aux personnes.",
  ]],
  ["Vos droits", [
    "Vous pouvez modifier vos informations, délier votre compte Discord et supprimer votre compte à tout moment depuis « Mon espace » → « Profil » (sauf pendant un tournoi en cours où votre équipe est engagée : contactez alors l'organisation).",
    `Pour toute autre demande (accès, rectification, opposition) : ${CONTACT}.`,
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
