-- Agences reprises du Récap Corridor (noms des fichiers depuis la S20 2026).
-- Modifiables et supprimables ensuite dans Administration → Agences.
insert into public.agencies (name) values
  ('Bordeaux-St-Jean'), ('Calais-Fréthun'), ('Forbach'), ('Hendaye'), ('Lieu de Réserve'),
  ('Lieu des Stagiaires'), ('Lille-Délivrance'), ('Lumes'), ('Metz-Sablon'), ('PARIS'),
  ('Pont-de-l''Arche'), ('Sarrebruck'), ('St-Pierre-des-Corps'), ('Toulouse-Matabiau'), ('Vaires-Torcy')
on conflict do nothing;
