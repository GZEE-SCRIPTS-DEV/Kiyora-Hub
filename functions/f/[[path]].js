// Serve os arquivos grandes enviados pelo terminal: /f/<id>/<nome>
// Os pedaços ficam no Firestore (coleção rblobs); aqui eles são juntados e entregues.
// Segurança: nunca entrega HTML/SVG/JS como página. Só imagem, áudio e vídeo abrem no navegador;
// o resto é baixado (attachment). Sempre com CSP "sandbox" e nosniff, para um arquivo enviado não rodar código no site.
import { _fb } from "../api/cli.js";
const { loadSA, accessToken, mk, un } = _fb;

const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "audio/mpeg", "audio/ogg", "audio/wav", "audio/mp4", "audio/flac", "video/mp4", "video/webm", "video/quicktime"]);
const SEC = { "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cross-origin-resource-policy": "cross-origin", "referrer-policy": "no-referrer" };
const text = (s, status) => new Response(s, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SEC } });
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

function reply(request, bytes, mime, name) {
  const inline = INLINE.has(mime), len = bytes.length;
  const safe = String(name || "arquivo").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "arquivo";
  const h = { ...SEC, "content-type": inline ? mime : "application/octet-stream", "accept-ranges": "bytes", "cache-control": "public, max-age=31536000, immutable", "content-disposition": (inline ? "inline" : "attachment") + '; filename="' + safe + '"' };
  const rg = request.headers.get("range");
  if (rg) {
    const m = rg.match(/^bytes=(\d*)-(\d*)$/);
    if (!m || (m[1] === "" && m[2] === "")) return new Response(null, { status: 416, headers: { ...h, "content-range": "bytes */" + len } });
    let a, z;
    if (m[1] === "") { const n = Math.min(+m[2], len); a = len - n; z = len - 1 } else { a = +m[1]; z = m[2] === "" ? len - 1 : Math.min(+m[2], len - 1) }
    if (a >= len || a > z) return new Response(null, { status: 416, headers: { ...h, "content-range": "bytes */" + len } });
    return new Response(bytes.subarray(a, z + 1), { status: 206, headers: { ...h, "content-range": `bytes ${a}-${z}/${len}`, "content-length": String(z - a + 1) } });
  }
  return new Response(request.method === "HEAD" ? null : bytes, { status: 200, headers: { ...h, "content-length": String(len) } });
}

export async function onRequestGet({ request, env, params, waitUntil }) {
  try {
    const parts = Array.isArray(params.path) ? params.path : [params.path];
    const fid = String(parts[0] || "");
    if (!/^[a-f0-9]{24}$/.test(fid)) return text("Não encontrado", 404);
    const name = parts.slice(1).join("/");
    const origin = new URL(request.url).origin, cache = typeof caches !== "undefined" ? caches.default : null, key = new Request(origin + "/f/" + fid);
    if (cache) { const hit = await cache.match(key); if (hit) return reply(request, new Uint8Array(await hit.arrayBuffer()), hit.headers.get("x-kh-mime") || "", name) }

    const L = loadSA(env);
    if (!L.sa) return text("Servidor não configurado", 503);
    const db = mk(L.sa, await accessToken(L.sa));
    const md = await db.get("/rmeta/" + fid), mx = md ? un(md.fields) : null;
    if (!mx || mx.st !== "ok" || !(mx.n >= 1 && mx.n <= 64)) return text("Não encontrado", 404);
    const names = Array.from({ length: mx.n }, (_, i) => db.root + "/rblobs/" + fid + "_" + i);
    const docs = await db.batchGet(names);
    if (docs.length !== mx.n) return text("Não encontrado", 404);
    const byIdx = new Map(docs.map(d => [d.name.split("/").pop(), d]));
    const out = new Uint8Array(mx.size); let off = 0;
    for (let i = 0; i < mx.n; i++) {
      const d = byIdx.get(fid + "_" + i), v = d && d.fields && d.fields.d && d.fields.d.bytesValue;
      if (!v) return text("Não encontrado", 404);
      const bytes = b64(v);
      if (off + bytes.length > out.length) return text("Arquivo inconsistente", 500);
      out.set(bytes, off); off += bytes.length;
    }
    if (off !== mx.size) return text("Arquivo inconsistente", 500);
    if (cache) { const p = cache.put(key, new Response(out, { headers: { "cache-control": "public, max-age=31536000, immutable", "x-kh-mime": mx.mime || "" } })).catch(() => {}); if (typeof waitUntil === "function") waitUntil(p) }
    return reply(request, out, mx.mime || "", name);
  } catch (e) {
    console.error("f", e && e.message);
    return text("Erro ao carregar o arquivo", 502);
  }
                        }
