// Faux Discord en mémoire, pour les tests seulement (unitaires et Playwright) : un serveur, ses rôles, salons,
// membres, messages et webhooks, avec les routes de l'API utilisées par le site. Aucun appel réel.
import { createServer, type Server } from "node:http";
import { type Api, DiscordError, INVITE_PERMISSIONS } from "@/lib/discord";

type Obj = Record<string, unknown> & { id: string };
export class FakeDiscord {
  guild = "900000000000000001";
  bot = "800000000000000001";
  app = "700000000000000001";
  verifyKey = "0".repeat(64);
  owner: string | null = null; // propriétaire du serveur : Discord refuse au robot de changer son pseudo
  appFlags = (1 << 19) | (1 << 15); // « Message Content Intent » (sinon messages relus vides) et « Server Members Intent »
  interactionsUrl: string | null = null;
  roles: Obj[] = [{ id: this.guild, name: "@everyone", permissions: "0" }, { id: "600000000000000001", name: "Tournoi CS2", permissions: String(INVITE_PERMISSIONS), managed: true }];
  channels: Obj[] = [];
  members = new Map<string, { roles: string[]; nick: string | null }>([[this.bot, { roles: ["600000000000000001"], nick: null }]]);
  joined = new Map<string, string>(); // date d'arrivée des membres (liste des membres)
  messages = new Map<string, Obj[]>();
  webhooks = new Map<string, Obj[]>();
  originals = new Map<string, Record<string, unknown>>(); // réponses aux boutons, par jeton d'interaction
  calls: { method: string; path: string; body: unknown }[] = [];
  private next = 1000;
  id = () => String(BigInt("500000000000000000") + BigInt(this.next++));

