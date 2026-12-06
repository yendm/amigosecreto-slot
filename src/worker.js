import { DurableObject } from "cloudflare:workers";

/* ---------- utilidades ---------- */
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
const fail = (error, status = 400) => json({ error }, status);

function safeEqual(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
function randInt(n) { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; }
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = randInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function derange(names) { // nadie se regala a sí mismo
  let r; do { r = shuffle(names); } while (r.some((x, i) => x === names[i]));
  return r;
}

/* ---------- Worker principal ---------- */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const stub = env.RAFFLE.get(env.RAFFLE.idFromName("main"));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

/* ---------- Objeto Durable: guarda el sorteo y aplica las reglas ---------- */
export class Raffle extends DurableObject {
  async load() { return (await this.ctx.storage.get("raffle")) || null; }
  async save(r) { await this.ctx.storage.put("raffle", r); }

  async checkHost(request) {
    const expected = String(this.env.HOST_CODE || "");
    if (!expected) return { err: fail("El código del anfitrión no está configurado en el servidor (variable HOST_CODE).", 500) };
    const now = Date.now();
    const sec = (await this.ctx.storage.get("hostSec")) || { fails: 0, lockUntil: 0 };
    if (sec.lockUntil > now) return { err: fail("Demasiados intentos. Espera unos minutos.", 429) };
    const code = request.headers.get("X-Host-Code") || "";
    if (safeEqual(code, expected)) {
      if (sec.fails) await this.ctx.storage.put("hostSec", { fails: 0, lockUntil: 0 });
      return { ok: true };
    }
    sec.fails++;
    if (sec.fails >= 8) { sec.lockUntil = now + 10 * 60 * 1000; sec.fails = 0; }
    await this.ctx.storage.put("hostSec", sec);
    return { err: fail("Código incorrecto.", 401) };
  }

  async checkPlayer(raffle, id, code) {
    const p = raffle.players.find(x => x.id === id);
    if (!p) return { err: fail("Participante no encontrado.", 404) };
    const now = Date.now();
    if (p.lockUntil && p.lockUntil > now) return { err: fail("Demasiados intentos. Espera unos minutos.", 429) };
    if (!safeEqual(code || "", p.code)) {
      p.fails = (p.fails || 0) + 1;
      if (p.fails >= 5) { p.lockUntil = now + 5 * 60 * 1000; p.fails = 0; }
      await this.save(raffle);
      return { err: fail("Código incorrecto.", 401) };
    }
    if (p.fails || p.lockUntil) { p.fails = 0; p.lockUntil = 0; await this.save(raffle); }
    return { p };
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    const method = request.method;
    try {
      /* ===== público ===== */
      if (path === "/api/state" && method === "GET") {
        const r = await this.load();
        if (!r) return json({ exists: false });
        return json({ exists: true, name: r.name, winPlay: r.winPlay,
          players: r.players.map(p => ({ id: p.id, name: p.name, won: p.won })) });
      }

      const body = method === "POST" ? await request.json().catch(() => ({})) : {};

      /* ===== participante ===== */
      if (path === "/api/player/login" && method === "POST") {
        const r = await this.load(); if (!r) return fail("No hay sorteo activo.", 404);
        const { p, err } = await this.checkPlayer(r, body.id, body.code); if (err) return err;
        return json({ ok: true, name: p.name, plays: p.plays, won: p.won, winPlay: r.winPlay,
          receiver: p.won ? p.receiver : undefined });
      }
      if (path === "/api/player/spin" && method === "POST") {
        const r = await this.load(); if (!r) return fail("No hay sorteo activo.", 404);
        const { p, err } = await this.checkPlayer(r, body.id, body.code); if (err) return err;
        if (p.won) return json({ win: true, already: true, plays: p.plays, receiver: p.receiver });
        p.plays++;
        const win = p.plays >= r.winPlay;
        if (win) p.won = true;
        await this.save(r);
        return json({ win, plays: p.plays, winPlay: r.winPlay, receiver: win ? p.receiver : undefined });
      }

      /* ===== anfitrión ===== */
      if (path.startsWith("/api/host/")) {
        const auth = await this.checkHost(request); if (auth.err) return auth.err;
        const r = await this.load();

        if (path === "/api/host/raffle" && method === "GET") {
          if (!r) return json({ exists: false });
          return json({ exists: true, name: r.name, winPlay: r.winPlay, createdAt: r.createdAt,
            players: r.players.map(({ id, name, code, receiver, plays, won }) => ({ id, name, code, receiver, plays, won })) });
        }

        if (path === "/api/host/create" && method === "POST") {
          if (r) return fail("Ya existe un sorteo. Elimínalo primero.", 409);
          const names = (Array.isArray(body.names) ? body.names : []).map(n => String(n).trim().slice(0, 24)).filter(Boolean);
          if (names.length < 5) return fail("Se necesitan mínimo 5 participantes.");
          if (names.length > 60) return fail("Máximo 60 participantes.");
          if (new Set(names.map(n => n.toLowerCase())).size !== names.length) return fail("Hay nombres repetidos.");
          const receivers = derange(names);
          const used = new Set();
          const players = names.map((name, i) => {
            let code; do { code = String(1000 + randInt(9000)); } while (used.has(code)); used.add(code);
            return { id: crypto.randomUUID().slice(0, 8), name, code, receiver: receivers[i], plays: 0, won: false, fails: 0, lockUntil: 0 };
          });
          await this.save({ name: String(body.name || "").trim().slice(0, 40) || "Amigo Secreto", winPlay: 5, createdAt: Date.now(), players });
          return json({ ok: true });
        }

        if (!r) return fail("No hay sorteo activo.", 404);

        if (path === "/api/host/assign" && method === "POST") {
          const map = body.receivers || {};
          const names = r.players.map(p => p.name);
          const chosen = r.players.map(p => map[p.id]);
          if (chosen.some(c => !names.includes(c))) return fail("Asignación inválida.");
          if (new Set(chosen).size !== chosen.length) return fail("Hay amigos secretos repetidos.");
          if (chosen.some((c, i) => c === r.players[i].name)) return fail("Alguien está asignado a sí mismo.");
          r.players.forEach((p, i) => { p.receiver = chosen[i]; });
          await this.save(r);
          return json({ ok: true });
        }

        if (path === "/api/host/reset-player" && method === "POST") {
          const p = r.players.find(x => x.id === body.id);
          if (!p) return fail("Participante no encontrado.", 404);
          p.plays = 0; p.won = false; p.fails = 0; p.lockUntil = 0;
          await this.save(r);
          return json({ ok: true });
        }

        if (path === "/api/host/delete" && method === "POST") {
          await this.ctx.storage.delete("raffle");
          return json({ ok: true });
        }
      }
      return fail("No encontrado.", 404);
    } catch (e) {
      console.error(e);
      return fail("Error del servidor.", 500);
    }
  }
}
