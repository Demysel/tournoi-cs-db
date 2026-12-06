// Jeu de démonstration 100 % fictif pour la pile LOCALE uniquement (jamais en production).
// Usage : npm run db:seed   (après scripts/local-stack.sh reset)
// Comptes : admin@demo.test et capitaine1@demo.test … capitaine10@demo.test, mot de passe « MotDePasse-123 ».
import { closeSql, makeUser, ok, sql, type User } from "../tests/db/helpers.ts";

if (!/localhost|127\.0\.0\.1/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")) throw new Error("Pile locale uniquement.");

const local = (days: number, hour: number) => {
  const d = new Date(Date.now() + days * 86400000);
  return `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:30`;
};

const admin = await makeUser({ admin: true, steam: "Orga_CSE", email: "admin@demo.test" });
const agencies: string[] = [];
for (const name of ["Agence Nord", "Agence Sud", "Agence Est"]) {
  agencies.push(await ok<string>(admin.db, "admin_upsert_agency", { p_id: null, p_name: name, p_city: null }));
}

const NAMES = ["Les Défuseurs", "Smoke Signal", "Rush Express", "Les Planteurs", "Eco Round", "Flash Back", "Clutch Club", "Mid Control", "Entry Squad", "Last Round"];
const captains = new Map<string, User>();
const teamIds: string[] = [];
for (const [i, name] of NAMES.entries()) {
  const agency = agencies[i % 3];
  const cap = await makeUser({ steam: `Cap_${i + 1}`, agencyId: agency, email: `capitaine${i + 1}@demo.test` });
  const id = await ok<string>(cap.db, "create_team", { p_name: name, p_tag: name.replace(/[^A-Z]/g, "").slice(0, 4) || null, p_agency_id: agency });
  const [{ code }] = await sql<{ code: string }>("select code from public.team_invite_codes where team_id = $1", [id]);
  for (let j = 0; j < 4 + (i % 2); j++) {
    const p = await makeUser({ steam: `${name.split(" ").pop()}_${j + 1}`, agencyId: agency });
    await ok(p.db, "join_team_by_code", { p_code: code });
  }
  captains.set(id, cap);
  teamIds.push(id);
}

const t = await ok<string>(admin.db, "admin_create_tournament", {
  p_name: "Coupe CS2 inter-agences", p_slug: "coupe-demo",
  p_tagline: "Dix équipes, trois agences, une seule coupe.",
  p_description: "Édition de **démonstration** générée sur la pile locale. Les équipes et les joueurs sont fictifs.",
});
const dates = (closes: number) => ok(admin.db, "admin_update_tournament", {
  p_tournament: t, p_name: "Coupe CS2 inter-agences", p_tagline: "Dix équipes, trois agences, une seule coupe.",
  p_description: "Édition de **démonstration** générée sur la pile locale. Les équipes et les joueurs sont fictifs.",
  p_registration_opens_at: local(-30, 9), p_registration_closes_at: local(closes, 18), p_starts_at: local(closes + 1, 18), p_ends_at: local(30, 22),
});
await dates(1); // inscriptions ouvertes le temps d'inscrire les équipes
await ok(admin.db, "admin_publish_rules", { p_tournament: t });
await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "registration_open" });
const [{ id: rules }] = await sql<{ id: string }>("select id from public.rules where tournament_id = $1 and status = 'published'", [t]);
for (const id of teamIds) {
  const reg = await ok<string>(captains.get(id)!.db, "register_team", { p_tournament: t, p_team: id, p_rules_id: rules });
  await ok(admin.db, "admin_decide_registration", { p_registration: reg, p_approve: true });
}
await ok(admin.db, "admin_set_tournament_status", { p_tournament: t, p_status: "registration_closed" });
await dates(-15); // puis calendrier d'un tournoi commencé il y a deux semaines
await ok(admin.db, "admin_create_groups", {
  p_tournament: t,
  p_groups: [[0, 3, 6, 9], [1, 4, 7], [2, 5, 8]].map((g, i) => ({ name: `Poule ${"ABC"[i]}`, teams: g.map((k) => teamIds[k]) })),
});

// Force fictive : l'équipe d'indice le plus bas gagne, avec des scores variés.
const strength = (id: string) => -teamIds.indexOf(id);
const play = async (m: { id: string; team_a_id: string; team_b_id: string; format: string }, i: number) => {
  const aWins = strength(m.team_a_id) > strength(m.team_b_id);
  const lose = 4 + (i % 8);
  const maps = m.format === "bo1"
    ? [{ map: "Mirage", a: aWins ? 13 : lose, b: aWins ? lose : 13 }]
    : [{ map: "Inferno", a: aWins ? 13 : 9, b: aWins ? 9 : 13 }, { map: "Nuke", a: aWins ? 11 : 13, b: aWins ? 13 : 11 }, { map: "Ancient", a: aWins ? 13 : lose, b: aWins ? lose : 13 }];
  const res = await ok<string>(captains.get(m.team_a_id)!.db, "declare_result", { p_match: m.id, p_maps: maps });
  await ok(captains.get(m.team_b_id)!.db, "respond_result", { p_result: res, p_confirm: true });
};

const groupMatches = await sql<{ id: string; team_a_id: string; team_b_id: string; format: string }>(
  "select * from public.matches where tournament_id = $1 and phase = 'groups' and not is_bye order by created_at", [t]);
for (const [i, m] of groupMatches.entries()) await play(m, i);

const seeds = await sql<{ team_id: string }>(
  "select team_id from public.standings where tournament_id = $1 and rank <= 2 order by rank, points desc, round_diff desc", [t]);
await ok(admin.db, "admin_create_bracket", { p_tournament: t, p_seeds: seeds.map((s) => s.team_id) });

// Quarts : un joué, un confirmé à une date future (proposition acceptée), un en attente de proposition.
const qf = await sql<{ id: string; team_a_id: string; team_b_id: string; format: string }>(
  `select m.* from public.matches m join public.bracket_slots s on s.match_id = m.id join public.tournament_rounds r on r.id = s.round_id
   where m.tournament_id = $1 and r.number = 1 and not m.is_bye and m.team_a_id is not null and m.team_b_id is not null order by s.position`, [t]);
if (qf[0]) await play(qf[0], 3);
if (qf[1]) {
  const p = await ok<string>(captains.get(qf[1].team_a_id)!.db, "propose_slot", { p_match: qf[1].id, p_slot_local: local(2, 20), p_message: "Mardi soir ?" });
  await ok(captains.get(qf[1].team_b_id)!.db, "respond_proposal", { p_proposal: p, p_accept: true });
}
await closeSql();
console.log("Démonstration prête : admin@demo.test / MotDePasse-123");