  handle(method: string, fullPath: string, body: Record<string, unknown> | null): { status: number; body?: unknown } {
    this.calls.push({ method, path: fullPath, body });
    const [path, qs] = fullPath.split("?");
    const query = new URLSearchParams(qs ?? "");
    const ok = (b?: unknown, status = 200) => ({ status: b === undefined ? 204 : status, body: b });
    const nf = { status: 404, body: { message: "Unknown" } };
    const g = this.guild;
    let m: RegExpMatchArray | null;
    if (path === "/users/@me") return ok({ id: this.bot, bot: true });
    if (path === "/applications/@me") {
      if (method === "PATCH") this.interactionsUrl = String(body?.interactions_endpoint_url ?? "");
      return ok({ id: this.app, verify_key: this.verifyKey, interactions_endpoint_url: this.interactionsUrl, flags: this.appFlags });
    }
    if (path === "/users/@me/guilds") return ok([{ id: g, name: "Serveur essai" }]);
    if (path === "/oauth2/token") return ok({ access_token: "jeton-acces-essai", token_type: "Bearer" });
    if (path === `/guilds/${g}/roles`) {
      if (method === "GET") return ok(this.roles);
      const r = { id: this.id(), ...body } as Obj;
      this.roles.push(r);
      return ok(r);
    }
    if ((m = path.match(/^\/guilds\/\d+\/roles\/(\d+)$/))) {
      const r = this.roles.find((x) => x.id === m![1]);
      if (!r) return nf;
      if (method === "DELETE") {
        this.roles = this.roles.filter((x) => x !== r);
        for (const mb of this.members.values()) mb.roles = mb.roles.filter((x) => x !== r.id);
        return ok();
      }
      Object.assign(r, body);
      return ok(r);
    }
    if (path === `/guilds/${g}/channels`) {
      if (method === "GET") return ok(this.channels);
      if (method === "PATCH") {
        for (const p of body as unknown as { id: string; position: number }[]) { const c = this.channels.find((x) => x.id === p.id); if (c) c.position = p.position; }
        return ok();
      }
      const c = { id: this.id(), parent_id: null, permission_overwrites: [], position: this.channels.length, ...body } as Obj;
      this.channels.push(c);
      return ok(c);
    }
    if ((m = path.match(/^\/channels\/(\d+)$/))) {
      const c = this.channels.find((x) => x.id === m![1]);
      if (!c) return nf;
      if (method === "DELETE") { this.channels = this.channels.filter((x) => x !== c); return ok(c); }
      if (method === "PATCH") Object.assign(c, body);
      return ok(c);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/threads$/))) {
      if (!this.channels.some((x) => x.id === m![1])) return nf;
      const t = { id: this.id(), parent_id: m[1], permission_overwrites: [], ...body } as Obj;
      this.channels.push(t);
      return ok(t, 201);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/webhooks$/))) {
      if (!this.channels.some((x) => x.id === m![1])) return nf;
      const list = this.webhooks.get(m[1]) ?? [];
      if (method === "GET") return ok(list);
      const w = { id: this.id(), name: body?.name, token: `jeton${this.next}` } as Obj;
      this.webhooks.set(m[1], [...list, w]);
      return ok(w);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages(?:\/(\d+))?$/))) {
      if (!this.channels.some((x) => x.id === m![1])) return nf;
      const list = this.messages.get(m[1]) ?? [];
      if (!m[2] && method === "GET") { // du plus récent au plus ancien, comme Discord
        const before = query.get("before");
        return ok(list.filter((x) => !before || BigInt(x.id) < BigInt(before)).reverse().slice(0, Number(query.get("limit") ?? 50))
          .map((x) => (this.appFlags & ((1 << 18) | (1 << 19)) ? x : { ...x, content: "" })));
      }
      if (!m[2]) {
        const msg = { id: this.id(), author: { id: this.bot, username: "Tournoi CS2" }, timestamp: new Date().toISOString(), ...body } as Obj;
        this.messages.set(m[1], [...list, msg]);
        return ok(msg);
      }
      const msg = list.find((x) => x.id === m![2]);
      if (!msg) return nf;
      if (method === "DELETE") { this.messages.set(m[1], list.filter((x) => x !== msg)); return ok(); }
      if (method === "PATCH") Object.assign(msg, body);
      return ok(msg);
    }
    if ((m = path.match(/^\/webhooks\/(\d+)\/([^/]+)\/messages\/@original$/)) && method === "PATCH") {
      if (m[1] !== this.app) return nf;
      this.originals.set(m[2], body ?? {});
      return ok({ id: this.id(), ...body });
    }
    if (path === `/guilds/${g}/members` && method === "GET") {
      if (!(this.appFlags & ((1 << 14) | (1 << 15)))) return { status: 403, body: { message: "Missing Access", code: 50001 } };
      const after = BigInt(query.get("after") ?? "0"), limit = Number(query.get("limit") ?? 1);
      return ok([...this.members.entries()].filter(([id]) => BigInt(id) > after).sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1)).slice(0, limit)
        .map(([id, mb]) => ({ user: { id, ...(id === this.bot ? { bot: true } : {}) }, joined_at: this.joined.get(id) ?? "2026-01-01T00:00:00.000000+00:00", ...mb })));
    }
    if ((m = path.match(/^\/guilds\/\d+\/members\/(\d+)$/))) {
      let mb = this.members.get(m[1]);
      if (method === "PUT") {
        if (mb) return ok();
        mb = { roles: (body?.roles as string[]) ?? [], nick: (body?.nick as string) ?? null };
        this.members.set(m[1], mb);
        return ok({ user: { id: m[1] }, ...mb }, 201);
      }
      if (!mb) return nf;
      if (method === "PATCH" && m[1] === this.owner && body && "nick" in body) return { status: 403, body: { message: "Missing Permissions", code: 50013 } };
      if (method === "PATCH") Object.assign(mb, body);
      return ok({ user: { id: m[1] }, ...mb });
    }
    return nf;
  }

  /** Adaptateur pour syncDiscord / handleInteraction : mêmes erreurs que le vrai client. */
  api: Api = async <T,>(path: string, init: { method?: string; body?: unknown } = {}) => {
    const r = this.handle(init.method ?? "GET", path, structuredClone((init.body ?? null) as Record<string, unknown> | null));
    if (r.status >= 400) throw new DiscordError(r.status, JSON.stringify(r.body));
    return structuredClone(r.body) as T;
  };

  /** Serveur HTTP local (préfixe /api/v10) pour les tests Playwright. */
  listen(port: number): Promise<Server> {
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const path = req.url!.replace("/api/v10", ""); // requête gardée : handle la lit
        let body: Record<string, unknown> | null = null;
        try { body = raw ? JSON.parse(raw) : null; } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
        const r = this.handle(req.method!, path, body);
        res.writeHead(r.status, { "Content-Type": "application/json" });
        res.end(r.body === undefined ? "" : JSON.stringify(r.body));
      });
    });
    return new Promise((ok) => server.listen(port, () => ok(server)));
  }
}
