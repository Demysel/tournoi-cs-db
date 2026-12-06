# État du projet

_Mis à jour à chaque étape importante._

## Terminé
- Phase 1 — Architecture : modèle de données (24 tables), RLS sur toutes les tables, fonctions sécurisées
  (joueurs, capitaines, administration), moteur du tournoi en SQL (poules, classement, arbre, forfaits),
  stockage privé des preuves, migrations versionnées, pile Supabase locale de test.
- Tests d'intégration base de données : 31 tests (droits, escalade de rôle, identité protégée, équipes,
  invitations, inscriptions, poules impaires, égalités, planification en heure de Paris, résultats,
  contestations, litiges, forfaits, retrait d'équipe, preuves, exemptions, petite et grande finale).

## En cours
- Phase 2 — Interface Next.js (design system Liquid Glass, pages publiques).

## À faire
- Phases 3 à 7 (voir README, section « Feuille de route »).
