/* Gece Çiçekçisi — site + gizli Atölye Paneli sunucusu (ek paket gerektirmez)
   Çalıştırma:  node server.js      (ya da BASLAT.bat'a çift tıklayın)
   Ayarlar (isteğe bağlı ortam değişkenleri):
     PORT          varsayılan 3000
     ATOLYE_YOL    gizli panel adresi, varsayılan /atolye-kapi
     ATOLYE_PIN    ilk kurulumda kullanılacak PIN (yoksa rastgele üretilir ve ekrana yazılır) */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const KOK = __dirname;
const VERI = path.join(KOK, "data");
const YUKLEME = path.join(KOK, "img", "yukleme");
const PORT = Number(process.env.PORT) || 3000;
const GIZLI_YOL = (process.env.ATOLYE_YOL || "/atolye-kapi").replace(/\/+$/, "");
const OTURUM_SURE = 30 * 24 * 60 * 60 * 1000; // 30 gün

fs.mkdirSync(VERI, { recursive: true });
fs.mkdirSync(YUKLEME, { recursive: true });

/* ---------- Kurallar ---------- */
const SAYFALAR = {
  canli: ["gul", "lale", "romantik", "gece", "neseli"],
  gelin: ["buket", "yaka", "nikah"],
  hediye: ["pelus", "kutu", "cikolata", "jest"],
  cesit: ["tekdal", "vazo"],
  yapay: ["vazo", "demet"],
};
const DURUMLAR = ["aktif", "incele", "siparis", "tukendi"];

/* ---------- JSON dosya yardımcıları ---------- */
function oku(ad, varsayilan) {
  try { return JSON.parse(fs.readFileSync(path.join(VERI, ad), "utf8")); } catch { return varsayilan; }
}
function yaz(ad, veri) {
  const hedef = path.join(VERI, ad), gecici = hedef + ".tmp";
  fs.writeFileSync(gecici, JSON.stringify(veri, null, 2), "utf8");
  fs.renameSync(gecici, hedef);
}

/* ---------- Yetkililer (e-posta + PIN) ----------
   Sahip hesabı yetkili ekleyip kaldırabilir; her yetkili kendi e-postası ve PIN'iyle girer. */
