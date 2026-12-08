// Interactions Discord (boutons du robot) : signature Ed25519 vérifiée à chaque requête, puis tickets d'aide.
// « Ouvrir un ticket » : salon privé (le membre et l'organisation) dans la catégorie Tickets, un seul ouvert par membre.
// « Fermer le ticket » : tous ses messages sont recopiés dans un fil du salon #archives-tickets (organisation seulement),
// puis le salon est supprimé ; si l'archivage échoue, le salon est gardé. Docs : interactions/receiving-and-responding,
// components/reference, resources/message (Get Channel Messages), resources/channel (Start Thread without Message).
import { createPublicKey, verify } from "node:crypto";
import { type Api, DiscordError, P } from "@/lib/discord";
import { chunks, slug } from "@/lib/discord-sync";

/** Vrai si la requête vient bien de Discord (clé publique de l'application, en hexadécimal). */
export function verifyInteraction(body: string, signature: string | null, timestamp: string | null, publicKeyHex: string): boolean {
  if (!signature || !timestamp || !/^[0-9a-f]{128}$/i.test(signature) || !/^[0-9a-f]{64}$/i.test(publicKeyHex)) return false;
  const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKeyHex, "hex")]), format: "der", type: "spki" });
  return verify(null, Buffer.from(timestamp + body), key, Buffer.from(signature, "hex"));
}

type Interaction = { type: number; guild_id?: string; channel_id?: string; data?: { custom_id?: string };
  member?: { user: { id: string; username: string }; roles: string[] } };
type Info = { guild: string | null; tickets: string | null; orga: string | null; archives?: string | null };
type Channel = { id: string; name?: string; parent_id?: string | null; topic?: string | null };
type Msg = { id: string; content?: string; timestamp?: string; author?: { username?: string }; attachments?: { filename: string; url: string }[] };
// Sans « Message Content Intent » (portail Discord, onglet Bot), Discord renvoie les messages vides : rien à archiver.
const MESSAGE_CONTENT = (1 << 18) | (1 << 19);
const EPHEMERAL = 1 << 6;
const reply = (content: string) => ({ type: 4, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });

/** Réponse à envoyer à Discord, et travail à faire juste après (suppression d'un salon fermé). */
export async function handleInteraction(i: Interaction, api: Api, info: Info): Promise<{ response: unknown; after?: () => Promise<void> }> {
  if (i.type === 1) return { response: { type: 1 } }; // PING
  if (i.type !== 3 || !i.member) return { response: reply("Action inconnue.") };
  if (!info.guild || i.guild_id !== info.guild || !info.tickets || !info.orga) return { response: reply("Les tickets ne sont pas encore prêts : prévenez l'organisation.") };
  const user = i.member.user;
  const tag = `ticket:${user.id}`;

  if (i.data?.custom_id === "ticket:ouvrir") {
    const channels = await api<Channel[]>(`/guilds/${info.guild}/channels`);
    const open = channels.find((c) => c.parent_id === info.tickets && c.topic?.endsWith(tag));
    if (open) return { response: reply(`Vous avez déjà un ticket ouvert : <#${open.id}>`) };
    const me = await api<{ id: string }>("/users/@me");
    const all = P.VIEW | P.SEND | P.HISTORY | P.ATTACH | P.EMBED;
    const c = await api<Channel>(`/guilds/${info.guild}/channels`, { method: "POST", body: {
      name: `ticket-${slug(user.username)}`.slice(0, 90), type: 0, parent_id: info.tickets,
      topic: `Ticket de ${user.username} · ${tag}`,
      permission_overwrites: [
        { id: info.guild, type: 0, allow: "0", deny: String(P.VIEW) },
        { id: user.id, type: 1, allow: String(all), deny: "0" },
        { id: info.orga, type: 0, allow: String(all), deny: "0" },
        { id: me.id, type: 1, allow: String(all), deny: "0" },
      ] } });
    await api(`/channels/${c.id}/messages`, { method: "POST", body: {
      content: `<@${user.id}>, décrivez votre demande : l'<@&${info.orga}> vous répond ici. Ce salon n'est visible que de vous et de l'organisation.`,
      allowed_mentions: { users: [user.id], roles: [info.orga] },
      components: [{ type: 1, components: [{ type: 2, style: 4, label: "Fermer le ticket", custom_id: "ticket:fermer", emoji: { name: "🔒" } }] }],
    } });
    return { response: reply(`Ticket ouvert : <#${c.id}>`) };
  }

  if (i.data?.custom_id === "ticket:fermer") {
    const c = await api<Channel>(`/channels/${i.channel_id}`).catch((e) => { if (e instanceof DiscordError && e.status === 404) return null; throw e; });
    if (!c || c.parent_id !== info.tickets || !c.topic?.includes("ticket:")) return { response: reply("Ce salon n'est pas un ticket.") };
    if (!c.topic.endsWith(tag) && !i.member.roles.includes(info.orga)) return { response: reply("Seuls l'auteur du ticket et l'organisation peuvent le fermer.") };
    if (!info.archives) return { response: reply("L'archivage des tickets n'est pas encore prêt (synchronisation Discord à lancer depuis le site) : le ticket reste ouvert.") };
    const app = await api<{ flags?: number }>("/applications/@me");
    if (!((app.flags ?? 0) & MESSAGE_CONTENT)) return { response: reply("Fermeture impossible pour l'instant : Discord ne laisse pas encore le robot relire les messages à archiver (« Message Content Intent » à activer par l'organisation). Le ticket reste ouvert.") };
    const archives = info.archives;
    return { response: { type: 4, data: { content: `🔒 Ticket fermé par ${user.username} : archivé pour l'organisation, puis supprimé.`, allowed_mentions: { parse: [] } } },
      after: async () => {
        try { await archiveTicket(api, c, archives, user.username); } catch {
          await api(`/channels/${c.id}/messages`, { method: "POST", body: { content: "⚠️ Archivage impossible : le ticket est gardé. Réessayez « Fermer le ticket » ou prévenez l'organisation.", allowed_mentions: { parse: [] } } }).catch(() => {});
          return;
        }
        await api(`/channels/${c.id}`, { method: "DELETE" });
      } };
  }
  return { response: reply("Action inconnue.") };
}

const when = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" });

/** Recopie tout le ticket, du plus ancien au plus récent, dans un nouveau fil du salon d'archives. */
async function archiveTicket(api: Api, c: Channel, archives: string, closedBy: string) {
  const all: Msg[] = [];
  let before = "";
  for (let page = 0; page < 20; page++) { // shortcut: 2 000 messages au plus par ticket, au-delà les plus anciens ne sont pas recopiés
    const batch = await api<Msg[]>(`/channels/${c.id}/messages?limit=100${before ? `&before=${before}` : ""}`);
    all.push(...batch);
    if (batch.length < 100) break;
    before = batch[batch.length - 1].id;
  }
  all.reverse();
  const author = c.topic?.match(/^Ticket de (.+) · ticket:/)?.[1] ?? "?";
  const now = new Date().toISOString();
  const thread = await api<{ id: string }>(`/channels/${archives}/threads`, { method: "POST", body: {
    name: `${c.name ?? "ticket"} · ${new Date(now).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}`.slice(0, 100), type: 11, auto_archive_duration: 10080 } });
  const text = [`🎫 **Ticket de ${author}** · fermé par ${closedBy} le ${when(now)} · ${all.length} message(s)`,
    ...all.map((m) => [`**${m.author?.username ?? "?"}** · ${m.timestamp ? when(m.timestamp) : ""}`, m.content?.trim() ?? "",
      ...(m.attachments ?? []).map((a) => `📎 ${a.filename} : <${a.url}>`)].filter(Boolean).join("\n"))].join("\n\n");
  // shortcut: les pièces jointes restent des liens Discord (le salon supprimé, elles finissent par expirer) ; les recopier dans le fil si besoin.
  for (const content of chunks(text)) await api(`/channels/${thread.id}/messages`, { method: "POST", body: { content, allowed_mentions: { parse: [] } } });
}
