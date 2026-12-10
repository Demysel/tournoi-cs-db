// Synchronisation du serveur Discord avec le site : la base décrit l'état voulu (discord_sync_state), ce module
// l'applique avec le robot. Idempotent : un objet déjà créé (clé → identifiant gardé par la base) n'est jamais recréé,
// seulement corrigé (nom, catégorie, permissions du site) ; ce que l'organisation ajoute à la main est conservé.
import { type Api, DiscordError, P } from "@/lib/discord";

export type Member = { p: string; d: string; nick: string; orga: boolean; captain: boolean; teams: string[]; agency?: string | null };
export type SyncState = {
  guild: string; site_url: string | null; dirty: string | null; edition: string | null;
  teams: { id: string; name: string }[]; agencies?: { id: string; name: string }[]; members: Member[]; gone: { p: string; d: string }[];
  objects: Record<string, { id: string; data?: Record<string, unknown> }>;
  rules: { version: string; sections: { title?: string; body?: string }[] } | null;
};
type Overwrite = { id: string; type: number; allow: string; deny: string };
type Channel = { id: string; name: string; type: number; parent_id?: string | null; position?: number; permission_overwrites?: Overwrite[] };
type Role = { id: string; name: string };
type GuildMember = { roles: string[]; nick?: string | null };

const AGENCY_COLORS = [0xe67e22, 0x9b59b6, 0x2ecc71, 0xe91e63, 0xf1c40f, 0x00bcd4, 0x8bc34a, 0xff7043, 0x7e57c2, 0x26a69a];
export const TEAMS_PER_CATEGORY = 25; // 2 salons par équipe, 50 salons au plus par catégorie
const TEXT = 0, VOICE = 2, CATEGORY = 4;
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
/** Nom de salon texte tel que Discord le garde : minuscules, tirets, sans ponctuation. */
export const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 90) || "equipe";
const hash = (s: string) => { let h = 0; for (const c of s) h = (Math.imul(h, 31) + c.codePointAt(0)!) | 0; return String(h); };
const missing = (e: unknown) => e instanceof DiscordError && e.status === 404;

