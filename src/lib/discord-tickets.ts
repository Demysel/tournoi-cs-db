// Interactions Discord (boutons du robot) : signature Ed25519 vérifiée à chaque requête, puis tickets d'aide.
// « Ouvrir un ticket » : salon privé (le membre et l'organisation) dans la catégorie Tickets, un seul ouvert par membre.
// « Fermer le ticket » : le salon est supprimé. Docs : interactions/receiving-and-responding, components/reference.
import { createPublicKey, verify } from "node:crypto";
import { type Api, DiscordError, P } from "@/lib/discord";
import { slug } from "@/lib/discord-sync";

/** Vrai si la requête vient bien de Discord (clé publique de l'application, en hexadécimal). */
export function verifyInteraction(body: string, signature: string | null, timestamp: string | null, publicKeyHex: string): boolean {
  if (!signature || !timestamp || !/^[0-9a-f]{128}$/i.test(signature) || !/^[0-9a-f]{64}$/i.test(publicKeyHex)) return false;
  const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKeyHex, "hex")]), format: "der", type: "spki" });
  return verify(null, Buffer.from(timestamp + body), key, Buffer.from(signature, "hex"));
}

type Interaction = { type: number; guild_id?: string; channel_id?: string; data?: { custom_id?: string };
  member?: { user: { id: string; username: string }; roles: string[] } };
type Info = { guild: string | null; tickets: string | null; orga: string | null };
type Channel = { id: string; parent_id?: string | null; topic?: string | null };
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
    return { response: { type: 4, data: { content: `🔒 Ticket fermé par ${user.username} : le salon va être supprimé.`, allowed_mentions: { parse: [] } } },
      after: async () => { await new Promise((r) => setTimeout(r, 3000)); await api(`/channels/${c.id}`, { method: "DELETE" }); } };
  }
  return { response: reply("Action inconnue.") };
}
