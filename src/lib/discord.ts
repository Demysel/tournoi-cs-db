// Appels à l'API Discord avec le jeton du robot (variable DISCORD_BOT_TOKEN, jamais envoyée au navigateur).
// Documentation : https://docs.discord.com/developers (salons, rôles, membres, webhooks, OAuth2, interactions).
export const discordToken = () => process.env.DISCORD_BOT_TOKEN || null;
export const discordApi = () => process.env.DISCORD_API_URL || "https://discord.com/api/v10";

export class DiscordError extends Error {
  constructor(public status: number, body: string) { super(`Discord ${status} : ${body.slice(0, 200)}`); }
}

export type Api = <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;

/** Appel avec le jeton du robot ; limite de débit : jusqu'à 3 nouvelles tentatives après le délai demandé (10 s au plus). */
export const discord: Api = async <T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(discordApi() + path, {
      method: init.method ?? "GET", cache: "no-store",
      headers: { Authorization: `Bot ${discordToken()}`, "User-Agent": "DiscordBot (https://tournoi-cs2.onrender.com, 1.0)", "Content-Type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    if (res.status === 429 && attempt < 3) {
      const wait = Math.min(Number((await res.json().catch(() => ({}))).retry_after) || 1, 10);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (!res.ok) throw new DiscordError(res.status, await res.text());
    return (res.status === 204 ? undefined : await res.json()) as T;
  }
};

/** Identifiant de l'application et clé publique de vérification des interactions (gardés en mémoire). */
let app: Promise<{ id: string; verify_key: string }> | null = null;
export const discordApp = () => (app ??= discord<{ id: string; verify_key: string }>("/applications/@me").catch((e) => { app = null; throw e; }));

// Permissions (https://docs.discord.com/developers/topics/permissions).
export const P = {
  INVITE: 1, MANAGE_CHANNELS: 1 << 4, VIEW: 1 << 10, SEND: 1 << 11, EMBED: 1 << 14, ATTACH: 1 << 15, HISTORY: 1 << 16,
  CONNECT: 1 << 20, SPEAK: 1 << 21, MANAGE_NICKNAMES: 1 << 27, MANAGE_ROLES: 1 << 28, MANAGE_WEBHOOKS: 1 << 29,
  // Fils publics, privés, messages dans les fils (bits 35, 36, 38) : au-delà de 32 bits, à additionner, jamais « | ».
  THREADS: 2 ** 35 + 2 ** 36 + 2 ** 38,
} as const;
export const VIEW = P.VIEW, SEND = P.SEND, MANAGE_WEBHOOKS = P.MANAGE_WEBHOOKS;
// Demandées à l'invitation du robot : tout ce que le site crée et règle, rien de plus (pas d'administrateur).
export const INVITE_PERMISSIONS = Object.values(P).reduce((a, b) => a + b, 0);