export async function syncDiscord(s: SyncState, api: Api) {
  const g = s.guild;
  const objects: SyncState["objects"] = { ...s.objects };
  const errors: string[] = [];
  const synced: { p: string; d: string }[] = [];
  let membersDone = false; // sinon la liste des joueurs synchronisés n'est pas remplacée (rôles à retirer gardés en mémoire)
  try {
    const me = await api<{ id: string }>("/users/@me");
    const roles = await api<Role[]>(`/guilds/${g}/roles`);
    const channels = await api<Channel[]>(`/guilds/${g}/channels`);
    const activeTeams = new Set(s.teams.map((t) => t.id));

    // 1. Rôles (créés sous celui du robot, qui peut donc les attribuer).
    const role = async (key: string, name: string, color: number, hoist: boolean, mentionable = true) => {
      const found = roles.find((r) => r.id === objects[key]?.id);
      if (found) { if (found.name !== name) await api(`/guilds/${g}/roles/${found.id}`, { method: "PATCH", body: { name } }); }
      else {
        const r = await api<Role>(`/guilds/${g}/roles`, { method: "POST", body: { name, colors: { primary_color: color }, hoist, mentionable, permissions: "0" } });
        roles.push(r);
        objects[key] = { id: r.id };
      }
      return objects[key].id;
    };
    const orga = await role("role:orga", "Organisation", 0xec0016, true);
    const caster = await role("role:caster", "Caster", 0x9b59b6, true);
    await role("role:capitaine", "Capitaine", 0xffb020, false);
    await role("role:joueur", "Joueur", 0x3498db, false);
    const teamRole: Record<string, string> = {};
    for (const t of s.teams) teamRole[t.id] = await role(`role:team:${t.id}`, t.name, 0x1abc9c, true);
    for (const key of Object.keys(objects).filter((k) => k.startsWith("role:team:") && !activeTeams.has(k.slice(10)))) {
      await api(`/guilds/${g}/roles/${objects[key].id}`, { method: "DELETE" }).catch((e) => { if (!missing(e)) throw e; });
      delete objects[key];
    }
    // Agences (rivalité) : rôle de l'agence propre de chaque joueur, non regroupé (titres par équipe) ni mentionnable.
    const agencies = s.agencies ?? [];
    const agencyRole: Record<string, string> = {};
    for (const a of agencies) agencyRole[a.id] = await role(`role:agency:${a.id}`, a.name, AGENCY_COLORS[Math.abs(Number(hash(a.id))) % AGENCY_COLORS.length], false, false);
    for (const key of Object.keys(objects).filter((k) => k.startsWith("role:agency:") && !agencyRole[k.slice(12)])) {
      await api(`/guilds/${g}/roles/${objects[key].id}`, { method: "DELETE" }).catch((e) => { if (!missing(e)) throw e; });
      delete objects[key];
    }

    // 2. Salons : permissions voulues fusionnées avec celles déjà posées (rien d'ajouté à la main n'est retiré).
    const ow = (id: string, allow: number, deny = 0, type = 0): Overwrite => ({ id, type, allow: String(allow), deny: String(deny) });
    const bot = ow(me.id, P.VIEW | P.SEND | P.EMBED | P.HISTORY | P.CONNECT | P.MANAGE_WEBHOOKS, 0, 1);
    const readOnly = [ow(g, 0, P.SEND + P.THREADS), ow(orga, P.SEND), bot]; // ni message ni fil de discussion
    const hidden = (...allowed: string[]) => [ow(g, 0, P.VIEW), ...allowed.map((r) => ow(r, P.VIEW | P.SEND | P.HISTORY | P.CONNECT | P.SPEAK)), bot];
    const merge = (cur: Overwrite[] = [], want: Overwrite[]) => {
      const out = cur.filter((o) => !want.some((w) => w.id === o.id));
      return [...out, ...want];
    };
    const same = (a: Overwrite[] = [], b: Overwrite[]) => a.length === b.length && b.every((w) => a.some((o) => o.id === w.id && o.allow === w.allow && o.deny === w.deny));
    const channel = async (key: string, name: string, type: number, parent: string | null, perms: Overwrite[] | null, topic?: string) => {
      let c = channels.find((x) => x.id === objects[key]?.id)
        ?? channels.find((x) => x.type === type && norm(x.name) === norm(name) && !Object.values(objects).some((o) => o.id === x.id));
      if (!c) {
        c = await api<Channel>(`/guilds/${g}/channels`, { method: "POST", body: {
          name, type, ...(parent ? { parent_id: parent } : {}), ...(topic ? { topic } : {}), ...(perms ? { permission_overwrites: perms } : {}) } });
        channels.push(c);
      } else {
        const patch: Record<string, unknown> = {};
        if (c.name !== name) patch.name = name;
        if ((c.parent_id ?? null) !== parent && type !== CATEGORY) patch.parent_id = parent;
        if (perms) { const m = merge(c.permission_overwrites, perms); if (!same(c.permission_overwrites, m)) patch.permission_overwrites = m; }
        if (Object.keys(patch).length) Object.assign(c, await api<Channel>(`/channels/${c.id}`, { method: "PATCH", body: patch }));
      }
      objects[key] = { id: c.id, data: objects[key]?.data };
      return c.id;
    };

    const cats: string[] = [];
    const cat = async (key: string, name: string, perms: Overwrite[] | null = null) => { const id = await channel(key, name, CATEGORY, null, perms); cats.push(id); return id; };
    const accueil = await cat("cat:accueil", "📌 Accueil");
    const bienvenue = await channel("ch:bienvenue", "bienvenue", TEXT, accueil, readOnly, "Bienvenue : le site, lier son compte, les salons.");
    const reglement = await channel("ch:reglement", "règlement", TEXT, accueil, readOnly, "Le règlement en vigueur, repris du site.");
    const tournoi = await cat("cat:tournoi", "🏆 Tournoi CS2");
    await channel("ch:annonces", "annonces", TEXT, tournoi, readOnly, "Annonces et étapes du tournoi, publiées par le site.");
    await channel("ch:matchs", "matchs", TEXT, tournoi, readOnly, "Dates des matchs et début des rencontres, publiés par le site.");
    await channel("ch:resultats", "résultats", TEXT, tournoi, readOnly, "Résultats confirmés, publiés par le site.");
    const communaute = await cat("cat:communaute", "💬 Communauté");
    await channel("ch:general", "général", TEXT, communaute, null, "Discussion libre, dans le respect de chacun.");
    await channel("ch:recherche", "recherche-joueurs", TEXT, communaute, null, "Équipe incomplète, remplaçant disponible : c'est ici.");
    await channel("ch:clips", "clips-et-highlights", TEXT, communaute, null, "Vos meilleures actions du tournoi.");
    await channel("vc:salon1", "Salon 1", VOICE, communaute, null);
    await channel("vc:salon2", "Salon 2", VOICE, communaute, null);
    const diffusion = await cat("cat:diffusion", "🎙️ Diffusion");
    await channel("ch:stream", "stream", TEXT, diffusion, [...readOnly, ow(caster, P.SEND)], "Matchs diffusés et liens des streams (casters).");
    await channel("vc:cast", "Plateau cast", VOICE, diffusion, [ow(g, 0, P.CONNECT), ow(caster, P.CONNECT | P.SPEAK), ow(orga, P.CONNECT | P.SPEAK), bot]);
    const aideCat = await cat("cat:aide", "🛟 Aide");
    const aide = await channel("ch:aide", "aide", TEXT, aideCat, readOnly, "Une question ? Ouvrez un ticket privé avec l'organisation (bouton ci-dessous).");

    // Équipes : un salon texte et un vocal par équipe active, privés (rôle de l'équipe et organisation).
    const teams = [...s.teams].sort((a, b) => a.name.localeCompare(b.name, "fr"));
    const nCats = Math.max(1, Math.ceil(teams.length / TEAMS_PER_CATEGORY));
    const teamCats: string[] = [];
    for (let i = 1; i <= nCats; i++) teamCats.push(await cat(`cat:equipes:${i}`, i === 1 ? "👥 Équipes" : `👥 Équipes ${i}`, hidden(orga)));
    for (const [i, t] of teams.entries()) {
      const parent = teamCats[Math.floor(i / TEAMS_PER_CATEGORY)];
      const perms = [...hidden(orga), ow(teamRole[t.id], P.VIEW | P.SEND | P.HISTORY | P.CONNECT | P.SPEAK | P.ATTACH | P.EMBED)];
      const text = await channel(`team:${t.id}:text`, slug(t.name), TEXT, parent, perms, `Salon privé de l'équipe ${t.name} (et de l'organisation).`);
      await channel(`team:${t.id}:voice`, t.name, VOICE, parent, perms);
      // Webhook du salon : la base y publie les infos de match de l'équipe. Adresse envoyée une fois, jamais relue ensuite.
      // shortcut: un webhook supprimé à la main n'est pas recréé (envoi en erreur dans le journal), sauf si le salon change.
      const hook = `hook:team:${t.id}`;
      if (objects[hook]?.data?.c !== text) {
        const h = await api<{ id: string; token: string }>(`/channels/${text}/webhooks`, { method: "POST", body: { name: "Tournoi CS2" } });
        objects[hook] = { id: h.id, data: { c: text, url: `https://discord.com/api/webhooks/${h.id}/${h.token}` } };
      }
    }
    for (const key of Object.keys(objects).filter((k) => k.startsWith("hook:team:") && !activeTeams.has(k.slice(10)))) delete objects[key];
    const ticketsCat = await cat("cat:tickets", "🎫 Tickets", hidden(orga));
    await channel("ch:tickets-archives", "archives-tickets", TEXT, ticketsCat, hidden(orga), "Un fil par ticket fermé, avec tous ses messages (organisation seulement).");
    const organisation = await cat("cat:organisation", "🛡️ Organisation", hidden(orga));
    await channel("ch:organisation", "organisation", TEXT, organisation, hidden(orga), "Alertes de l'administration du site (privé).");
    await channel("vc:organisation", "Organisation", VOICE, organisation, hidden(orga));

    // Équipes qui ne jouent plus : texte archivé (organisation seulement), vocal supprimé.
    for (const key of Object.keys(objects).filter((k) => k.startsWith("team:") && !activeTeams.has(k.split(":")[1]))) {
      const id = objects[key].id, teamId = key.split(":")[1];
      delete objects[key];
      if (!channels.some((c) => c.id === id)) continue;
      if (key.endsWith(":voice")) { await api(`/channels/${id}`, { method: "DELETE" }).catch((e) => { if (!missing(e)) throw e; }); continue; }
      const archives = await cat("cat:archives", "🗄️ Archives", hidden(orga));
      await api(`/channels/${id}`, { method: "PATCH", body: { parent_id: archives, permission_overwrites: hidden(orga) } });
      objects[`archive:${teamId}`] = { id };
    }
    if (channels.some((c) => c.id === objects["cat:archives"]?.id)) cats.push(objects["cat:archives"].id);
    // Catégories d'équipes devenues inutiles (moins d'équipes) : supprimées si vides.
    for (const key of Object.keys(objects).filter((k) => k.startsWith("cat:equipes:") && Number(k.split(":")[2]) > nCats)) {
      const id = objects[key].id;
      if (!channels.some((c) => c.parent_id === id && Object.values(objects).some((o) => o.id === c.id))) {
        await api(`/channels/${id}`, { method: "DELETE" }).catch((e) => { if (!missing(e)) throw e; });
        delete objects[key];
      }
    }
    // Ordre des catégories, après les catégories ajoutées à la main par l'organisation.
    const order = cats.filter((id, i) => cats.indexOf(id) === i);
    const current = channels.filter((c) => c.type === CATEGORY && order.includes(c.id)).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((c) => c.id);
    if (current.join() !== order.filter((id) => current.includes(id)).join()) {
      const base = Math.max(0, ...channels.filter((c) => c.type === CATEGORY && !order.includes(c.id)).map((c) => (c.position ?? 0) + 1));
      await api(`/guilds/${g}/channels`, { method: "PATCH", body: order.map((id, i) => ({ id, position: base + i })) });
    }

    // 3. Messages du robot : modifiés s'ils changent, republiés s'ils ont été supprimés.
    const site = s.site_url ?? "";
    const message = async (key: string, chan: string, content: string, components?: unknown[]) => {
      const h = msgHash(content, components);
      const old = objects[key];
      const body = { content, allowed_mentions: { parse: [] }, ...(components ? { components } : {}) };
      if (old && old.data?.c === chan) {
        const exists = await api(`/channels/${chan}/messages/${old.id}`).then(() => true, (e) => { if (missing(e)) return false; throw e; });
        if (exists) {
          if (old.data?.h !== h) await api(`/channels/${chan}/messages/${old.id}`, { method: "PATCH", body });
          objects[key] = { id: old.id, data: { c: chan, h } };
          return;
        }
      }
      const m = await api<{ id: string }>(`/channels/${chan}/messages`, { method: "POST", body });
      objects[key] = { id: m.id, data: { c: chan, h } };
    };
    await message("msg:bienvenue", bienvenue, welcomeText(site, objects));

    // Règlement : une publication par section (2 000 caractères au plus par message), refaite à chaque nouvelle version.
    const version = s.rules?.version ?? "aucun";
    const prev = objects["msg:reglement"];
    const prevIds = (prev?.data?.ids as string[] | undefined) ?? [];
    let intact = prev?.data?.v === version && prev?.data?.c === reglement;
    if (intact) for (const id of prevIds) if (!(await api(`/channels/${reglement}/messages/${id}`).then(() => true, (e) => { if (missing(e)) return false; throw e; }))) intact = false;
    if (!intact) {
      for (const id of prevIds) await api(`/channels/${reglement}/messages/${id}`, { method: "DELETE" }).catch((e) => { if (!missing(e)) throw e; });
      const parts = s.rules
        ? [`# Règlement${s.edition ? ` — ${s.edition}` : ""}`, ...s.rules.sections.flatMap((x) => chunks(`## ${x.title ?? ""}\n${x.body ?? ""}`)),
          ...(site ? [`Version complète et à jour : <${site}/reglement>`] : [])]
        : [`Le règlement sera publié ici dès sa publication sur le site${site ? ` : <${site}/reglement>` : "."}`];
      const ids: string[] = [];
      for (const content of parts) ids.push((await api<{ id: string }>(`/channels/${reglement}/messages`, { method: "POST", body: { content, allowed_mentions: { parse: [] } } })).id);
      objects["msg:reglement"] = { id: ids[0], data: { c: reglement, v: version, ids } };
    }

    await message("msg:aide", aide, [
      `## Besoin d'aide ?`,
      `Une question, un problème d'équipe, de compte ou de match ? Ouvrez un **ticket** : un salon visible de vous et de l'organisation seulement.`,
      `Une fois la réponse obtenue, fermez-le avec le bouton « Fermer le ticket » : il est archivé pour l'organisation.`,
      `Pour contester un résultat, utilisez la page du match sur le site : c'est elle qui fait foi.`,
    ].join("\n"), [{ type: 1, components: [{ type: 2, style: 1, label: "Ouvrir un ticket", custom_id: "ticket:ouvrir", emoji: { name: "🎫" } }] }]);

    // 4. Joueurs liés : rôles du site (les autres rôles du membre sont gardés) et pseudo « Pseudo [Équipe] ».
    const managed = new Set(Object.entries(objects).filter(([k]) => k.startsWith("role:")).map(([, o]) => o.id));
    const fixed = { orga, capitaine: objects["role:capitaine"].id, joueur: objects["role:joueur"].id };
    const apply = async (d: string, wanted: string[], nick: string | null) => {
      const m = await api<GuildMember>(`/guilds/${g}/members/${d}`).catch((e) => { if (missing(e)) return null; throw e; });
      if (!m) return false; // pas (ou plus) sur le serveur
      const roles = [...new Set([...m.roles.filter((r) => !managed.has(r)), ...wanted])];
      const sameRoles = roles.length === m.roles.length && roles.every((r) => m.roles.includes(r));
      if (sameRoles && (m.nick ?? null) === nick) return true;
      await api(`/guilds/${g}/members/${d}`, { method: "PATCH", body: { roles, nick } }).catch(async (e) => {
        // Propriétaire du serveur ou rôle au-dessus du robot : pseudo impossible à changer, les rôles restent appliqués.
        if (!(e instanceof DiscordError && e.status === 403)) throw e;
        if (!sameRoles) await api(`/guilds/${g}/members/${d}`, { method: "PATCH", body: { roles } });
      });
      return true;
    };
    for (const m of s.members) {
      const wanted = [...(m.orga ? [fixed.orga] : []), ...(m.captain ? [fixed.capitaine] : []), ...(m.teams.length ? [fixed.joueur] : []),
        ...m.teams.map((t) => teamRole[t]).filter(Boolean), ...(m.agency && agencyRole[m.agency] ? [agencyRole[m.agency]] : [])];
      try { if (await apply(m.d, wanted, m.nick)) synced.push({ p: m.p, d: m.d }); }
      catch (e) { errors.push(`Joueur ${m.nick} : ${e instanceof Error ? e.message : e}`); synced.push({ p: m.p, d: m.d }); }
    }
    for (const x of s.gone) {
      try { await apply(x.d, [], null); } catch (e) { errors.push(`Compte délié : ${e instanceof Error ? e.message : e}`); synced.push(x); }
    }
    membersDone = true;
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  return { objects, members: membersDone ? synced : null, error: errors.length ? errors.join(" · ").slice(0, 500) : null };
}

const msgHash = (content: string, components?: unknown[]) => hash(content + JSON.stringify(components ?? []));

/** Message de #bienvenue : le tournoi, les 3 étapes (site, Steam, Discord) et les salons. */
function welcomeText(site: string, o: SyncState["objects"]) {
  const c = (key: string) => `<#${o[`ch:${key}`]?.id}>`;
  return [
    `# 👋 Bienvenue au tournoi CS2 inter-agences !`,
    `Entre collègues de toutes les agences, en 5 contre 5 : les poules d'abord, puis les playoffs jusqu'au titre.`,
    ``,
    `## ✅ Pour jouer, 3 étapes`,
    `**1. 🌐 Le site** : créez votre compte${site ? ` sur <${site}>` : " sur le site du tournoi"}.`,
    `**2. 🎮 Steam** : *Mon espace → Profil →* « Lier mon compte Steam ». Obligatoire pour s'inscrire et jouer.`,
    `**3. 💬 Discord** : même page, « Lier mon compte Discord ». Vous recevez le rôle de votre équipe, ses salons privés (texte et vocal) et votre pseudo du site.`,
    `Ensuite : dans *Mon espace → Mon équipe*, créez votre équipe ou rejoignez-la avec le code de votre capitaine.`,
    ``,
    `## 🗺️ Les salons`,
    `• ${c("annonces")}, ${c("matchs")}, ${c("resultats")} : publiés automatiquement par le site (résultats confirmés seulement).`,
    `• ${c("reglement")} : le règlement en vigueur.`,
    `• ${c("general")}, ${c("recherche")}, ${c("clips")} et les salons vocaux : la communauté.`,
    `• ${c("stream")} : les matchs diffusés.`,
    `• ${c("aide")} : une question ? Ouvrez un ticket privé avec l'organisation.`,
    ``,
    `🤝 Fair-play, respect et zéro triche : le règlement du tournoi s'applique aussi ici. Bon jeu !`,
  ].join("\n");
}

export type WelcomeState = { guild: string; site_url: string | null; since: string | null; objects: SyncState["objects"] };
type ListedMember = { user?: { id: string; bot?: boolean }; joined_at?: string | null };
export const WELCOME_MAX = 20; // personnes taguées par message (Discord en accepte 100)

/** Accueil des arrivants : le message de #bienvenue est republié tout en bas, avec en tête les nouveaux membres
 * tagués (une notification chacun). Un seul message dans le salon, jamais un par arrivée. Premier passage : repère
 * seulement l'heure, sans taguer les membres déjà là. Liste des membres : « Server Members Intent » requis. */
export async function welcomeNewcomers(s: WelcomeState, api: Api): Promise<{ since: string; message?: { id: string; data: Record<string, unknown> }; error?: string }> {
  const since = s.since ?? new Date().toISOString();
  const chan = s.objects["ch:bienvenue"]?.id;
  if (!s.since || !chan) return { since };
  const fresh: { id: string; at: string }[] = [];
  try {
    for (let after = "0"; ;) {
      const page = await api<ListedMember[]>(`/guilds/${s.guild}/members?limit=1000&after=${after}`);
      for (const m of page) if (m.user && !m.user.bot && m.joined_at && Date.parse(m.joined_at) > Date.parse(since)) fresh.push({ id: m.user.id, at: m.joined_at });
      if (page.length < 1000) break;
      after = page.at(-1)!.user!.id;
    }
  } catch (e) {
    const denied = e instanceof DiscordError && e.status === 403;
    return { since, error: denied ? "Discord refuse la liste des membres : activez « Server Members Intent » (portail Discord, onglet Bot)." : e instanceof Error ? e.message : String(e) };
  }
  if (!fresh.length) return { since };
  fresh.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const tagged = fresh.slice(-WELCOME_MAX).map((m) => m.id);
  const text = welcomeText(s.site_url ?? "", s.objects);
  const old = s.objects["msg:bienvenue"];
  try {
    const m = await api<{ id: string }>(`/channels/${chan}/messages`, { method: "POST", body: {
      content: `👋 Bienvenue ${tagged.map((id) => `<@${id}>`).join(" ")} !\n\n${text}`, allowed_mentions: { users: tagged } } });
    // shortcut: ancien message laissé en place si Discord refuse de le supprimer (rare), à effacer à la main.
    if (old?.id && old.data?.c === chan) await api(`/channels/${chan}/messages/${old.id}`, { method: "DELETE" }).catch(() => undefined);
    // Même empreinte que le message de la synchronisation : elle ne le réécrit pas (les noms tagués restent).
    return { since: fresh.at(-1)!.at, message: { id: m.id, data: { c: chan, h: msgHash(text) } } };
  } catch (e) {
    return { since, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Découpe un texte en messages de 2 000 caractères au plus, aux fins de ligne si possible. */
export function chunks(text: string, max = 1900): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
