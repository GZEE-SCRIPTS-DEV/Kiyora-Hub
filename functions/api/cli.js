// Kiyora Hub: API usada pelo kh.py (terminal / Termux).
// Autentica por token pessoal (kh_...) guardado só como hash no Firestore e grava nos
// repositórios do dono do token, com as mesmas regras do site (validadas aqui, no servidor).
// Cada alteração vira um commit (histórico) e cada uso vira um registro privado (log).
// Segredo necessário no Cloudflare Pages: FIREBASE_SA (JSON da conta de serviço).

const MAXF = 100, MAXC = 200000, SNAP = 50000, MAXPUSH = 25, MAXBODY = 4000000, WIN = 60000, MAXREQ = 60, MAXREPOS = 50, LOGDAYS = 30;
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const RE_TOKEN = /^kh_[a-f0-9]{48}$/, RE_NAME = /^[A-Za-z0-9._-]{1,60}$/;
const okPath = p => typeof p === "string" && /^[A-Za-z0-9._ -]+(\/[A-Za-z0-9._ -]+){0,5}$/.test(p) && p.length <= 200 && !p.split("/").some(s => s === "." || s === ".." || s !== s.trim());
const SECRET = /(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[A-Za-z0-9_-]{24,}|xox[bap]-[A-Za-z0-9-]{20,}|kh_[a-f0-9]{48})/;
// Arquivos que não são texto (imagens, PDF, zip...) ficam no Firestore em pedaços de 256 KB e são servidos por /f/<id>/<nome>.
// Limites (ajuste aqui): por arquivo e por conta. O plano gratuito do Firestore tem 1 GiB no total, dividido entre todos.
const CH = 262144, BIN_FILE_MAX = 10 * 1048576, BIN_USER_MAX = 50 * 1048576, PEND_MS = 3600000;
const RBLOCK = /\.(exe|msi|scr|dll|apk|com|vbs|bat|cmd)$/i;
const BMIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", m4a: "audio/mp4", flac: "audio/flac", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", pdf: "application/pdf", zip: "application/zip", gz: "application/gzip", tar: "application/x-tar", "7z": "application/x-7z-compressed", rar: "application/vnd.rar", ttf: "font/ttf", woff: "font/woff", woff2: "font/woff2" };
const binMime = p => BMIME[(p.split(".").pop() || "").toLowerCase()] || "application/octet-stream";
const blobFid = url => { const m = String(url || "").match(/\/f\/([a-f0-9]{24})\//); return m ? m[1] : "" };
const MIMES = { md: "text/markdown", json: "application/json", html: "text/html", css: "text/css", js: "text/javascript", ts: "text/typescript", py: "text/x-python", java: "text/x-java", sh: "text/x-shellscript", csv: "text/csv", xml: "application/xml", yml: "text/yaml", yaml: "text/yaml" };
const mime = p => MIMES[(p.split(".").pop() || "").toLowerCase()] || "text/plain";
const rid = (repo, path) => repo + "__" + path.replace(/\//g, "~");
const enc = new TextEncoder();
const S = v => ({ stringValue: String(v) }), I = v => ({ integerValue: String(Math.trunc(v)) }), B = v => ({ booleanValue: !!v });
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const un = f => { const o = {}; for (const k in f || {}) { const v = f[k]; o[k] = v.stringValue !== undefined ? v.stringValue : v.integerValue !== undefined ? Number(v.integerValue) : v.booleanValue !== undefined ? v.booleanValue : v.arrayValue ? (v.arrayValue.values || []).map(x => x.stringValue) : v.timestampValue !== undefined ? v.timestampValue : v.bytesValue !== undefined ? v.bytesValue : null } return o };
const eq = (f, v) => ({ fieldFilter: { field: { fieldPath: f }, op: "EQUAL", value: { stringValue: v } } });
const b64u = b => { let s = ""; const u = new Uint8Array(b); for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
const rnd = n => { const a = crypto.getRandomValues(new Uint8Array(n)); return [...a].map(x => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("") };
const rev = t => String(9999999999999 - t).padStart(13, "0");   // ids em ordem "mais novo primeiro"
const maskIp = ip => { ip = String(ip || ""); if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip.split(".").slice(0, 3).join(".") + ".0"; if (ip.includes(":")) return ip.split(":").slice(0, 3).join(":") + "::"; return "" };

// Lê a conta de serviço do Cloudflare. Aceita: JSON inteiro em FIREBASE_SA (também em base64, entre aspas, com aspas "curvas",
// com quebras de linha reais dentro da chave, ou até cortado/quebrado, desde que os 3 valores estejam no texto)
// OU campos separados FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL e FIREBASE_PRIVATE_KEY.
const SA_KEYS = ["project_id", "client_email", "private_key"];
function loadSA(env) {
  const e = env || {};
  const norm = v => String(v == null ? "" : v).replace(/^\uFEFF/, "").trim();
  // troca quebras de linha reais por \n dentro de textos entre aspas (o celular às vezes "desembrulha" a chave)
  const fixStrings = t => { let o = "", ins = false, esc = false; for (const ch of t) { if (ins) { if (esc) { o += ch; esc = false } else if (ch === "\\") { o += ch; esc = true } else if (ch === '"') { o += ch; ins = false } else if (ch === "\n") o += "\\n"; else if (ch === "\r") o += ""; else if (ch === "\t") o += "\\t"; else o += ch } else { o += ch; if (ch === '"') ins = true } } return o };
  const text = (() => {
    let t = norm(e.FIREBASE_SA); if (!t) return "";
    t = t.replace(/[\u201C\u201D]/g, '"');
    if (!t.startsWith("{") && !t.startsWith('"') && !t.includes("BEGIN") && /^[A-Za-z0-9+/=\s]+$/.test(t)) { try { t = norm(atob(t.replace(/\s+/g, ""))) } catch {} }
    if (t.startsWith('"') && t.endsWith('"')) { try { const u = JSON.parse(t); if (typeof u === "string") t = norm(u) } catch {} }
    return t;
  })();
  let got = {};
  if (text) {
    let o = null;
    for (const cand of [text, fixStrings(text)]) { try { const p = JSON.parse(cand); if (p && typeof p === "object") { o = p; break } } catch {} }
    if (o) for (const k of SA_KEYS) { if (typeof o[k] === "string" && o[k]) got[k] = o[k] }
    // JSON quebrado/cortado: procura cada valor no texto
    for (const k of ["project_id", "client_email"]) if (!got[k]) { const m = text.match(new RegExp('"?' + k + '"?\\s*[:=]\\s*"([^"\\n]+)"')); if (m) got[k] = m[1].trim() }
    if (!got.private_key) { const m = text.match(/(-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)/); if (m) got.private_key = m[1] }
  }
  // campos separados completam o que faltar
  const sepMap = { project_id: e.FIREBASE_PROJECT_ID, client_email: e.FIREBASE_CLIENT_EMAIL, private_key: e.FIREBASE_PRIVATE_KEY };
  for (const k of SA_KEYS) if (!got[k] && norm(sepMap[k])) got[k] = norm(sepMap[k]).replace(/^["']|["']$/g, "");
  if (typeof got.private_key === "string") got.private_key = got.private_key.replace(/\\n/g, "\n");
  if (!text && !SA_KEYS.some(k => got[k])) return { err: "nao_configurado", detail: "" };
  const has = SA_KEYS.filter(k => got[k]), miss = SA_KEYS.filter(k => !got[k]);
  if (miss.length) {
    // descreve o FORMATO do texto (nunca o conteúdo) para ajudar a achar o erro
    let shape = "";
    if (text && !has.length) {
      shape = /apiKey|authDomain|messagingSenderId|appId/.test(text) ? " O texto parece a configuração WEB do Firebase (apiKey/authDomain), não a chave da conta de serviço."
        : /^\s*\{/.test(text) ? " O texto parece um JSON, mas sem os campos da conta de serviço (project_id, client_email, private_key)."
        : (text.length < 200 && (/\.json\s*$/i.test(text) || /[\\/]/.test(text))) ? " O texto parece o NOME ou caminho de um arquivo: cole o CONTEÚDO do arquivo .json, não o nome."
        : " O texto tem " + text.length + " caracteres e não parece um arquivo JSON.";
    }
    return { err: "invalido", detail: (text ? "no texto de FIREBASE_SA " : "") + "encontrei: " + (has.join(", ") || "nada") + "; não encontrei: " + miss.join(", ") + "." + shape + " Cole o arquivo .json inteiro da chave da conta de serviço ou crie as variáveis FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL e FIREBASE_PRIVATE_KEY." };
  }
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(got.private_key)) return { err: "invalido", detail: "private_key sem o cabeçalho -----BEGIN PRIVATE KEY-----" };
  return { sa: got };
}

let CACHE = { tok: "", exp: 0, email: "" };
const FLAGS = new Map();   // cache curto (30 s) de banimento e manutenção: menos leituras no banco
async function flag(key, ttl, fn) { const c = FLAGS.get(key), now = Date.now(); if (c && c.exp > now) return c.v; const v = await fn(); FLAGS.set(key, { v, exp: now + ttl }); if (FLAGS.size > 500) FLAGS.clear(); return v }
export const _test = { FLAGS };

async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (CACHE.tok && CACHE.email === sa.client_email && CACHE.exp - 60 > now) return CACHE.tok;
  const hdr = b64u(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const clm = b64u(enc.encode(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })));
  let key;
  try {
    const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), c => c.charCodeAt(0));
    key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  } catch { throw new Error("auth_google"); }
  const sig = b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(hdr + "." + clm)));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + hdr + "." + clm + "." + sig });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error("auth_google");
  CACHE = { tok: j.access_token, exp: now + (j.expires_in || 3600), email: sa.client_email };
  return CACHE.tok;
}

