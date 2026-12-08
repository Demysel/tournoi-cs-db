// Appels à l'API Discord avec le jeton du robot (variable DISCORD_BOT_TOKEN, jamais envoyée au navigateur).
// Documentation : https://docs.discord.com/developers (Create Guild Channel, Create Webhook, Get Current User Guilds).
export const discordToken = () => process.env.DISCORD_BOT_TOKEN || null;
const API = () => process.env.DISCORD_API_URL || "https://discord.com/api/v10";

export class DiscordError extends Error {
  constructor(public status: number, body: string) { super(`Discord ${status} : ${body.slice(0, 200)}`); }
}

export async function discord<T>(path: string, init: { method?: string; body?: unknown } = {}, retry = true): Promise<T> {
  const res = await fetch(API() + path, {
    method: init.method ?? "GET", cache: "no-store",
    headers: { Authorization: `Bot ${discordToken()}`, "User-Agent": "DiscordBot (https://tournoi-cs2.onrender.com, 1.0)", "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.status === 429 && retry) { // limite de débit : une seule nouvelle tentative après le délai demandé (5 s au plus)
    const wait = Math.min(Number((await res.json().catch(() => ({}))).retry_after) || 1, 5);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return discord<T>(path, init, false);
  }
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return (await res.json()) as T;
}

// Permissions demandées à l'invitation : gérer les salons, voir, écrire, gérer les webhooks.
export const VIEW = 1 << 10, SEND = 1 << 11, MANAGE_CHANNELS = 1 << 4, MANAGE_WEBHOOKS = 1 << 29;
export const INVITE_PERMISSIONS = MANAGE_CHANNELS + VIEW + SEND + MANAGE_WEBHOOKS;