function pinOzeti(pin, tuz) { return crypto.scryptSync(String(pin), tuz, 32).toString("hex"); }
function pinKaydi(pin) { const tuz = crypto.randomBytes(16).toString("hex"); return { tuz, ozet: pinOzeti(pin, tuz) }; }
const epostaGecerli = (e) => /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(e) && e.length <= 120;
let gizli = oku("gizli.json", null);
if (gizli && !gizli.kullanicilar) { // eski tek-PIN biçiminden geçiş: PIN sahibin PIN'i olur
  gizli = { kullanicilar: [{ id: "sahip", eposta: "", sahip: true, tuz: gizli.tuz, ozet: gizli.ozet }] };
  yaz("gizli.json", gizli);
}
if (!gizli) {
  const pin = process.env.ATOLYE_PIN || String(crypto.randomInt(100000, 1000000));
  gizli = { kullanicilar: [{ id: "sahip", eposta: "", sahip: true, ...pinKaydi(pin) }] };
  yaz("gizli.json", gizli);
  console.log("\n  İlk kurulum: Atölye Paneli PIN'iniz → " + pin + "\n  (Panelden Yetkililer bölümünde e-postanızı ve PIN'inizi ayarlayın.)\n");
}
function pinUyar(k, pin) {
  const a = Buffer.from(pinOzeti(pin, k.tuz), "hex"), b = Buffer.from(k.ozet, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function girisDene(eposta, pin) {
  const e = eposta.toLowerCase();
  let k = gizli.kullanicilar.find((x) => x.eposta && x.eposta === e);
  // Sahip henüz e-posta belirlemediyse, sahip PIN'iyle girebilir
  if (!k) k = gizli.kullanicilar.find((x) => x.sahip && !x.eposta);
  if (!k) { pinOzeti(pin, "sahte-tuz"); return null; }
  return pinUyar(k, pin) ? k : null;
}
const disaAcik = (k) => ({ id: k.id, eposta: k.eposta, sahip: !!k.sahip });

/* ---------- Oturumlar ---------- */
let oturumlar = oku("oturumlar.json", {});
function oturumKaydet() { yaz("oturumlar.json", oturumlar); }
function cerezler(istek) {
  const sonuc = {};
  (istek.headers.cookie || "").split(";").forEach((c) => {
    const i = c.indexOf("=");
    if (i > 0) sonuc[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim());
  });
  return sonuc;
}
function oturumKullanici(istek) {
  const t = cerezler(istek).gc_oturum;
  const o = t && Object.prototype.hasOwnProperty.call(oturumlar, t) ? oturumlar[t] : null;
  if (!o) return null;
  if (typeof o !== "object" || o.bitis < Date.now()) { delete oturumlar[t]; oturumKaydet(); return null; }
  return gizli.kullanicilar.find((k) => k.id === o.kid) || null;
}
function oturumlariSil(kid) {
  for (const [t, o] of Object.entries(oturumlar)) if (o && o.kid === kid) delete oturumlar[t];
  oturumKaydet();
}

/* ---------- Giriş denemesi sınırı ---------- */
const denemeler = new Map(); // ip -> {sayi, ilk}
function engelli(ip) {
  const d = denemeler.get(ip);
  if (!d) return false;
  if (Date.now() - d.ilk > 15 * 60 * 1000) { denemeler.delete(ip); return false; }
  return d.sayi >= 5;
}
function hataliDeneme(ip) {
  const d = denemeler.get(ip) || { sayi: 0, ilk: Date.now() };
  d.sayi++; denemeler.set(ip, d);
}

/* ---------- Yanıt yardımcıları ---------- */
function json(yanit, kod, veri, ekBaslik = {}) {
  yanit.writeHead(kod, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...ekBaslik });
  yanit.end(JSON.stringify(veri));
}
function govde(istek, sinir = 12 * 1024 * 1024) {
  return new Promise((coz, reddet) => {
    let boyut = 0; const parcalar = [];
    istek.on("data", (p) => {
      boyut += p.length;
      if (boyut > sinir) { reddet(new Error("çok büyük")); istek.destroy(); return; }
      parcalar.push(p);
    });
    istek.on("end", () => {
      try { coz(parcalar.length ? JSON.parse(Buffer.concat(parcalar).toString("utf8")) : {}); }
      catch { reddet(new Error("geçersiz JSON")); }
    });
    istek.on("error", reddet);
  });
}

/* ---------- Doğrulama ---------- */
function metin(v, en) { return typeof v === "string" ? v.trim().slice(0, en) : ""; }
function gorselGecerli(g) {
  if (typeof g !== "string" || g.includes("..")) return false;
  return /^img\/[\w\-\/\.]+\.(jpe?g|png|webp)$/i.test(g) || /^https:\/\/[^\s"'<>]+$/i.test(g);
}
function urunDogrula(g) {
  const ad = metin(g.ad, 80);
  const sayfa = g.sayfa;
  if (!ad) return "Başlık gerekli.";
  if (!SAYFALAR[sayfa]) return "Kategori geçersiz.";
  const fiyat = Math.round(Number(g.fiyat));
  if (!Number.isFinite(fiyat) || fiyat < 0 || fiyat > 1000000) return "Fiyat geçersiz.";
  if (!DURUMLAR.includes(g.durum)) return "Durum geçersiz.";
  if (!gorselGecerli(g.gorsel)) return "Görsel geçersiz (img/... yolu ya da https:// adresi olmalı).";
  const etiket = (Array.isArray(g.etiket) ? g.etiket : []).filter((e) => SAYFALAR[sayfa].includes(e));
  return { ad, acik: metin(g.acik, 220), sayfa, fiyat, durum: g.durum, gorsel: g.gorsel, etiket };
}

/* ---------- API ---------- */
async function api(istek, yanit, yol) {
  const yontem = istek.method;
  const ip = istek.socket.remoteAddress || "";

  // Herkese açık okuma
  if (yontem === "GET" && yol === "/api/urunler") {
    const sayfa = new URL(istek.url, "http://x").searchParams.get("sayfa");
    let liste = oku("urunler.json", []);
    if (sayfa) liste = liste.filter((u) => u.sayfa === sayfa);
    return json(yanit, 200, liste.sort((a, b) => a.sira - b.sira));
  }
  if (yontem === "GET" && yol === "/api/ayarlar") return json(yanit, 200, oku("ayarlar.json", {}));

  // Oturum
  if (yontem === "GET" && yol === "/api/oturum") {
    const k = oturumKullanici(istek);
    return json(yanit, 200, k ? { giris: true, ...disaAcik(k) } : { giris: false });
  }
  if (yontem === "POST" && yol === "/api/giris") {
    if (engelli(ip)) return json(yanit, 429, { hata: "Çok fazla hatalı deneme. 15 dakika sonra tekrar deneyin." });
    const g = await govde(istek, 4096);
    const k = girisDene(metin(g.eposta, 120), metin(g.pin, 64));
    if (!k) { hataliDeneme(ip); return json(yanit, 401, { hata: "E-posta ya da PIN hatalı." }); }
    denemeler.delete(ip);
    const t = crypto.randomBytes(32).toString("hex");
    oturumlar[t] = { kid: k.id, bitis: Date.now() + OTURUM_SURE }; oturumKaydet();
    const guvenli = istek.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
    return json(yanit, 200, { tamam: true }, {
      "Set-Cookie": `gc_oturum=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${OTURUM_SURE / 1000}${guvenli}`,
    });
  }

  // Buradan sonrası yalnızca giriş yapmış atölye oturumu içindir
  const ben = oturumKullanici(istek);
  if (!ben) return json(yanit, 401, { hata: "Giriş gerekli." });
  if (yontem !== "GET" && istek.headers["x-atolye"] !== "1") return json(yanit, 403, { hata: "İzin yok." });

  if (yontem === "POST" && yol === "/api/cikis") {
    delete oturumlar[cerezler(istek).gc_oturum]; oturumKaydet();
    return json(yanit, 200, { tamam: true }, { "Set-Cookie": "gc_oturum=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
  }

  if (yontem === "POST" && yol === "/api/urunler") {
    const u = urunDogrula(await govde(istek));
    if (typeof u === "string") return json(yanit, 400, { hata: u });
    const liste = oku("urunler.json", []);
    u.id = "u" + Date.now().toString(36) + crypto.randomBytes(2).toString("hex");
    u.sira = liste.reduce((m, x) => Math.max(m, x.sira), -1) + 1;
    liste.push(u); yaz("urunler.json", liste);
    return json(yanit, 201, u);
  }

  const urunYol = yol.match(/^\/api\/urunler\/([\w-]+)(\/durum)?$/);
  if (urunYol) {
    const liste = oku("urunler.json", []);
    const i = liste.findIndex((x) => x.id === urunYol[1]);
    if (i < 0) return json(yanit, 404, { hata: "Ürün bulunamadı." });
    if (yontem === "PATCH" && urunYol[2]) {
      const g = await govde(istek, 4096);
      if (!DURUMLAR.includes(g.durum)) return json(yanit, 400, { hata: "Durum geçersiz." });
      liste[i].durum = g.durum; yaz("urunler.json", liste);
      return json(yanit, 200, liste[i]);
    }
    if (yontem === "PUT" && !urunYol[2]) {
      const u = urunDogrula(await govde(istek));
      if (typeof u === "string") return json(yanit, 400, { hata: u });
      liste[i] = { ...liste[i], ...u }; yaz("urunler.json", liste);
      return json(yanit, 200, liste[i]);
    }
    if (yontem === "DELETE" && !urunYol[2]) {
      const [silinen] = liste.splice(i, 1); yaz("urunler.json", liste);
      if (silinen.gorsel.startsWith("img/yukleme/")) fs.rm(path.join(KOK, silinen.gorsel), () => {});
      return json(yanit, 200, { tamam: true });
    }
  }

  if (yontem === "PUT" && yol === "/api/ayarlar") {
    const g = await govde(istek, 8192);
    const telefon = metin(g.telefon, 30);
    if (telefon.replace(/\D/g, "").length < 10) return json(yanit, 400, { hata: "Telefon numarası geçersiz." });
    const ayar = {
      telefon,
      instagram: metin(g.instagram, 40).replace(/^@/, "").replace(/[^\w.]/g, ""),
      duyuru: metin(g.duyuru, 240),
    };
    yaz("ayarlar.json", ayar);
    return json(yanit, 200, ayar);
  }

  if (yontem === "PUT" && yol === "/api/pin") {
    const g = await govde(istek, 4096);
    if (!pinUyar(ben, metin(g.eski, 64))) return json(yanit, 400, { hata: "Mevcut PIN hatalı." });
    const yeni = metin(g.yeni, 64);
    if (yeni.length < 4) return json(yanit, 400, { hata: "Yeni PIN en az 4 karakter olmalı." });
    Object.assign(ben, pinKaydi(yeni)); yaz("gizli.json", gizli);
    return json(yanit, 200, { tamam: true });
  }

  // Kendi e-postasını değiştirme (sahip ilk kurulumda buradan belirler)
  if (yontem === "PUT" && yol === "/api/hesap") {
    const g = await govde(istek, 4096);
    const e = metin(g.eposta, 120).toLowerCase();
    if (!epostaGecerli(e)) return json(yanit, 400, { hata: "E-posta adresi geçersiz." });
    if (gizli.kullanicilar.some((k) => k !== ben && k.eposta === e)) return json(yanit, 400, { hata: "Bu e-posta zaten yetkili." });
    ben.eposta = e; yaz("gizli.json", gizli);
    return json(yanit, 200, disaAcik(ben));
  }

  // Yetkili yönetimi: yalnızca sahip
  if (yol === "/api/yetkililer" || yol.startsWith("/api/yetkililer/")) {
    if (!ben.sahip) return json(yanit, 403, { hata: "Bu bölümü yalnızca atölye sahibi yönetebilir." });
    if (yontem === "GET" && yol === "/api/yetkililer") return json(yanit, 200, gizli.kullanicilar.map(disaAcik));
    if (yontem === "POST" && yol === "/api/yetkililer") {
      const g = await govde(istek, 4096);
      const e = metin(g.eposta, 120).toLowerCase(), pin = metin(g.pin, 64);
      if (!epostaGecerli(e)) return json(yanit, 400, { hata: "E-posta adresi geçersiz." });
      if (gizli.kullanicilar.some((k) => k.eposta === e)) return json(yanit, 400, { hata: "Bu e-posta zaten yetkili." });
      if (pin.length < 4) return json(yanit, 400, { hata: "PIN en az 4 karakter olmalı." });
      const k = { id: "k" + crypto.randomBytes(6).toString("hex"), eposta: e, sahip: false, ...pinKaydi(pin) };
      gizli.kullanicilar.push(k); yaz("gizli.json", gizli);
      return json(yanit, 201, disaAcik(k));
    }
    const m = yol.match(/^\/api\/yetkililer\/([\w-]+)$/);
    if (yontem === "DELETE" && m) {
      const k = gizli.kullanicilar.find((x) => x.id === m[1]);
      if (!k) return json(yanit, 404, { hata: "Yetkili bulunamadı." });
      if (k.sahip) return json(yanit, 400, { hata: "Sahip hesabı kaldırılamaz." });
      gizli.kullanicilar = gizli.kullanicilar.filter((x) => x !== k); yaz("gizli.json", gizli);
      oturumlariSil(k.id); // yetkisi alınan kişinin açık oturumları hemen kapanır
      return json(yanit, 200, { tamam: true });
    }
  }

  if (yontem === "POST" && yol === "/api/yukle") {
    const g = await govde(istek);
    const m = typeof g.veri === "string" && g.veri.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return json(yanit, 400, { hata: "Yalnızca JPG, PNG ya da WEBP yüklenebilir." });
    const ikili = Buffer.from(m[2], "base64");
    if (ikili.length > 8 * 1024 * 1024) return json(yanit, 400, { hata: "Görsel 8 MB'tan büyük olamaz." });
    const ad = Date.now().toString(36) + crypto.randomBytes(4).toString("hex") + "." + (m[1] === "jpeg" ? "jpg" : m[1]);
    fs.writeFileSync(path.join(YUKLEME, ad), ikili);
    return json(yanit, 201, { gorsel: "img/yukleme/" + ad });
  }

  return json(yanit, 404, { hata: "Bulunamadı." });
}

/* ---------- Statik dosyalar ---------- */
const TURLER = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2",
};
// Ziyaretçilere asla gösterilmeyecek dosya/klasörler
const YASAK = /^\/(data|yonetim|node_modules|\.git)(\/|$)|^\/(server\.js|package\.json|BASLAT\.bat|.*\.md)$/i;

function statik(istek, yanit, yol) {
  if (yol === "/") yol = "/index.html";
  if (YASAK.test(yol)) { yanit.writeHead(404); return yanit.end("Bulunamadı"); }
  const dosya = path.normalize(path.join(KOK, yol));
  if (!dosya.startsWith(KOK + path.sep)) { yanit.writeHead(403); return yanit.end(); }
  fs.stat(dosya, (hata, bilgi) => {
    if (hata || !bilgi.isFile()) { yanit.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return yanit.end("Bulunamadı"); }
    yanit.writeHead(200, { "Content-Type": TURLER[path.extname(dosya).toLowerCase()] || "application/octet-stream" });
    fs.createReadStream(dosya).pipe(yanit);
  });
}

/* ---------- Sunucu ---------- */
http.createServer(async (istek, yanit) => {
  let yol;
  try { yol = decodeURIComponent(new URL(istek.url, "http://x").pathname); }
  catch { yanit.writeHead(400); return yanit.end(); }
  yanit.setHeader("X-Content-Type-Options", "nosniff");
  try {
    if (yol === GIZLI_YOL || yol === GIZLI_YOL + "/") {
      yanit.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
      });
      return fs.createReadStream(path.join(KOK, "yonetim", "panel.html")).pipe(yanit);
    }
    if (yol.startsWith("/api/")) return await api(istek, yanit, yol);
    return statik(istek, yanit, yol);
  } catch (e) {
    if (!yanit.headersSent) json(yanit, 400, { hata: e.message || "Hata" });
  }
}).listen(PORT, () => console.log(`Gece Çiçekçisi çalışıyor → http://localhost:${PORT}`));