function mk(sa, at) {
  const root = `projects/${sa.project_id}/databases/(default)/documents`, url = `https://firestore.googleapis.com/v1/${root}`;
  const call = async (method, path, body, qs = "") => {
    const r = await fetch(url + path + qs, { method, headers: { authorization: "Bearer " + at, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status === 404) return null;
    const t = await r.text(); let j = null; try { j = JSON.parse(t) } catch {}
    if (!r.ok) { const e = new Error("firestore " + r.status); e.status = r.status; throw e }
    return j;
  };
  const E = encodeURIComponent;
  return {
    root, E,
    get: p => call("GET", p), del: p => call("DELETE", p),
    patch: (p, fields, mask) => call("PATCH", p, { fields }, mask ? "?" + mask.map(m => "updateMask.fieldPaths=" + E(m)).join("&") : ""),
    query: async q => ((await call("POST", ":runQuery", { structuredQuery: q })) || []).filter(x => x.document).map(x => x.document),
    count: async (q, upTo) => { const r = await call("POST", ":runAggregationQuery", { structuredAggregationQuery: { structuredQuery: q, aggregations: [{ alias: "n", count: { upTo: String(upTo) } }] } }); const v = r && r[0] && r[0].result && r[0].result.aggregateFields && r[0].result.aggregateFields.n; return v ? Number(v.integerValue) : 0 },
    sum: async (q, field) => { const r = await call("POST", ":runAggregationQuery", { structuredAggregationQuery: { structuredQuery: q, aggregations: [{ alias: "s", sum: { field: { fieldPath: field } } }] } }); const v = r && r[0] && r[0].result && r[0].result.aggregateFields && r[0].result.aggregateFields.s; return v ? Number(v.integerValue !== undefined ? v.integerValue : v.doubleValue || 0) : 0 },
    commit: w => call("POST", ":commit", { writes: w }),
    batchGet: async names => ((await call("POST", ":batchGet", { documents: names })) || []).filter(x => x.found).map(x => x.found),
  };
}

// ---- commits: histórico de alterações (mesmo formato que o site grava) ----
// changes: [{ p: caminho, op: "a"|"m"|"d", size, text: conteúdo (novo, ou o antigo se "d"), bin }]
function commitWrites(db, { repoId, uid, msg, changes, now }) {
  const cid = repoId + "__" + rev(now) + "_" + rnd(5), w = [];
  const ch = changes.map(c => c.op + "|" + c.p + "|" + (c.size || 0));
  w.push({ update: { name: db.root + "/rcommits/" + cid, fields: { repo: S(repoId), uid: S(uid), msg: S(String(msg).slice(0, 200)), at: I(now), via: S("cli"), ch: { arrayValue: { values: ch.map(S) } } } } });
  for (const c of changes) {
    if (c.bin || typeof c.text !== "string") continue;
    const big = c.text.length > SNAP;
    w.push({ update: { name: db.root + "/rver/" + cid + "__" + c.p.replace(/\//g, "~"), fields: { repo: S(repoId), commit: S(cid), path: S(c.p), op: S(c.op), content: S(big ? "" : c.text), big: B(big), size: I(c.size || 0), at: I(now), uid: S(uid) } } });
  }
  return w;
}
const fileDoc = (db, repoId, uid, p, c, now) => ({ update: { name: db.root + "/rfiles/" + rid(repoId, p), fields: { repo: S(repoId), uid: S(uid), path: S(p), content: S(c), url: S(""), size: I(enc.encode(c).length), mime: S(mime(p)), at: I(now) } } });
const repoTouch = (db, repoId, now) => ({ update: { name: db.root + "/repos/" + repoId, fields: { upd: I(now) } }, updateMask: { fieldPaths: ["upd"] }, currentDocument: { exists: true } });

export const onRequest = () => J({ ok: false, error: "metodo_nao_permitido" }, 405);

export async function onRequestPost({ request, env, waitUntil }) {
  try {
    if ((+request.headers.get("content-length") || 0) > MAXBODY) return J({ ok: false, error: "corpo_grande" }, 413);
    const raw = await request.text();
    if (raw.length > MAXBODY) return J({ ok: false, error: "corpo_grande" }, 413);
    let b; try { b = JSON.parse(raw || "{}") } catch { return J({ ok: false, error: "json_invalido" }, 400) }
    if (!b || typeof b !== "object") return J({ ok: false, error: "json_invalido" }, 400);
    if (["status", "device_start", "device_poll"].includes(b.op)) return await publicOp(b, env, request, waitUntil);

    const au = request.headers.get("authorization") || "", tok = au.startsWith("Bearer ") ? au.slice(7).trim() : "";
    if (!RE_TOKEN.test(tok)) return J({ ok: false, error: "token_invalido" }, 401);
    const L = loadSA(env);
    if (!L.sa) return L.err === "nao_configurado" ? J({ ok: false, error: "servidor_nao_configurado" }, 500) : J({ ok: false, error: "servidor_chave_invalida", detalhe: L.detail }, 500);
    const sa = L.sa;
    const db = mk(sa, await accessToken(sa)), E = db.E;
    const h = hex(await crypto.subtle.digest("SHA-256", enc.encode(tok)));
    const td = await db.get("/tokens/" + h);
    if (!td) return J({ ok: false, error: "token_invalido" }, 401);
    const t = un(td.fields), uid = t.uid;
    if (typeof uid !== "string" || !/^[A-Za-z0-9]{6,128}$/.test(uid)) return J({ ok: false, error: "token_invalido" }, 401);
    if (typeof t.ex === "number" && t.ex < Date.now()) return J({ ok: false, error: "token_expirado" }, 401);
    if (await flag("ban:" + uid, 30000, async () => !!(await db.get("/bans/" + E(uid))))) return J({ ok: false, error: "conta_suspensa" }, 403);
    if (await flag("maint", 30000, async () => { const m = await db.get("/config/maintenance"); return !!(m && un(m.fields).on === true) })) return J({ ok: false, error: "manutencao" }, 503);

    // limite de taxa por usuário: 60 chamadas por minuto
    const now = Date.now(), rl = await db.get("/climeta/" + E(uid));
    let w = 0, n = 0; if (rl) { const x = un(rl.fields); w = x.w || 0; n = x.n || 0 }
    if (now - w > WIN) { w = now; n = 0 }
    const WT = b.op === "bin_chunk" ? 2 : 10;   // cada pedaço de arquivo pesa 1/5 de uma chamada comum (n guarda "décimos")
    if (n + WT > MAXREQ * 10) return J({ ok: false, error: "muitas_requisicoes", retry_s: Math.max(1, Math.ceil((w + WIN - now) / 1000)) }, 429);
    await db.patch("/climeta/" + E(uid), { w: I(w), n: I(n + WT) });

    const ip = maskIp(request.headers.get("cf-connecting-ip")), cc = String(request.headers.get("cf-ipcountry") || "").slice(0, 2).toUpperCase();
    if (now - (t.last || 0) > 600000) await db.patch("/tokens/" + h, { last: I(now), lcc: S(cc), lip: S(ip) }, ["last", "lcc", "lip"]);

    const op = b.op, meta = { n: 0, repo: "" };
    let res;
    if (t.sc === "r" && ["new", "push", "rm", "bin_start", "bin_chunk", "bin_done"].includes(op)) res = J({ ok: false, error: "token_somente_leitura" }, 403);
    else if (t.rp && (op === "new" || (["ls", "get", "history", "push", "rm", "bin_start"].includes(op) && b.repo !== t.rp))) res = J({ ok: false, error: "token_outro_repo" }, 403);
    else res = await handle(db, E, { b, op, uid, t, now, meta, origin: new URL(request.url).origin });

    // registro de uso (privado do dono): só operações relevantes; some sozinho em 30 dias se o TTL estiver ligado
    if (["whoami", "new", "push", "rm", "ls", "bin_done"].includes(op)) {
      const p = writeLog(db, { uid, op, repo: meta.repo || (typeof b.repo === "string" ? b.repo.slice(0, 60) : ""), tk: t.name, tid: h.slice(0, 8), ok: res.status < 400, ip, cc, n: meta.n, now });
      if (typeof waitUntil === "function") waitUntil(p); else await p;
    }
    return res;
  } catch (e) {
    console.error("cli", e && e.message, e && e.status);
    if (e && e.message === "auth_google") return J({ ok: false, error: "servidor_chave_recusada" }, 500);
    if (e && (e.status === 403 || e.status === 401)) return J({ ok: false, error: "servidor_sem_permissao_banco" }, 500);
    return J({ ok: false, error: "erro_interno" }, 500);
  }
}

function writeLog(db, { uid, op, repo, tk, tid, ok, ip, cc, n, now }) {
  const lid = rev(now) + "_" + rnd(5), fields = { uid: S(uid), op: S(op), repo: S(repo || ""), tk: S(String(tk || "").slice(0, 40)), tid: S(tid), ok: B(ok), ip: S(ip), cc: S(cc), n: I(n || 0), at: I(now), exp: { timestampValue: new Date(now + LOGDAYS * 86400000).toISOString() } };
  return db.patch("/clilogs/" + lid, fields).catch(e => console.error("log", e && e.message));
}

// ---- operações sem token: diagnóstico do servidor e login por código (como o "gh auth login") ----
const CODE_ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => { const a = crypto.getRandomValues(new Uint8Array(8)); const c = [...a].map(x => CODE_ABC[x % CODE_ABC.length]).join(""); return c.slice(0, 4) + "-" + c.slice(4) };
const sha256 = async t => hex(await crypto.subtle.digest("SHA-256", enc.encode(t)));
async function publicOp(b, env, request, waitUntil) {
  const op = b.op, L = loadSA(env);
  if (op === "status") {
    if (!L.sa) return J({ ok: true, servidor: L.err === "nao_configurado" ? "nao_configurado" : "chave_invalida", detalhe: L.detail || "" });
    try {
      const db = mk(L.sa, await accessToken(L.sa)), m = await db.get("/config/maintenance");
      return J({ ok: true, servidor: m && un(m.fields).on === true ? "manutencao" : "ok" });
    } catch (e) {
      if (e && e.message === "auth_google") return J({ ok: true, servidor: "chave_recusada" });
      if (e && (e.status === 403 || e.status === 401)) return J({ ok: true, servidor: "sem_permissao_banco" });
      return J({ ok: true, servidor: "erro" });
    }
  }
  if (!L.sa) return L.err === "nao_configurado" ? J({ ok: false, error: "servidor_nao_configurado" }, 500) : J({ ok: false, error: "servidor_chave_invalida", detalhe: L.detail }, 500);
  const db = mk(L.sa, await accessToken(L.sa)), E = db.E, now = Date.now();
  const ip = maskIp(request.headers.get("cf-connecting-ip")), cc = String(request.headers.get("cf-ipcountry") || "").slice(0, 2).toUpperCase();
  if (op === "device_start") {
    // no máximo 10 pedidos por minuto por rede (evita encher o banco de códigos)
    const key = "/climeta/ipd_" + (await sha256(ip || "local")).slice(0, 20), rl = await db.get(key);
    let w = 0, n = 0; if (rl) { const x = un(rl.fields); w = x.w || 0; n = x.n || 0 }
    if (now - w > WIN) { w = now; n = 0 }
    if (n >= 10) return J({ ok: false, error: "muitas_requisicoes", retry_s: Math.max(1, Math.ceil((w + WIN - now) / 1000)) }, 429);
    await db.patch(key, { w: I(w), n: I(n + 1) });
    const secret = hex(crypto.getRandomValues(new Uint8Array(24))), h = await sha256(secret);
    for (let i = 0; i < 4; i++) {
      const code = newCode();
      try {
        await db.commit([{ update: { name: db.root + "/devcodes/" + code, fields: { h: S(h), st: S("pending"), at: I(now), exms: I(now + 600000), cc: S(cc) } }, currentDocument: { exists: false } }]);
        return J({ ok: true, code, secret, url: new URL(request.url).origin + "/?kh=" + code, expires_in: 600 });
      } catch (e) { if (!(e && e.status === 409) && !(e && e.status === 400)) throw e }
    }
    return J({ ok: false, error: "erro_interno" }, 500);
  }
  // device_poll
  const code = String(b.code || "").toUpperCase(), secret = String(b.secret || "");
  if (!/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code) || !/^[a-f0-9]{48}$/.test(secret)) return J({ ok: false, error: "codigo_invalido" }, 400);
  const d = await db.get("/devcodes/" + E(code));
  if (!d) return J({ ok: false, error: "codigo_expirado" }, 410);
  const x = un(d.fields);
  if (x.h !== await sha256(secret)) return J({ ok: false, error: "codigo_invalido" }, 401);
  if (!(x.exms > now)) { await db.del("/devcodes/" + E(code)); return J({ ok: false, error: "codigo_expirado" }, 410) }
  if (x.st !== "approved") return J({ ok: true, pending: true });
  const uid = x.uid;
  if (typeof uid !== "string" || !/^[A-Za-z0-9]{6,128}$/.test(uid)) { await db.del("/devcodes/" + E(code)); return J({ ok: false, error: "codigo_invalido" }, 401) }
  if (await db.get("/bans/" + E(uid))) { await db.del("/devcodes/" + E(code)); return J({ ok: false, error: "conta_suspensa" }, 403) }
  const sc = x.sc === "r" ? "r" : "rw", name = String(x.name || "terminal").slice(0, 40);
  const ex = typeof x.ex === "number" && x.ex > now && x.ex <= now + 370 * 86400000 ? x.ex : now + 90 * 86400000;
  const tok = "kh_" + hex(crypto.getRandomValues(new Uint8Array(24))), th = await sha256(tok);
  await db.commit([{ update: { name: db.root + "/tokens/" + th, fields: { uid: S(uid), name: S(name), at: I(now), ex: I(ex), sc: S(sc) } }, currentDocument: { exists: false } }, { delete: db.root + "/devcodes/" + code }]);
  const p = writeLog(db, { uid, op: "login", repo: "", tk: name, tid: th.slice(0, 8), ok: true, ip, cc, n: 0, now });
  if (typeof waitUntil === "function") waitUntil(p); else await p;
  const pr = await db.get("/profiles/" + E(uid));
  return J({ ok: true, pending: false, token: tok, uid, name, sc, ex, nome: pr ? un(pr.fields).name || "" : "" });
}

// apaga o arquivo grande (meta + pedaços) guardado para um fid
async function blobCleanup(db, fid) {
  if (!fid) return [];
  const m = await db.get("/rmeta/" + fid), w = [{ delete: db.root + "/rmeta/" + fid }];
  const n = m ? Math.min(Math.max(+un(m.fields).n || 0, 0), 64) : 0;
  for (let i = 0; i < n; i++) w.push({ delete: db.root + "/rblobs/" + fid + "_" + i });
  return w;
}
const sumUsed = (db, uid) => db.sum({ from: [{ collectionId: "rmeta" }], where: eq("uid", uid) }, "size");
// libera envios que começaram e nunca terminaram (mais de 1 hora)
async function cleanupPending(db, uid, now) {
  const ds = await db.query({ from: [{ collectionId: "rmeta" }], where: eq("uid", uid), limit: 100 });
  let w = [], freed = 0;
  for (const d of ds) { const x = un(d.fields), fid = d.name.split("/").pop(); if (x.st === "pending" && (x.at || 0) < now - PEND_MS) { w.push({ delete: d.name }); for (let i = 0; i < Math.min(x.n || 0, 64); i++) w.push({ delete: db.root + "/rblobs/" + fid + "_" + i }); freed += x.size || 0 } if (w.length >= 400) { await db.commit(w); w = [] } }
  if (w.length) await db.commit(w);
  return freed;
}

async function handle(db, E, { b, op, uid, t, now, meta, origin }) {
  const repoOf = async name => {
    if (typeof name !== "string" || !RE_NAME.test(name) || name === "." || name === "..") return null;
    const id = uid + "__" + name, d = await db.get("/repos/" + E(id));
    return d ? { id, name, d } : null;
  };
  const noRepo = () => J({ ok: false, error: "repo_nao_encontrado" }, 404);

  if (op === "whoami") {
    const p = await db.get("/profiles/" + E(uid));
    return J({ ok: true, uid, name: p ? un(p.fields).name || "" : "", token: t.name || "", sc: t.sc === "r" ? "r" : "rw", rp: t.rp || "", ex: typeof t.ex === "number" ? t.ex : 0 });
  }
  if (op === "doctor") {
    // confere, no Firebase real, se nomes com espaço funcionam (gravar "cru" e ler/apagar "codificado")
    const id = "kh doctor " + uid, name = db.root + "/climeta/" + id;
    await db.commit([{ update: { name, fields: { w: I(0), n: I(0) } } }]);
    const viaGet = await db.get("/climeta/" + E(id)), viaBatch = await db.batchGet([name]);
    await db.del("/climeta/" + E(id));
    const gone = !(await db.get("/climeta/" + E(id)));
    return J({ ok: true, get: !!viaGet, batch: viaBatch.length === 1, del: gone });
  }
  if (op === "repos") {
    const ds = await db.query({ from: [{ collectionId: "repos" }], where: eq("uid", uid), limit: MAXREPOS + 1 });
    return J({ ok: true, repos: ds.map(d => { const x = un(d.fields); return { name: x.name, desc: x.desc || "", lang: x.lang || "", upd: x.upd || 0 } }).filter(r => !t.rp || r.name === t.rp).sort((a, c) => c.upd - a.upd) });
  }
  if (op === "logs") {
    const ds = await db.query({ from: [{ collectionId: "clilogs" }], where: eq("uid", uid), limit: 30 });
    return J({ ok: true, logs: ds.map(d => { const x = un(d.fields); return { at: x.at, op: x.op, repo: x.repo, tk: x.tk, ok: x.ok, cc: x.cc, ip: x.ip, n: x.n || 0 } }) });
  }
  if (op === "new") {
    const name = b.name;
    if (typeof name !== "string" || !RE_NAME.test(name) || name === "." || name === "..") return J({ ok: false, error: "nome_invalido" }, 400);
    const desc = typeof b.desc === "string" ? b.desc.slice(0, 200) : "", lang = typeof b.lang === "string" && b.lang.length <= 40 ? b.lang : "Outro";
    const mine = await db.count({ from: [{ collectionId: "repos" }], where: eq("uid", uid) }, MAXREPOS + 1);
    if (mine >= MAXREPOS) return J({ ok: false, error: "limite_repos" }, 403);
    const id = uid + "__" + name; meta.repo = name;
    if (await db.get("/repos/" + E(id))) return J({ ok: false, error: "repo_existe" }, 409);
    const w = [{ update: { name: db.root + "/repos/" + id, fields: { uid: S(uid), name: S(name), desc: S(desc), lang: S(lang), topics: { arrayValue: { values: [S(lang)] } }, at: I(now), upd: I(now) } }, currentDocument: { exists: false } }];
    const ch = [];
    if (b.readme !== false) { const rt = "# " + name + "\n\n" + (desc || "Descreva seu projeto aqui.") + "\n"; w.push(fileDoc(db, id, uid, "README.md", rt, now)); ch.push({ p: "README.md", op: "a", size: enc.encode(rt).length, text: rt }); meta.n = 1 }
    w.push(...commitWrites(db, { repoId: id, uid, msg: "Cria repositório", changes: ch, now }));
    await db.commit(w);
    return J({ ok: true, name });
  }

  if (op === "bin_chunk" || op === "bin_done") {
    const fid = String(b.fid || "");
    if (!/^[a-f0-9]{24}$/.test(fid)) return J({ ok: false, error: "envio_invalido" }, 400);
    const md = await db.get("/rmeta/" + fid), mx = md ? un(md.fields) : null;
    if (!mx || mx.uid !== uid) return J({ ok: false, error: "envio_nao_encontrado" }, 404);
    if (t.rp && mx.rn !== t.rp) return J({ ok: false, error: "token_outro_repo" }, 403);
    meta.repo = mx.rn || "";
    if (op === "bin_chunk") {
      if (mx.st !== "pending") return J({ ok: false, error: "envio_encerrado" }, 409);
      const i = b.i;
      if (!Number.isInteger(i) || i < 0 || i >= mx.n) return J({ ok: false, error: "parte_invalida" }, 400);
      const data = String(b.data || ""), want = i < mx.n - 1 ? CH : mx.size - (mx.n - 1) * CH;
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length > Math.ceil(CH / 3) * 4 + 4) return J({ ok: false, error: "parte_invalida" }, 400);
      let bytes; try { bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0)) } catch { return J({ ok: false, error: "parte_invalida" }, 400) }
      if (bytes.length !== want) return J({ ok: false, error: "parte_tamanho", esperado: want }, 400);
      if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== String(b.sha || "").toLowerCase()) return J({ ok: false, error: "parte_corrompida" }, 400);
      try {
        await db.commit([
          { update: { name: db.root + "/rblobs/" + fid + "_" + i, fields: { fid: S(fid), uid: S(uid), i: I(i), d: { bytesValue: data } } }, currentDocument: { exists: false } },
          { update: { name: db.root + "/rmeta/" + fid }, updateMask: { fieldPaths: [] }, updateTransforms: [{ fieldPath: "got", increment: { integerValue: "1" } }], currentDocument: { exists: true } },
        ]);
      } catch (e) { if (e && e.status === 409) return J({ ok: true, dup: true }); throw e }
      return J({ ok: true, i });
    }
    // bin_done
    if (mx.st === "ok") return J({ ok: true, repetido: true });
    if (mx.got !== mx.n) return J({ ok: false, error: "faltam_partes", recebidas: mx.got || 0, total: mx.n }, 409);
    const rpd = await repoOf(mx.rn);
    if (!rpd) return noRepo();
    const old = await db.get("/rfiles/" + E(rid(rpd.id, mx.path))), ox = old ? un(old.fields) : null;
    const nm = mx.path.split("/").pop().replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 60) || "arquivo", url = origin + "/f/" + fid + "/" + nm;
    const w = [
      { update: { name: db.root + "/rmeta/" + fid, fields: { st: S("ok") } }, updateMask: { fieldPaths: ["st"] }, currentDocument: { exists: true } },
      { update: { name: db.root + "/rfiles/" + rid(rpd.id, mx.path), fields: { repo: S(rpd.id), uid: S(uid), path: S(mx.path), content: S(""), url: S(url), size: I(mx.size), mime: S(mx.mime), at: I(now) } } },
    ];
    if (ox && ox.url && blobFid(ox.url) && blobFid(ox.url) !== fid) w.push(...await blobCleanup(db, blobFid(ox.url)));
    w.push(...commitWrites(db, { repoId: rpd.id, uid, msg: typeof b.msg === "string" && b.msg.trim() ? b.msg.trim().slice(0, 200) : (ox ? "Atualiza " : "Adiciona ") + mx.path, changes: [{ p: mx.path, op: ox ? "m" : "a", size: mx.size, bin: true }], now }));
    w.push(repoTouch(db, rpd.id, now));
    await db.commit(w); meta.n = 1;
    return J({ ok: true, path: mx.path, url });
  }

  const rp = await repoOf(b.repo);
  if (!rp) return noRepo();
  meta.repo = rp.name;

  if (op === "bin_start") {
    const p = b.path, size = b.size, sha = String(b.sha || "").toLowerCase();
    if (!okPath(p)) return J({ ok: false, error: "caminho_invalido" }, 400);
    if (RBLOCK.test(p)) return J({ ok: false, error: "tipo_nao_permitido" }, 400);
    if (!Number.isInteger(size) || size < 1) return J({ ok: false, error: "tamanho_invalido" }, 400);
    if (size > BIN_FILE_MAX) return J({ ok: false, error: "arquivo_grande", max: BIN_FILE_MAX }, 413);
    if (!/^[a-f0-9]{64}$/.test(sha)) return J({ ok: false, error: "hash_invalido" }, 400);
    const rf = await db.get("/rfiles/" + E(rid(rp.id, p)));
    let oldSize = 0;
    if (rf) {
      const x = un(rf.fields), ofid = blobFid(x.url);
      if (ofid) { const om = await db.get("/rmeta/" + ofid); if (om) { const mx = un(om.fields); if (mx.st === "ok" && mx.sha === sha) return J({ ok: true, same: true }); oldSize = mx.size || 0 } }
    } else if (await db.count({ from: [{ collectionId: "rfiles" }], where: eq("repo", rp.id) }, MAXF + 5) >= MAXF) return J({ ok: false, error: "limite_arquivos" }, 403);
    let used = await sumUsed(db, uid);
    if (used - oldSize + size > BIN_USER_MAX) { await cleanupPending(db, uid, now); used = await sumUsed(db, uid) }
    if (used - oldSize + size > BIN_USER_MAX) return J({ ok: false, error: "cota_excedida", usado: used, limite: BIN_USER_MAX }, 413);
    const fid = hex(crypto.getRandomValues(new Uint8Array(12))), n = Math.ceil(size / CH);
    await db.commit([{ update: { name: db.root + "/rmeta/" + fid, fields: { uid: S(uid), repo: S(rp.id), rn: S(rp.name), path: S(p), size: I(size), sha: S(sha), mime: S(binMime(p)), n: I(n), got: I(0), st: S("pending"), at: I(now) } }, currentDocument: { exists: false } }]);
    return J({ ok: true, fid, chunk: CH, n });
  }

  if (op === "ls") {
    const ds = await db.query({ from: [{ collectionId: "rfiles" }], where: eq("repo", rp.id), select: { fields: ["path", "size", "mime", "url"].map(f => ({ fieldPath: f })) }, limit: MAXF + 5 });
    return J({ ok: true, files: ds.map(d => { const x = un(d.fields); return { path: x.path, size: x.size || 0, bin: !!x.url } }).sort((a, c) => a.path.localeCompare(c.path)) });
  }
  if (op === "history") {
    const ds = await db.query({ from: [{ collectionId: "rcommits" }], where: eq("repo", rp.id), limit: 30 });
    return J({ ok: true, commits: ds.map(d => { const x = un(d.fields); return { at: x.at, msg: x.msg, via: x.via, uid: x.uid, ch: x.ch || [] } }) });
  }
  if (op === "push") {
    const files = Array.isArray(b.files) ? b.files : [];
    if (!files.length || files.length > MAXPUSH) return J({ ok: false, error: "lote_invalido", max: MAXPUSH }, 400);
    const msg = typeof b.msg === "string" && b.msg.trim() ? b.msg.trim().slice(0, 200) : null;
    const bad = [], cand = [], seen = new Set();
    for (const f of files) {
      const p = f && f.path, c = f && f.content, sp = String(p).slice(0, 80);
      if (!okPath(p)) { bad.push({ path: sp, reason: "caminho inválido" }); continue }
      if (typeof c !== "string" || c.length > MAXC) { bad.push({ path: p, reason: "maior que 200000 caracteres" }); continue }
      if (SECRET.test(c)) { bad.push({ path: p, reason: "parece conter senha, chave ou token" }); continue }
      if (seen.has(p)) continue; seen.add(p); cand.push({ p, c });
    }
    // lê só os arquivos do lote (no máx. 25 leituras) e ignora os que não mudaram
    const cur = new Map();
    if (cand.length) for (const d of await db.batchGet(cand.map(x => db.root + "/rfiles/" + rid(rp.id, x.p)))) { const x = un(d.fields); cur.set(x.path, x) }
    const changes = [], writes = [], same = [];
    let newCount = 0;
    for (const { p, c } of cand) {
      const old = cur.get(p);
      if (old && !old.url && old.content === c) { same.push(p); continue }
      if (!old) newCount++;
      changes.push({ p, op: old ? "m" : "a", size: enc.encode(c).length, text: c });
    }
    if (newCount) {
      const total = await db.count({ from: [{ collectionId: "rfiles" }], where: eq("repo", rp.id) }, MAXF + 5);
      let room = Math.max(0, MAXF - total);
      for (let i = changes.length - 1; i >= 0; i--) if (changes[i].op === "a") { if (room > 0) room--; else { bad.push({ path: changes[i].p, reason: "limite de 100 arquivos por repositório" }); changes.splice(i, 1) } }
    }
    meta.n = changes.length;
    if (changes.length) {
      for (const c of changes) { writes.push(fileDoc(db, rp.id, uid, c.p, c.text, now)); const o = cur.get(c.p); if (o && o.url && blobFid(o.url)) writes.push(...await blobCleanup(db, blobFid(o.url))) }
      const m = msg || (changes.length === 1 ? (changes[0].op === "a" ? "Adiciona " : "Atualiza ") + changes[0].p : "Envia " + changes.length + " arquivos pelo terminal");
      writes.push(...commitWrites(db, { repoId: rp.id, uid, msg: m, changes, now }));
      writes.push(repoTouch(db, rp.id, now));
      await db.commit(writes);
    }
    return J({ ok: true, sent: changes.map(c => c.p), same, rejected: bad });
  }
  if (op === "get") {
    const paths = Array.isArray(b.paths) ? b.paths.filter(okPath).slice(0, 10) : [];
    if (!paths.length) return J({ ok: false, error: "caminhos_invalidos" }, 400);
    const ds = await db.batchGet(paths.map(p => db.root + "/rfiles/" + rid(rp.id, p)));
    return J({ ok: true, files: ds.map(d => { const x = un(d.fields); return { path: x.path, content: x.content || "", url: x.url || "" } }) });
  }
  if (op === "rm") {
    if (!okPath(b.path)) return J({ ok: false, error: "caminho_invalido" }, 400);
    const fid = rid(rp.id, b.path), d = await db.get("/rfiles/" + E(fid));
    if (!d || un(d.fields).uid !== uid) return J({ ok: false, error: "arquivo_nao_encontrado" }, 404);
    const x = un(d.fields), msg = typeof b.msg === "string" && b.msg.trim() ? b.msg.trim().slice(0, 200) : "Remove " + b.path;
    const w = [{ delete: db.root + "/rfiles/" + fid }];
    if (x.url && blobFid(x.url)) w.push(...await blobCleanup(db, blobFid(x.url)));
    w.push(...commitWrites(db, { repoId: rp.id, uid, msg, changes: [{ p: b.path, op: "d", size: x.size || 0, text: x.url ? null : x.content, bin: !!x.url }], now }));
    w.push(repoTouch(db, rp.id, now));
    await db.commit(w); meta.n = 1;
    return J({ ok: true });
  }
  return J({ ok: false, error: "operacao_invalida" }, 400);
}

export const _fb = { loadSA, accessToken, mk, un };
