/* ---------- Google Drive: the clinic account keeps the DISPLAY COPIES (previews + thumbnails, never originals).
   Every device signs in once; new X-rays added anywhere show up everywhere within a minute. ---------- */
const XGD = (() => {
  const CLIENT = "177316097322-hqmo3pim5hsd1ii72vfemijkb5c3svg1.apps.googleusercontent.com";
  const SCOPE = "https://www.googleapis.com/auth/drive.file";   // only the files this app made, not the rest of the Drive
  const API = "https://www.googleapis.com/drive/v3/files", UP = "https://www.googleapis.com/upload/drive/v3/files";
  const ls = {
    get(k, d) { try { const v = localStorage.getItem("xr." + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("xr." + k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem("xr." + k); } catch (e) {} }
  };
  const ready = /^https?:$/.test(location.protocol) && !/__GD_/.test(CLIENT);
  const AR = {"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ئ": "ي", "ؤ": "و", "ة": "ه"};
  const nk = s => (s || "").toLowerCase().replace(/[ً-ٰٟـ]/g, "").replace(/[أإآٱىئؤة]/g, c => AR[c]).replace(/\s+/g, " ").trim();
  const authErr = () => Object.assign(new Error("auth"), {auth: true});
  let S = null;          // what is on Drive: {root, imgF, idxKey, baseKey, base, base0, I, bimg, files: Map, phone: []}
  const api = {ready, on: () => ready && !!ls.get("gon"), S: () => S, email: () => ls.get("gmail", ""), onData: null, mode: ""};

  /* ---- sign in: a full-page trip to Google and back (no pop-ups, works in the installed app) */
  const tokRec = () => ls.get("gtok");
  const tok = () => { const t = tokRec(); return t && t.exp > Date.now() + 60000 ? t.t : ""; };
  api.minutesLeft = () => { const t = tokRec(); return t ? Math.floor((t.exp - Date.now()) / 60000) : 0; };
  api.auth = (interactive, backTo) => {
    const st = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem("xr.gst", JSON.stringify({st, hash: backTo !== undefined ? backTo : location.hash}));
    sessionStorage.setItem("xr.gtry", String(Date.now()));
    const p = new URLSearchParams({client_id: CLIENT, redirect_uri: location.origin + location.pathname.replace(/index\.html$/, ""),
      response_type: "token", scope: SCOPE, state: st, include_granted_scopes: "true", prompt: interactive ? "select_account" : "none"});
    const hint = ls.get("gmail"); if (hint) p.set("login_hint", hint);
    location.replace("https://accounts.google.com/o/oauth2/v2/auth?" + p);
    return new Promise(() => {});   // the page is leaving
  };
  api.canTrySilent = () => Date.now() - (+sessionStorage.getItem("xr.gtry") || 0) > 60000;
  api.takeReturn = () => {           // the answer from Google comes back in the address (#access_token=… or #error=…)
    const h = location.hash.slice(1);
    if (!/(^|&)(access_token|error)=/.test(h) || !/(^|&)state=/.test(h)) return null;
    const p = new URLSearchParams(h);
    let saved = {};
    try { saved = JSON.parse(sessionStorage.getItem("xr.gst")) || {}; } catch (e) {}
    history.replaceState(null, "", location.pathname + location.search + (saved.hash || ""));
    if (!saved.st || p.get("state") !== saved.st) return {error: "state"};
    if (p.get("access_token")) {
      ls.set("gtok", {t: p.get("access_token"), exp: Date.now() + (+p.get("expires_in") || 3600) * 1000});
      ls.set("gon", 1);
      return {ok: true};
    }
    return {error: p.get("error") || "error"};
  };
  api.signOut = () => { ls.del("gtok"); ls.del("gon"); ls.del("groot"); ls.del("gmail"); };

  /* ---- Drive calls */
  async function f(url, opt) {
    const t = tok();
    if (!t) throw authErr();
    opt = Object.assign({}, opt || {});
    opt.headers = Object.assign({Authorization: "Bearer " + t}, opt.headers || {});
    const r = await fetch(url, opt);
    if (r.status === 401) { ls.del("gtok"); throw authErr(); }
    if (!r.ok) throw new Error("Drive " + r.status);
    return r;
  }
  async function list(q, fields) {
    let out = [], page = "";
    do {
      const p = new URLSearchParams({q, fields: "nextPageToken,files(" + fields + ")", pageSize: "1000", spaces: "drive"});
      if (page) p.set("pageToken", page);
      const j = await (await f(API + "?" + p)).json();
      out = out.concat(j.files || []); page = j.nextPageToken || "";
    } while (page);
    return out;
  }
  async function range(id, a, b) {
    const ac = new AbortController();
    const r = await f(`${API}/${id}?alt=media`, {headers: {Range: `bytes=${a}-${b}`}, signal: ac.signal});
    if (r.status !== 206) { ac.abort(); throw new Error("range"); }
    return r.arrayBuffer();
  }
  let running = 0; const waiting = [];
  function queue(fn) {   // at most 6 downloads at a time
    return new Promise((ok, bad) => {
      const go = () => { running++; fn().then(ok, bad).finally(() => { running--; if (waiting.length) waiting.shift()(); }); };
      running < 6 ? go() : waiting.push(go);
    });
  }

  /* ---- small cache of the index (works with no internet) */
  const META = "https://xr.cache/meta/";
  let metaC = null;
  const metaCache = () => metaC || (metaC = (self.caches ? caches.open("xr-meta") : Promise.reject()).catch(() => null));
  async function cached(key, make) {
    const c = await metaCache();
    if (c) { const r = await c.match(META + key); if (r) return r.json(); }
    if (!make) return null;
    const v = await make();
    if (c) {
      const pre = META + key.split(":")[0] + ":";
      for (const k of await c.keys()) if (k.url.startsWith(pre) && k.url !== META + key) c.delete(k);
      await c.put(META + key, new Response(JSON.stringify(v), {headers: {"Content-Type": "application/json"}}));
    }
    return v;
  }

  /* ---- X-rays the radiology center just sent, still waiting for the clinic PC to file them into the archive.
     Shown at once (marked ⏳), even while the PC is off. The inbox checks this device's Google sign-in itself. */
  const INBOX = "https://script.google.com/macros/s/AKfycbz8HEuvAa_AwyPjWwHpIHgCB-qMFFXEd95KxSY07DczaCJedbP07zmlHMa24TspwhNO_g/exec";
  async function peek(body) {
    const t = tok();
    if (!t) throw authErr();
    const r = await fetch(INBOX, {method: "POST", body: JSON.stringify(Object.assign({peek: 1, t}, body))});
    const j = await r.json();
    if (!j.ok) throw new Error("inbox: " + (j.error || r.status));
    return j;
  }
  async function loadInbox() {
    try {
      const j = await peek({a: "list"});
      return (j.files || []).map(x => {
        let m = {}; try { m = JSON.parse(x.description || "{}"); } catch (e) {}
        let n = (m.n || "").trim();
        if (n.startsWith("؟")) n = "⏳ من المركز — الاسم هيتقري من الأشعة";   // sent without a name: the clinic PC reads it
        return {id: x.id, n, d: m.d || "", fn: m.fn || x.name || "", at: m.at || x.createdTime || "", mime: x.mimeType || "", s: +x.size || 0};
      }).filter(x => x.n);
    } catch (e) { return (S && S.cin) || []; }
  }
  // a sensor X-ray sent by another clinic PC (.kpz = a zip, files stored uncompressed): show the sensor program's preview
  function kpzPreview(a) {
    const v = new DataView(a.buffer, a.byteOffset, a.byteLength), dec = new TextDecoder();
    let e = a.length - 22;
    while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error("kpz");
    const files = {};
    for (let i = 0, p = v.getUint32(e + 16, true), n = v.getUint16(e + 10, true); i < n; i++) {
      if (v.getUint32(p, true) !== 0x02014b50) break;
      const nl = v.getUint16(p + 28, true), name = dec.decode(a.subarray(p + 46, p + 46 + nl));
      const lo = v.getUint32(p + 42, true), size = v.getUint32(p + 20, true), method = v.getUint16(p + 10, true);
      const start = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true);
      files[name] = {method, data: a.subarray(start, start + size)};
      p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    const f = files["zoom.png"] || files["raw.png"];
    if (!f) throw new Error("kpz");
    if (f.method === 0) return new Blob([f.data], {type: "image/png"});
    // Windows writes "no compression" as deflate made only of stored blocks: copy them out
    const parts = [], d = f.data;
    let i = 0, stored = true;
    while (i < d.length) {
      const h = d[i], len = d[i + 1] | (d[i + 2] << 8);
      if ((h & 6) !== 0) { stored = false; break; }
      parts.push(d.subarray(i + 5, i + 5 + len));
      i += 5 + len;
      if (h & 1) break;
    }
    if (stored) return new Blob(parts, {type: "image/png"});
    const ds = new Blob([f.data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Response(ds).blob().then(b => new Blob([b], {type: "image/png"}));
  }
  const cinBlob = new Map();
  api.inboxBlob = id => {   // the original the center sent (kept in memory only)
    let p = cinBlob.get(id);
    if (!p) {
      const r = S && (S.cin || []).find(x => x.id === id);
      p = peek({a: "get", id}).then(j => {
        const bin = atob(j.data), a = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
        if (r && /\.kpz$/i.test(r.fn)) return kpzPreview(a);
        return new Blob([a], {type: (r && r.mime) || ""});
      });
      cinBlob.set(id, p);
      p.catch(() => cinBlob.delete(id));
    }
    return p;
  };

  /* ---- read what is on Drive */
  async function load() {
    const cinP = loadInbox();
    let root = ls.get("groot");
    if (!root) {
      const r = await list("appProperties has { key='xr' and value='root' } and trashed=false", "id");
      if (!r.length) throw Object.assign(new Error("noroot"), {noroot: true});
      root = r[0].id; ls.set("groot", root);
    }
    let kids;
    try { kids = await list(`'${root}' in parents and trashed=false`, "id,name,modifiedTime,appProperties,description"); }
    catch (e) { if (/ 404/.test(e.message)) ls.del("groot"); throw e; }
    const by = v => kids.find(k => k.appProperties && k.appProperties.xr === v);
    const idx = by("index"), imgF = by("img");
    if (!idx || !imgF) throw Object.assign(new Error("noroot"), {noroot: true});
    const idxKey = "idx:" + idx.id + ":" + idx.modifiedTime;
    const I = await cached(idxKey, async () => (await f(`${API}/${idx.id}?alt=media`)).json());
    let bimg = {}, base0 = 0, baseKey = "";
    if (I.base) {
      baseKey = "base:" + I.base;
      const h = await cached(baseKey, async () => {
        const head = new Uint8Array(await range(I.base, 0, 11));
        if (new TextDecoder().decode(head.slice(0, 8)) !== "XRPACK1\n") throw new Error("base");
        const n = new DataView(head.buffer).getUint32(8, true);
        const j = JSON.parse(new TextDecoder().decode(await range(I.base, 12, 12 + n - 1)));
        return {img: j.img, base0: 12 + n};
      });
      bimg = h.img; base0 = h.base0;
    }
    const fl = await list(`'${imgF.id}' in parents and trashed=false`, "id,name,description,appProperties");
    const files = [], phone = [];
    for (const x of fl) {
      const [id, k] = x.name.split(".");
      files.push([id + "." + k, x.id]);
      if (x.appProperties && x.appProperties.o === "m" && k === "p" && x.description) {
        try { phone.push(Object.assign(JSON.parse(x.description), {id})); } catch (e) {}
      }
    }
    // X-rays deleted from a phone / tablet, waiting for the clinic PC to remove the original
    const dels = [], movs = [];
    for (const k of kids) if (k.appProperties && k.appProperties.xr === "del") { try { dels.push(JSON.parse(k.description).rel); } catch (e) {} }
    // ...and X-rays moved to another patient, waiting for the clinic PC to move the original
    for (const k of kids) if (k.appProperties && k.appProperties.xr === "mv") { try { const j = JSON.parse(k.description); movs.push([j.rel, j.to]); } catch (e) {} }
    // ...and patients whose name was corrected, waiting for the clinic PC to rename the folder
    const rens = [];
    for (const k of kids) if (k.appProperties && k.appProperties.xr === "rn") { try { const j = JSON.parse(k.description); rens.push([j.from, j.y, j.c || "", j.to]); } catch (e) {} }
    const fpf = by("fp");
    const st = {root, imgF: imgF.id, idxKey, baseKey, base: I.base || "", base0, files, phone, dels, movs, rens,
      fpKey: fpf ? "fp:" + fpf.id + ":" + fpf.modifiedTime : "", at: Date.now()};
    const c = await metaCache();
    if (c) c.put(META + "state", new Response(JSON.stringify(st), {headers: {"Content-Type": "application/json"}})).catch(() => {});
    return Object.assign(st, {I, bimg, files: new Map(files), cin: await cinP});
  }
  async function loadCached() {
    const st = await cached("state");
    if (!st) return null;
    const I = await cached(st.idxKey);
    const h = st.baseKey ? await cached(st.baseKey) : {img: {}};
    if (!I || !h) return null;
    return Object.assign(st, {I, bimg: h.img, files: new Map(st.files), stale: true});
  }

  /* ---- the archive = index from the clinic PC + what was added from phones */
  function merge(D0) {
    const D = JSON.parse(JSON.stringify(D0));
    if (!S || (!S.phone.length && !(S.cin || []).length)) return D;
    const by = new Map(D.patients.map(p => [nk(p.n) + "|" + p.y, p]));
    const z = n => String(n).padStart(2, "0");
    const stamp = s => { const at = s ? new Date(s) : null; return at && !isNaN(at) ? `${at.getFullYear()}-${z(at.getMonth() + 1)}-${z(at.getDate())} ${z(at.getHours())}:${z(at.getMinutes())}` : ""; };
    // from the radiology center, not filed yet: [rel, type, size, date, sub, w, h, imageId, hasPreview, 2 = waiting in the inbox, link, dateAdded]
    const cin = (S.cin || []).map(r => {
      const y = /^\d{4}/.test(r.d) ? r.d.slice(0, 4) : /^\d{4}/.test(r.at) ? r.at.slice(0, 4) : String(new Date().getFullYear());
      const kp = /\.kpz$/i.test(r.fn);   // a sensor X-ray from another clinic PC
      const pic = kp || /^image\//.test(r.mime) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(r.fn);
      const t = pic ? "i" : (/pdf/i.test(r.mime) || /\.pdf$/i.test(r.fn)) ? "p" : "o";
      return {n: r.n, y, at: r.at, row: ["⏳/" + (kp ? r.fn.replace(/\.kpz$/i, ".jpg") : r.fn || "أشعة"), t, r.s, r.d || "", "", 0, 0, pic ? "c:" + r.id : "", pic ? 1 : 0, 2, "c:" + r.id, stamp(r.at)]};
    });
    const phone = S.phone.map(r => ({n: r.n, y: r.y, at: r.at,
      row: ["📱/" + (r.fn || "صورة.jpg"), "i", r.s || 0, r.d || "", "", r.w || 0, r.h || 0, r.id, 1, 1, "", stamp(r.at)]}));
    for (const r of phone.concat(cin).sort((a, b) => (a.at || "").localeCompare(b.at || ""))) {
      const k = nk(r.n) + "|" + r.y;
      let p = by.get(k);
      if (!p) {
        let h = 0; for (const ch of k) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        p = {i: "m" + h.toString(16), y: r.y, c: "", n: r.n, f: []};
        by.set(k, p);
        let at = D.patients.findIndex(q => q.y === r.y && q.n.localeCompare(r.n, "ar") > 0);
        if (at < 0) { const lastSame = D.patients.map(q => q.y).lastIndexOf(r.y); at = lastSame >= 0 ? lastSame + 1 : D.patients.findIndex(q => /^\d+$/.test(q.y) && q.y < r.y); }
        at < 0 ? D.patients.push(p) : D.patients.splice(at, 0, p);
      }
      // [rel, type, size, date, sub, w, h, imageId, hasPreview, addedOnDrive, link, dateAdded]
      p.f.push(r.row);
      if (!D.years.includes(r.y)) { D.years.push(r.y); D.years.sort((a, b) => (/^\d+$/.test(b) - /^\d+$/.test(a)) || b.localeCompare(a)); }
    }
    return D;
  }
  api.data = local => merge(local || S.I.data);
  api.ignore = () => (S && S.I && S.I.ignore) || [];
  api.notices = () => (S && S.I && S.I.notices) || null;   // the 🔔 list, made on the clinic PC
  api.stale = () => !S || !!S.stale;
  api.has = id => !!S && (id.startsWith("c:") || !!S.bimg[id] || S.files.has(id + ".t") || S.files.has(id + ".p"));
  api.dels = () => (S && S.dels) || [];
  api.requestDelete = async rel => {   // the clinic PC moves the original to its Recycle Bin within a few minutes
    await f(API + "?fields=id", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({
      name: "delete-request.json", parents: [S.root], appProperties: {xr: "del"},
      description: JSON.stringify({rel, at: new Date().toISOString(), by: ls.get("gmail", "")})})});
    if (S.dels) S.dels.push(rel);
  };
  api.movs = () => (S && S.movs) || [];
  api.requestMove = async (rel, to) => {   // the clinic PC moves the original to the other patient's folder
    await f(API + "?fields=id", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({
      name: "move-request.json", parents: [S.root], appProperties: {xr: "mv"},
      description: JSON.stringify({rel, to, at: new Date().toISOString(), by: ls.get("gmail", "")})})});
    if (S.movs) S.movs.push([rel, to]);
  };
  api.rens = () => (S && S.rens) || [];
  api.requestRename = async (rels, from, y, c, to) => {   // the clinic PC renames the patient's folder
    const meta = {name: "rename-request.json", parents: [S.root], appProperties: {xr: "rn"},
      description: JSON.stringify({from, y, c, to, at: new Date().toISOString(), by: ls.get("gmail", "")})};
    const b = "xrb" + Math.random().toString(36).slice(2);
    const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`, JSON.stringify(meta),
      `\r\n--${b}\r\nContent-Type: application/json\r\n\r\n`, JSON.stringify({rels}), `\r\n--${b}--`]);
    await f(UP + "?uploadType=multipart&fields=id", {method: "POST", headers: {"Content-Type": "multipart/related; boundary=" + b}, body});
    if (S.rens) S.rens.push([from, y, c, to]);
  };
  api.movePhone = async (id, to) => {        // a phone-added picture: only its record on Drive changes
    const fid = S.files.get(id + ".p"), r = S.phone.find(x => x.id === id);
    if (!fid || !r) throw new Error("مش لاقي الصورة على درايف");
    const rec = Object.assign({}, r, {n: to}); delete rec.id;
    await f(`${API}/${fid}?fields=id`, {method: "PATCH", headers: {"Content-Type": "application/json"}, body: JSON.stringify({description: JSON.stringify(rec)})});
    r.n = to;
  };
  /* sketches of every archive picture + every phone-added one: finds an X-ray that is already in the archive */
  api.sketches = async () => {
    const out = [];
    if (S && S.fpKey) {
      const j = await cached(S.fpKey, async () => (await f(`${API}/${S.fpKey.split(":")[1]}?alt=media`)).json()).catch(() => null);
      if (j && j.s) for (const id in j.s) out.push([id, j.s[id]]);
    }
    if (S) for (const r of S.phone) if (r.fp) out.push([r.id, r.fp]);
    return out;
  };
  const sig = () => S ? [S.idxKey, S.files.length || S.files.size, S.phone.map(r => r.id + r.n).join(), (S.dels || []).join(), (S.movs || []).join(), (S.rens || []).join(), (S.cin || []).map(r => r.id).join()].join("|") : "";

  /* start-up: returns false when the page is going to Google for a fresh sign-in */
  api.boot = async (ret, lite) => {
    if (ret && ret.error && !tok() && !lite) throw Object.assign(new Error(ret.error), {auth: true, need: true});
    if (!tok()) {
      if (navigator.onLine && api.canTrySilent() && !(ret && ret.error)) return api.auth(false);
      S = await loadCached();
      if (S) return true;
      throw Object.assign(new Error("auth"), {auth: true, need: true});
    }
    try {
      S = await load();
      if (!ls.get("gmail")) f("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)").then(r => r.json()).then(j => ls.set("gmail", j.user.emailAddress)).catch(() => {});
    } catch (e) {
      if (e.noroot) throw e;
      S = await loadCached();
      if (!S) throw e;
    }
    return true;
  };
  /* check Drive for news (called every minute) */
  api.poll = async () => {
    if (!tok() || !navigator.onLine) return false;
    const before = sig();
    try { S = await load(); } catch (e) { return false; }
    if (sig() !== before && api.onData) api.onData();
    return true;
  };

  /* ---- pictures: object URLs, from the device cache first, then from Drive */
  const mem = new Map();
  let imgC = null;
  const imgCache = () => imgC || (imgC = (self.caches ? caches.open("xr-img") : Promise.reject()).catch(() => null));
  async function fetchImg(id, k) {
    if (id.startsWith("c:")) return api.inboxBlob(id.slice(2));
    const b = S.bimg[id];
    if (b) {
      let [o, l] = k === "t" ? [b[2], b[3]] : [b[0], b[1]];
      if (!l) [o, l] = k === "t" ? [b[0], b[1]] : [b[2], b[3]];
      const start = S.base0 + o;
      return new Blob([await queue(() => range(S.base, start, start + l - 1))], {type: "image/webp"});
    }
    const fid = S.files.get(id + "." + k) || S.files.get(id + "." + (k === "t" ? "p" : "t"));
    if (!fid) throw new Error("missing");
    return queue(async () => (await f(`${API}/${fid}?alt=media`)).blob());
  }
  api.url = (id, k) => {
    const key = id + "." + k;
    let p = mem.get(key);
    if (p) return p;
    p = (async () => {
      const c = id.startsWith("c:") ? null : await imgCache(), ck = "https://xr.cache/img/" + key;   // a center original stays in memory only
      const hit = c && await c.match(ck);
      const blob = hit ? await hit.blob() : await fetchImg(id, k);
      if (c && !hit) c.put(ck, new Response(blob, {headers: {"Content-Type": blob.type || "image/webp"}})).catch(() => {});
      return URL.createObjectURL(blob);
    })();
    mem.set(key, p);
    p.catch(e => { mem.delete(key); if (e && e.auth && api.onAuthLost) api.onAuthLost(); });
    return p;
  };

  /* a picture's address only when it is already on this device (no download) */
  api.kept = async (id, k) => {
    const key = id + "." + k;
    if (mem.has(key)) return mem.get(key).catch(() => "");
    if (id.startsWith("c:")) return "";
    const c = await imgCache();
    const hit = c && await c.match("https://xr.cache/img/" + key);
    if (!hit) return "";
    const p = hit.blob().then(b => URL.createObjectURL(b));
    mem.set(key, p);
    return p;
  };

  /* ---- keep EVERY picture on this device, so nothing is ever black / waiting to load:
     1) all the small pictures, from the one thumbnails file, in a few big pieces;
     2) the small pictures added since (one by one);
     3) then the big pictures (opening an X-ray), from the base file in big pieces, while there is room.
     Runs in the background; what is already kept is skipped, so later runs only fetch what is new. */
  const IMGK = "https://xr.cache/img/";
  let pf = null;
  api.prefetch = onProg => {
    if (pf) return pf;
    pf = (async () => {
      if (!S || S.stale || !tok()) return;
      const c = await imgCache();
      if (!c) return;
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
      const have = new Set((await c.keys()).map(r => r.url.slice(IMGK.length)));
      const ids = new Set();   // only pictures that are in the archive now (not ones deleted since)
      for (const p of merge(S.I.data).patients) for (const f of p.f) if (f[7] && !String(f[7]).startsWith("c:") && api.has(f[7])) ids.add(f[7]);
      const total = ids.size;
      let done = 0, pDone = 0, pTotal = 0;
      const prog = (stage) => onProg && onProg({stage, done, total, pDone, pTotal});
      const put = (key, blob) => c.put(IMGK + key, new Response(blob, {headers: {"Content-Type": "image/webp"}})).catch(() => {});
      // big pieces of one file: [[key, start, length], …] -> kept in the cache
      async function pieces(fileId, list, base, maxBytes) {
        list.sort((a, b) => a[1] - b[1]);
        const groups = [];
        for (const e of list) {
          const g = groups[groups.length - 1];
          if (g && e[1] - g.end < 65536 && e[1] + e[2] - g.start <= maxBytes) { g.items.push(e); g.end = e[1] + e[2]; }
          else groups.push({start: e[1], end: e[1] + e[2], items: [e]});
        }
        let gi = 0;
        const worker = async () => {
          while (gi < groups.length) {
            const g = groups[gi++];
            let buf;
            for (let a = 0; a < 4 && !buf; a++) {
              try { buf = await range(fileId, base + g.start, base + g.end - 1); }
              catch (e) { if (e.auth) throw e; await new Promise(r => setTimeout(r, 1500 * (a + 1))); }
            }
            if (!buf) continue;
            for (const [key, s, l] of g.items) {
              await put(key, new Blob([buf.slice(s - g.start, s - g.start + l)], {type: "image/webp"}));
              have.add(key);
              if (key.endsWith(".t")) done++; else pDone++;
            }
            prog(key0(g));
          }
        };
        const key0 = g => g.items[0][0].endsWith(".t") ? "t" : "p";
        await Promise.all([worker(), worker()]);
      }
      for (const id of ids) if (have.has(id + ".t")) done++;
      prog("t");
      // 1) small pictures from the thumbnails file
      const tb = S.I && S.I.tbase;
      if (tb && done < total) {
        const th = await cached("tbase:" + tb, async () => {
          const head = new Uint8Array(await range(tb, 0, 11));
          if (new TextDecoder().decode(head.slice(0, 8)) !== "XRPACK1\n") throw new Error("tbase");
          const n = new DataView(head.buffer).getUint32(8, true);
          const j = JSON.parse(new TextDecoder().decode(await range(tb, 12, 12 + n - 1)));
          return {img: j.img, base0: 12 + n};
        }).catch(() => null);
        if (th) {
          const list = [];
          for (const id of ids) if (!have.has(id + ".t") && th.img[id]) list.push([id + ".t", th.img[id][0], th.img[id][1]]);
          if (list.length) await pieces(tb, list, th.base0, 4 << 20);
        }
      }
      // 2) the rest of the small pictures, one by one
      const rest = [...ids].filter(id => !have.has(id + ".t"));
      let ri = 0;
      const one = async () => {
        while (ri < rest.length) {
          const id = rest[ri++];
          try { await api.url(id, "t"); have.add(id + ".t"); done++; prog("t"); } catch (e) { if (e && e.auth) throw e; }
        }
      };
      await Promise.all([one(), one(), one(), one()]);
      prog("tdone");
      // 3) the big pictures (opening an X-ray): from the base file, when the device has room for them
      let room = true;
      try {
        if (navigator.storage && navigator.storage.estimate) {
          const e = await navigator.storage.estimate();
          room = !e.quota || e.quota - (e.usage || 0) > 600 * 1048576;
        }
      } catch (e) {}
      if (room && S.base) {
        const list = [];
        for (const id of ids) { const b = S.bimg[id]; if (b && b[1] && !have.has(id + ".p")) list.push([id + ".p", b[0], b[1]]); }
        pTotal = list.length;
        if (list.length) await pieces(S.base, list, S.base0, 8 << 20);
        for (const id of ids) {
          if (S.bimg[id] || have.has(id + ".p") || !S.files.has(id + ".p")) continue;
          try { await api.url(id, "p"); } catch (e) { if (e && e.auth) throw e; }
        }
      }
      prog("all");
    })().catch(() => {}).finally(() => { pf = null; });
    return pf;
  };

  /* ---- adding / removing (phones, tablets, any PC) */
  api.upload = async (meta, blob) => {
    meta = Object.assign({parents: [S.imgF]}, meta);
    const b = "xrb" + Math.random().toString(36).slice(2);
    const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`, JSON.stringify(meta),
      `\r\n--${b}\r\nContent-Type: ${blob.type || "image/jpeg"}\r\n\r\n`, blob, `\r\n--${b}--`]);
    const r = await f(UP + "?uploadType=multipart&fields=id", {method: "POST", headers: {"Content-Type": "multipart/related; boundary=" + b}, body});
    return (await r.json()).id;
  };
  api.remove = async id => {
    for (const k of ["p", "t"]) {
      const fid = S.files.get(id + "." + k);
      if (fid) await f(`${API}/${fid}?fields=id`, {method: "PATCH", headers: {"Content-Type": "application/json"}, body: JSON.stringify({trashed: true})});
    }
  };
  return api;
})();

function startApp() {
"use strict";
const D = window.XDATA;
const $ = s => document.querySelector(s);
let appFresh = false;   // set by the "anything new?" check at the end
if (!D) {
  document.body.innerHTML = '<p style="padding:30px;font-family:Tahoma">ملف data.js مش موجود — شغّل «rebuild.bat» الأول.</p>';
  return;
}

/* ---------- helpers ---------- */
const AR = {"أ":"ا","إ":"ا","آ":"ا","ٱ":"ا","ى":"ي","ئ":"ي","ؤ":"و","ة":"ه"};
const norm = s => (s || "").toLowerCase()
  .replace(/[ً-ٰٟـ]/g, "")
  .replace(/[أإآٱىئؤة]/g, c => AR[c])
  .replace(/[٠-٩]/g, d => d.charCodeAt(0) - 1632)
  .replace(/[۰-۹]/g, d => d.charCodeAt(0) - 1776)
  .replace(/\s+/g, " ").trim();
const num = n => String(n).replace(/\d/g, d => "٠١٢٣٤٥٦٧٨٩"[d]);
const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB";
const esc = s => String(s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const VER = (D.built || "").replace(/\D/g, "");
const KIND = {p:"📄", v:"🎞️", a:"🗜️", o:"📎", i:"🖼️", l:"🔗"};
const KIND_NAME = {p:"ملف PDF", v:"فيديو", a:"ملف مضغوط", o:"ملف", l:"لينك أشعة (مقطعية مثلاً)"};
const linkOf = f => (f[F.t] === "l" && /^https?:\/\//i.test(f[10] || "")) ? f[10] : "";
const store = {
  get(k, d) { try { const v = localStorage.getItem("xr." + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("xr." + k, JSON.stringify(v)); } catch (e) {} }
};

// file record: [rel, type, size, date, sub, w, h, thumbId, hasPreview]
const F = {rel:0, t:1, s:2, d:3, sub:4, w:5, h:6, th:7, pv:8, ad:11};
const addedTxt = f => { const a = f[F.ad]; if (!a) return ""; const [d, t] = a.split(" "); const [y, m, dd] = d.split("-"); return num(+dd + "/" + +m + "/" + y) + (t ? " " + num(t) : ""); };
// Standalone mode: images are embedded inside this very file (window.XIMG = {t:{id:base64}, p:{id:base64}})
// Pack mode: images live in one big archive file and are read lazily, slice by slice (tiny memory use)
const PK = window.XPACK || null;
const pkCache = new Map();
const pkUrl = (id, k) => {
  const e = PK.img[id]; if (!e || !e[k + 1]) return "";
  const key = id + k; let u = pkCache.get(key);
  if (!u) { u = URL.createObjectURL(PK.file.slice(PK.base + e[k], PK.base + e[k] + e[k + 1], "image/webp")); pkCache.set(key, u); }
  return u;
};
const EMB = window.XIMG || (PK ? {t: {}, p: {}} : null);
const DU = "data:image/webp;base64,";
const thUrl = f => !f[F.th] ? "" : PK ? (pkUrl(f[F.th], 2) || pkUrl(f[F.th], 0)) : EMB
  ?(EMB.t[f[F.th]] ? DU + EMB.t[f[F.th]] : (EMB.p && EMB.p[f[F.th]] ? DU + EMB.p[f[F.th]] : ""))   // light edition: no thumbs, use previews
  : `thumbs/${f[F.th]}.webp?v=${VER}`;
const pvUrl = f => !(f[F.th] && f[F.pv]) ? "" : PK ? pkUrl(f[F.th], 0) : EMB ? (EMB.p && EMB.p[f[F.th]] ? DU + EMB.p[f[F.th]] : "") : `previews/${f[F.th]}.webp?v=${VER}`;
const origUrl = (f, dl) => "orig/" + f[F.rel].split("#")[0].split("/").map(encodeURIComponent).join("/") + (dl ? "?dl=1" : "");
const isPic = f => f[F.t] === "i" || f[F.t] === "g";   // g = a rendered PDF page
const baseName = f => f[F.rel].split("/").pop();

/* ---------- pictures kept on Google Drive ---------- */
const GDRIVE = window.XGD_MODE === "drive";            // whole archive from Drive (phones / tablets)
const GDON = GDRIVE || window.XGD_MODE === "merge";   // local archive + what was added from phones
const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const gdImg = f => GDON && !!f[F.th] && (GDRIVE || f[9] === 1 || f[9] === 2);
const WAIT_TXT = "⏳ من مركز الأشعة — هتتحفظ في الأرشيف أول ما كمبيوتر العيادة يشتغل";
const thSrc = f => gdImg(f) ? `src="${BLANK}" data-gd="${f[F.th]}"` : `src="${thUrl(f)}"`;
const gdObs = "IntersectionObserver" in window ? new IntersectionObserver(es => {
  for (const e of es) if (e.isIntersecting) { gdObs.unobserve(e.target); gdLoad(e.target); }
}, {rootMargin: "3000px"}) : null;
function gdLoad(im) {
  const id = im.dataset.gd; if (!id) return;
  delete im.dataset.gd;
  XGD.url(id, "t").then(u => { im.src = u; }).catch(() => { im.alt = "⚠"; im.classList.add("gderr"); });
}
function hydrate(box) {
  if (!GDON) return;
  // a picture already kept on this device shows at once; only the others wait until they come near the screen
  box.querySelectorAll("img[data-gd]").forEach(im => {
    const id = im.dataset.gd;
    XGD.kept(id, "t").then(u => {
      if (u && im.dataset.gd === id) { delete im.dataset.gd; im.src = u; }
      else if (im.dataset.gd) gdObs ? gdObs.observe(im) : gdLoad(im);
    });
  });
}

/* ---------- data prep ---------- */
let P = D.patients;
let byId = {};
let totalFiles = 0;
/* deleted X-rays disappear at once, before the clinic PC has removed the originals and rebuilt the index */
const pendingDel = () => { const o = store.get("dels", {}); const now = Date.now(); for (const k in o) if (now - o[k] > 3 * 86400000) delete o[k]; return o; };
/* moved X-rays show under the new patient at once, before the clinic PC has moved the originals */
const pendingMov = () => { const o = store.get("movs", {}); const now = Date.now(); for (const k in o) if (now - o[k].at > 3 * 86400000) delete o[k]; return o; };
/* a corrected patient name shows at once, before the clinic PC has renamed the folder */
const pendingRen = () => { const o = store.get("rens", {}); const now = Date.now(); for (const k in o) if (now - o[k].at > 3 * 86400000) delete o[k]; return o; };
function applyRenames() {
  const pend = pendingRen(), pts = D.patients;
  const same = (p, y, c, n) => p.y === y && (p.c || "") === (c || "") && norm(p.n) === norm(n);
  if (Object.keys(pend).length) {   // the PC renamed it (the old name is gone from the index) -> forget it
    for (const k in pend) { const r = pend[k]; if (!pts.some(p => same(p, r.y, r.c, r.from))) delete pend[k]; }
    store.set("rens", pend);
  }
  const list = (GDON ? XGD.rens() : []).concat(Object.values(pend).map(r => [r.from, r.y, r.c, r.to]));
  for (const [from, y, c, to] of list) {
    const src = pts.find(p => same(p, y, c, from));
    if (!src || norm(from) === norm(to)) { if (src) src.n = to; continue; }
    const dst = pts.find(p => p !== src && same(p, y, c, to));
    if (dst) { dst.f = dst.f.concat(src.f); src.f = []; } else src.n = to;
  }
  D.patients = pts.filter(p => p.f.length);
}
function applyMoves() {
  applyRenames();
  const pend = pendingMov(), to = new Map();
  if (Object.keys(pend).length) {   // the PC moved it (the old place is gone from the index) -> forget it
    const have = new Set(); for (const p of D.patients) for (const f of p.f) have.add(f[F.rel].replace(/#p\d+$/, ""));
    for (const k in pend) if (!have.has(k)) delete pend[k];
    store.set("movs", pend);
  }
  for (const [rel, n] of (GDON ? XGD.movs() : [])) to.set(rel, n);
  for (const k in pend) to.set(k, pend[k].n);
  if (!to.size) return;
  const pts = D.patients, find = (n, y) => pts.find(q => q.y === y && !q.c && norm(q.n) === norm(n));
  for (const p of pts.slice()) {
    const keep = [];
    for (const f of p.f) {
      const n = to.get(f[F.rel].replace(/#p\d+$/, ""));
      if (!n || norm(n) === norm(p.n)) { keep.push(f); continue; }
      const y = p.y;
      let q = find(n, y);
      if (!q) {
        let h = 0; for (const ch of norm(n) + "|" + y) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        q = {i: "v" + h.toString(16), y, c: "", n, f: []};
        const at = pts.findIndex(x => x.y === y && x.n.localeCompare(n, "ar") > 0);
        at < 0 ? pts.push(q) : pts.splice(at, 0, q);
      }
      q.f.push(f);
    }
    p.f = keep;
  }
  D.patients = pts.filter(p => p.f.length);
}
function ingest() {
  const pend = pendingDel();
  if (Object.keys(pend).length) {   // already gone from the index (the PC removed it) -> forget it, so the same file can come back
    const have = new Set(); for (const p of P) for (const f of p.f) have.add(f[F.rel].replace(/#p\d+$/, ""));
    for (const k in pend) if (!have.has(k)) delete pend[k];
    store.set("dels", pend);
  }
  const gone = new Set([...(GDON ? XGD.dels() : []), ...Object.keys(pend)]);
  if (gone.size) {
    for (const p of P) if (p.f.some(f => gone.has(f[F.rel]) || gone.has(f[F.rel].replace(/#p\d+$/, "")))) p.f = p.f.filter(f => !gone.has(f[F.rel]) && !gone.has(f[F.rel].replace(/#p\d+$/, "")));
    P = D.patients = P.filter(p => p.f.length);
  }
  applyMoves();
  P = D.patients;
  byId = {}; totalFiles = 0;
  for (const p of P) {
    byId[p.i] = p;
    totalFiles += p.f.length;
    p.nImg = p.f.filter(isPic).length;
    p.hay = norm([p.n, p.c, p.y, ...p.f.map(baseName)].join(" "));
    p.cover = p.f.find(f => f[F.th]) || null;
    p.last = p.f.reduce((m, f) => f[F.d] > m ? f[F.d] : m, "");
    p.lastAdd = p.f.reduce((m, f) => (f[F.ad] || "") > m ? f[F.ad] : m, "");
  }
}
ingest();

let serverOK = false;
const state = Object.assign({year: "all", q: "", sort: "name", origOn: true}, store.get("state", {}));
state.q = ""; // don't restore old search text
let shown = 5000;   // every patient at once (no waiting at the bottom of «الكل» for more to appear)
const PAGE = 5000;

/* ---------- list view ---------- */
const el = {
  q: $("#q"), clr: $("#clr"), years: $("#years"), count: $("#count"), sort: $("#sort"),
  list: $("#list"), more: $("#more"), mode: $("#mode"), foot: $("#foot"),
};
if (!el.sort.querySelector('option[value="added"]')) {   // newest addition to the archive first (not the X-ray's own date)
  const o = document.createElement("option"); o.value = "added"; o.textContent = "آخر إضافة";
  el.sort.insertBefore(o, el.sort.querySelector('option[value="new"]'));
}

function filtered(ignoreYear) {
  const toks = norm(state.q).split(" ").filter(Boolean);
  return P.filter(p => (ignoreYear || state.year === "all" || p.y === state.year) && toks.every(t => p.hay.includes(t)));
}

function sorted(arr) {
  const a = arr.slice();
  // the year folder comes first: the files' own dates are often the day they were copied (old years show as 2024/2026)
  const yr = p => /^\d+$/.test(p.y) ? +p.y : 0;   // "periapicals" etc. at the end
  if (state.sort === "added") a.sort((x, y) => y.lastAdd.localeCompare(x.lastAdd));   // the rest keep the years' order
  else if (state.sort === "new") a.sort((x, y) => (yr(y) - yr(x)) || y.last.localeCompare(x.last));
  else if (state.sort === "old") a.sort((x, y) => ((yr(x) || 1e9) - (yr(y) || 1e9)) || x.last.localeCompare(y.last));
  else if (state.sort === "files") a.sort((x, y) => y.f.length - x.f.length);
  return a; // default order from build = year desc, name
}

function renderYears() {
  const base = filtered(true);
  const counts = {};
  for (const p of base) counts[p.y] = (counts[p.y] || 0) + 1;
  const mk = (key, label, n) => `<button type="button" data-y="${esc(key)}" class="${state.year === key ? "on" : ""}${n ? "" : " zero"}">${esc(label)}<small>${num(n)}</small></button>`;
  el.years.innerHTML = mk("all", "الكل", base.length) + D.years.map(y => mk(y, /^\d+$/.test(y) ? num(y) : y, counts[y] || 0)).join("");
}

function cardHTML(p) {
  const img = p.cover ? `<img loading="lazy" decoding="async" ${thSrc(p.cover)} alt="">` : `<span class="ph">${p.f[0] ? KIND[p.f[0][F.t]] : "🖼️"}</span>`;
  const parts = [/^\d+$/.test(p.y) ? num(p.y) : p.y];
  if (p.c) parts.push(p.c);
  const nImg = p.nImg ? `${num(p.nImg)} صورة` : "";
  const other = p.f.length - p.nImg;
  return `<button type="button" class="card" data-id="${p.i}">
    <div class="cover">${img}<span class="badge">${num(p.f.length)} ملف</span></div>
    <div class="meta"><div class="nm">${esc(p.n)}</div><div class="sm">${esc(parts.join(" · "))}${nImg ? " · " + nImg : ""}${other && p.nImg ? " + " + num(other) : ""}</div>${state.sort === "added" && p.lastAdd ? `<div class="sm" style="opacity:.75">اتضافت ${addedTxt([,,,,,,,,,,, p.lastAdd])}${p.f.some(f => f[9] === 2) ? " · ⏳ من المركز" : ""}</div>` : ""}</div>
  </button>`;
}

let curList = [];
function renderList(reset) {
  if (reset) shown = PAGE;
  curList = sorted(filtered(false));
  renderYears();
  el.count.textContent = curList.length ? `${num(curList.length)} مريض/مجموعة` : "";
  if (!curList.length) {
    el.list.innerHTML = `<div class="empty">مفيش نتائج${state.q ? " للبحث «" + esc(state.q) + "»" : ""}</div>`;
    el.more.hidden = true;
    return;
  }
  const part = curList.slice(0, shown);
  el.list.innerHTML = part.map(cardHTML).join("");
  hydrate(el.list);
  el.more.hidden = shown >= curList.length;
}

el.q.addEventListener("input", () => {
  state.q = el.q.value;
  el.clr.hidden = !state.q;
  clearTimeout(el.q._t);
  el.q._t = setTimeout(() => renderList(true), 120);
});
el.clr.addEventListener("click", () => { el.q.value = ""; state.q = ""; el.clr.hidden = true; renderList(true); el.q.focus(); });
el.years.addEventListener("click", e => {
  const b = e.target.closest("button[data-y]"); if (!b) return;
  state.year = b.dataset.y; store.set("state", {year: state.year, sort: state.sort, origOn: state.origOn});
  renderList(true); window.scrollTo(0, 0);
});
el.sort.addEventListener("change", () => { state.sort = el.sort.value; store.set("state", {year: state.year, sort: state.sort, origOn: state.origOn}); renderList(true); });
el.list.addEventListener("click", e => {
  const c = e.target.closest(".card"); if (!c) return;
  pPushed = true;
  location.hash = "#/p/" + c.dataset.id;
});
el.more.firstElementChild.addEventListener("click", () => { shown += PAGE; renderList(false); });
if ("IntersectionObserver" in window) {
  new IntersectionObserver(es => { if (es[0].isIntersecting && !el.more.hidden) { shown += PAGE; renderList(false); } }, {rootMargin: "600px"}).observe(el.more);
}

/* ---------- patient view ---------- */
const V = {list: $("#listView"), patient: $("#patientView"), viewer: $("#viewer")};
let curP = null, listScroll = 0;

function showList() {
  if (!V.list.hidden && V.patient.hidden) return;
  V.patient.hidden = true; V.list.hidden = false; curP = null;
  document.title = "أرشيف الأشعة";
  window.scrollTo(0, listScroll);
}

function showPatient(p) {
  if (curP === p && !V.patient.hidden) return;
  if (!V.list.hidden) listScroll = window.scrollY;
  curP = p;
  V.list.hidden = true; V.patient.hidden = false;
  document.title = p.n + " — أرشيف الأشعة";
  $("#pname").textContent = p.n;
  const bits = [/^\d+$/.test(p.y) ? num(p.y) : p.y];
  if (p.c) bits.push(p.c);
  bits.push(num(p.f.length) + " ملف");
  $("#pmeta").textContent = bits.join(" · ");
  let html = "", lastSub = null, open = false;
  p.f.forEach((f, i) => {
    const sub = f[F.sub];
    if (sub !== lastSub || i === 0) {
      if (open) html += "</div>";
      if (sub) html += `<div class="grp">📁 ${esc(sub)}</div>`;
      html += '<div class="tiles">'; open = true; lastSub = sub;
    }
    const t = f[F.t];
    const inner = f[F.th] ? `<img loading="lazy" decoding="async" ${thSrc(f)} alt="">` : `<span class="kind">${KIND[t] || "📎"}</span>`;
    html += `<button type="button" class="tile" data-i="${i}"><div class="cover">${inner}</div><div class="tn">${f[9] === 2 ? "⏳ " : f[9] ? "📱 " : ""}${esc(baseName(f))}</div>${f[F.ad] ? `<div class="tn" style="opacity:.65;font-size:.72rem">اتضافت ${addedTxt(f)}</div>` : ""}</button>`;
  });
  if (open) html += "</div>";
  $("#files").innerHTML = html;
  hydrate($("#files"));
  window.scrollTo(0, 0);
}
$("#files").addEventListener("click", e => {
  const t = e.target.closest(".tile"); if (!t || !curP) return;
  vPushed = true;
  location.hash = `#/p/${curP.i}/${t.dataset.i}`;
});
// "back" goes back in the history only over steps made inside this page; after a refresh (or a link straight
// to a patient / an X-ray) it replaces the address instead, so it can never land on the same X-ray again
let pPushed = false;
$("#back").addEventListener("click", () => {
  if (pPushed) { pPushed = false; history.back(); }
  else { history.replaceState(null, "", "#/"); route(); }
});

/* ---------- viewer ---------- */
const stage = $("#stage"), vimg = $("#vimg"), vvid = $("#vvid"), vother = $("#vother");
const view = {s: 1, x: 0, y: 0, r: 0, inv: false, bri: 100, con: 100};
let vIdx = -1, vPushed = false, loadTok = 0;

function applyT() {
  vimg.style.transform = `translate(${view.x}px,${view.y}px) rotate(${view.r}deg) scale(${view.s})`;
  vimg.style.filter = `brightness(${view.bri}%) contrast(${view.con}%)${view.inv ? " invert(1)" : ""}`;
  $("#inv").classList.toggle("on", view.inv);
}
function resetView(keepFilters) {
  view.s = 1; view.x = 0; view.y = 0; view.r = 0;
  if (!keepFilters) { view.inv = false; view.bri = 100; view.con = 100; $("#bri").value = 100; $("#con").value = 100; }
  applyT();
}

function openViewer(p, i) {
  if (i < 0 || i >= p.f.length) return;
  V.viewer.hidden = false;
  document.body.style.overflow = "hidden";
  showFile(p, i);
}
function closeViewerUI() {
  if (V.viewer.hidden) return;
  V.viewer.hidden = true; document.body.style.overflow = "";
  vvid.pause(); vvid.removeAttribute("src"); vimg.removeAttribute("src"); vIdx = -1;
  if (pendingData) setTimeout(applyData, 0);
}

/* new X-rays arrived from Drive: refresh the lists, but never under the user's fingers in the viewer */
let pendingData = false;
function applyData() {
  if (!V.viewer.hidden) { pendingData = true; return; }
  pendingData = false;
  const nd = XGD.data(GDRIVE ? null : window.XLOCAL);
  D.years = nd.years; D.built = nd.built || D.built;
  P = D.patients = nd.patients;
  ingest();
  renderList(false);
  footText();
  if (window.__bell) window.__bell();
  if (curP && !V.patient.hidden) { const id = curP.i; curP = null; if (byId[id]) showPatient(byId[id]); else location.hash = "#/"; }
}
function setQuality(txt, cls) { const q = $("#vquality"); q.textContent = txt; q.className = "chip " + (cls || ""); }

function showFile(p, i) {
  vIdx = i;
  const f = p.f[i], t = f[F.t], tok = ++loadTok;
  $("#vname").textContent = p.n;
  $("#vinfo").textContent = `${num(i + 1)}/${num(p.f.length)} · ${f[F.d]}${f[F.ad] ? ` · اتضافت ${addedTxt(f)}` : ""} · ${fmtSize(f[F.s])}${f[F.w] ? ` · ${num(f[F.w])}×${num(f[F.h])}` : ""} · ${baseName(f)}`;
  $("#vprev").disabled = i === 0;
  $("#vnext").disabled = i === p.f.length - 1;
  vvid.hidden = true; vvid.pause(); vimg.hidden = true; vother.hidden = true;
  $("#vtools").style.visibility = (t === "i" || t === "g") ? "visible" : "hidden";
  $("#openOrig").hidden = true;
  const useOrig = serverOK && state.origOn && t === "i";
  $("#origBtn").classList.toggle("on", state.origOn);
  $("#origBtn").hidden = !serverOK || t === "g" || !!f[9];
  gdDel.hidden = gdMove.hidden = !canDelete(f);

  if ((t === "i" || t === "g") && gdImg(f)) {
    resetView(true);
    vimg.hidden = false;
    vimg.onerror = null;
    vimg.src = BLANK;
    setQuality("جاري التحميل…", "warn");
    let gotPv = false;
    XGD.url(f[F.th], "t").then(u => { if (tok === loadTok && !gotPv) vimg.src = u; }).catch(() => {});
    XGD.url(f[F.th], "p").then(u => { if (tok === loadTok) { gotPv = true; vimg.src = u; setQuality(t === "g" ? "صفحة PDF" : f[9] === 2 ? WAIT_TXT : (f[9] ? "📱 نسخة العرض" : "معاينة"), "warn"); } })
      .catch(() => {
        if (tok !== loadTok) return;
        if (f[9] === 2 && navigator.onLine) {   // the clinic PC has just taken it into the archive
          setQuality("✔ اتحفظت في الأرشيف — هتظهر هنا خلال دقيقة", "ok");
          XGD.poll().then(() => { if (V.viewer.hidden) applyData(); }).catch(() => {});
        } else setQuality(navigator.onLine ? "الصورة ما اتحملتش" : "مفيش إنترنت", "warn");
      });
  } else if (t === "i" || t === "g") {
    resetView(true);
    vimg.hidden = false;
    const low = pvUrl(f) || thUrl(f);
    $("#openOrig").textContent = t === "g" ? "فتح الـPDF" : "فتح";
    vimg.onerror = () => {   // preview folder deleted (light version) -> fall back to thumbnail
      vimg.onerror = null;
      if (tok === loadTok && thUrl(f) && !vimg.src.includes("/thumbs/")) { vimg.src = thUrl(f); setQuality("مصغّرة", "warn"); }
    };
    vimg.src = low;
    setQuality(t === "g" ? "صفحة PDF" : (pvUrl(f) ? "معاينة" : "مصغّرة"), "warn");
    if (serverOK) {
      $("#openOrig").hidden = false; $("#openOrig").href = origUrl(f);
      if (useOrig) {
        setQuality("جاري تحميل الأصلية…", "");
        const im = new Image();
        im.onload = () => { if (tok === loadTok) { vimg.src = im.src; setQuality("الأصلية", "ok"); } };
        im.onerror = () => { if (tok === loadTok) setQuality(pvUrl(f) ? "معاينة" : "مصغّرة", "warn"); };
        im.src = origUrl(f);
      }
    } else if (!pvUrl(f)) {
      setQuality(EMB ? "مصغّرة (النسخة الخفيفة)" : "مصغّرة — شغّل البرنامج على الكمبيوتر للأصلية", "warn");
    }
  } else if (f[9] === 2) {   // a PDF / file the center sent, not filed yet: open it straight from the inbox
    setQuality(WAIT_TXT, "warn");
    vother.hidden = false;
    vother.innerHTML = `<div class="kind">${KIND[t] || "📎"}</div><div>${KIND_NAME[t] || "ملف"}</div><div class="muted" style="direction:ltr;word-break:break-all">${esc(baseName(f))}</div><button type="button" id="cinOpen">${t === "p" ? "فتح الـPDF" : "فتح الملف"}</button>`;
    const w = $("#cinOpen");
    w.onclick = async () => {
      w.disabled = true; w.textContent = "جاري التحميل…";
      try {
        const u = URL.createObjectURL(await XGD.inboxBlob(f[10].slice(2)));
        const a = document.createElement("a"); a.href = u; a.target = "_blank"; a.rel = "noopener";
        if (t !== "p") a.download = baseName(f);
        document.body.appendChild(a); a.click(); a.remove();
        w.textContent = t === "p" ? "فتح الـPDF" : "فتح الملف";
      } catch (e) { w.textContent = "ما اتحملش — جرّب تاني"; }
      w.disabled = false;
    };
  } else if (t === "v" && serverOK) {
    setQuality("", ""); vvid.hidden = false; vvid.src = origUrl(f);
  } else if (t === "l") {   // a link the radiology center sent (CT scan download, online viewer...)
    setQuality("", "");
    vother.hidden = false;
    const u = linkOf(f);
    vother.innerHTML = `<div class="kind">🔗</div><div>${KIND_NAME.l}</div>` + (u
      ? `<div class="muted" style="direction:ltr;word-break:break-all;margin:8px 0">${esc(u)}</div><a href="${esc(u)}" target="_blank" rel="noopener noreferrer">فتح اللينك / تحميل الأشعة</a>`
      : `<div class="muted" style="margin-top:12px">اللينك مش مكتوب صح.</div>`);
  } else {
    setQuality("", "");
    vother.hidden = false;
    const link = serverOK
      ? (t === "p" ? `<a href="${origUrl(f)}" target="_blank" rel="noopener">فتح الـPDF</a>` : `<a href="${origUrl(f, true)}">تحميل الملف</a>`)
      : `<div class="muted" style="margin-top:12px">${EMB ? "الملف ده مش مضمّن في النسخة المستقلة (فيديو / ملف مضغوط / PDF متفتحش)." : "الملف الأصلي موجود على الكمبيوتر بس."}<br>هتلاقيه في فولدر الأشعة على الكمبيوتر الأساسي.</div>`;
    vother.innerHTML = `<div class="kind">${KIND[t] || "📎"}</div><div>${KIND_NAME[t] || "ملف"}</div><div class="muted" style="direction:ltr;word-break:break-all">${esc(f[F.rel])}</div>${link}`;
  }
  // preload next thumb/preview
  const nx = p.f[i + 1];
  if (nx && isPic(nx)) { if (gdImg(nx)) XGD.url(nx[F.th], "p").catch(() => {}); else { const im = new Image(); im.src = pvUrl(nx) || thUrl(nx); } }
}
const gdMove = document.createElement("button");
gdMove.type = "button"; gdMove.textContent = "📦 نقل"; gdMove.hidden = true; gdMove.title = "نقل الملف ده لمريض تاني (لو اتحط عند مريض غلط)";
const gdDel = document.createElement("button");
gdDel.type = "button"; gdDel.textContent = "🗑️ حذف"; gdDel.hidden = true; gdDel.title = "حذف الملف ده من الأرشيف (لو اتضاف غلط)";
gdMove.style.visibility = gdDel.style.visibility = "visible";   // also on links / PDFs, where the picture tools are hidden
$("#vtools").appendChild(gdMove);
$("#vtools").appendChild(gdDel);
const whatOf = f => f[F.t] === "l" ? "اللينك ده" : /#p\d+$/.test(f[F.rel]) ? "ملف الـPDF ده كله (كل صفحاته)" : f[F.t] === "i" ? "الصورة دي" : "الملف ده";
function afterChange() {   // refresh the lists after a delete / move
  if (GDON) { return XGD.poll().then(applyData); }
  ingest(); renderList(false); footText();
  if (curP) { const id = curP.i; curP = null; if (byId[id]) showPatient(byId[id]); else location.hash = "#/"; }
}

/* pick the patient an X-ray really belongs to: an existing one (search) or a new name */
function moveDialog(p, what) {
  if (!document.getElementById("xmv-css")) {
    const s = document.createElement("style"); s.id = "xmv-css";
    s.textContent = `#xmv{position:fixed;inset:0;z-index:70;background:rgba(5,10,20,.82);display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:max(10px,env(safe-area-inset-top)) 10px 30px}
#xmv .bx{background:#111a2e;color:#e8edf7;width:min(520px,100%);border-radius:18px;padding:16px;box-shadow:0 10px 40px #0008;font-size:1rem;margin-top:6vh}
#xmv h3{margin:0 0 8px;font-size:1.1rem;display:flex;align-items:center;gap:8px}#xmv h3 span{flex:1}
#xmv .x{background:#1e293b;border:0;color:#cbd5e1;border-radius:99px;width:36px;height:36px;font-size:1.1rem}
#xmv .m{font-size:.85rem;color:#93a1bd;margin:6px 0 10px;line-height:1.6}
#xmv input{width:100%;box-sizing:border-box;background:#0b1220;color:#e8edf7;border:1px solid #2a3654;border-radius:10px;padding:12px;font-size:1rem}
#xmv .res{display:flex;flex-direction:column;gap:6px;margin-top:8px}
#xmv .res button{text-align:right;background:#16213a;border:1px solid #2a3654;color:#e8edf7;border-radius:10px;padding:10px 12px;font-size:.98rem}
#xmv .res button:hover{border-color:#3b82f6}#xmv .res small{color:#93a1bd;margin-inline-start:8px}
#xmv .res button.new{background:#123222;border-color:#1f6b43}`;
    document.head.appendChild(s);
  }
  return new Promise(done => {
    const ov = document.createElement("div"); ov.id = "xmv";
    const yr = /^\d+$/.test(p.y) ? num(p.y) : p.y;
    ov.innerHTML = `<div class="bx"><h3><span>📦 نقل لمريض تاني</span><button type="button" class="x" aria-label="إغلاق">✕</button></h3>
      <div class="m">هتنقل ${what} من «${esc(p.n)}».<br>اكتب اسم المريض الصح واختاره من القايمة، أو اعمل مريض جديد بالاسم ده.</div>
      <input type="text" autocomplete="off" placeholder="اسم المريض…">
      <div class="res"></div>
      <div class="m" style="margin-top:12px">الأشعة هتفضل في سنة ${yr} (سنة الأشعة نفسها).</div></div>`;
    document.body.appendChild(ov);
    const inp = ov.querySelector("input"), res = ov.querySelector(".res");
    let list = [];
    const end = v => { ov.remove(); done(v); };
    ov.querySelector(".x").onclick = () => end(null);
    ov.addEventListener("click", e => { if (e.target === ov) end(null); });
    ov.addEventListener("keydown", e => { e.stopPropagation(); if (e.key === "Escape") end(null); });   // typing never drives the viewer underneath
    const show = () => {
      const typed = inp.value.replace(/\s+/g, " ").trim(), toks = norm(typed).split(" ").filter(Boolean);
      if (!toks.length) { res.innerHTML = ""; list = []; return; }
      const seen = new Set();
      list = P.filter(q => q !== p && toks.every(t => norm(q.n).includes(t)))
        .sort((a, b) => (norm(b.n) === norm(typed)) - (norm(a.n) === norm(typed)) || (b.y === p.y) - (a.y === p.y) || b.y.localeCompare(a.y))
        .filter(q => { const k = norm(q.n); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 8)
        .map(q => ({n: q.n, sm: (/^\d+$/.test(q.y) ? "سنة " + num(q.y) : q.y) + (q.c ? " · " + q.c : "") + " · " + num(q.f.length) + " ملف"}));
      if (norm(typed) !== norm(p.n) && !list.some(x => norm(x.n) === norm(typed))) list.push({n: typed, sm: "", nu: true});
      res.innerHTML = list.map((x, i) => `<button type="button" data-i="${i}" class="${x.nu ? "new" : ""}">${x.nu ? "➕ مريض جديد: «" + esc(x.n) + "»" : esc(x.n)}${x.sm ? `<small>${esc(x.sm)}</small>` : ""}</button>`).join("");
    };
    inp.addEventListener("input", show);
    inp.addEventListener("keydown", e => { if (e.key === "Enter" && list.length === 1) end(list[0].n); });
    res.onclick = e => { const b = e.target.closest("button[data-i]"); if (b) end(list[+b.dataset.i].n); };
    setTimeout(() => inp.focus(), 50);
  });
}

gdMove.addEventListener("click", async () => {
  const p = curP, f = p && p.f[vIdx];
  if (!f || !canDelete(f)) return;
  const what = whatOf(f);
  const to = await moveDialog(p, what);
  if (!to) return;
  if (!confirm(`تنقل ${what} من «${p.n}» لـ «${to}»؟`)) return;
  gdMove.disabled = true;
  try {
    if (f[9] === 1) { await XGD.movePhone(f[F.th], to); }
    else {
      const rel = f[F.rel].replace(/#p\d+$/, "");
      let n = to;
      if (xiMode === "in") {
        const r = await fetch(XI_BASE + "/api/move", {method: "POST", headers: {"Content-Type": "application/json", "X-XRay": "1"}, body: JSON.stringify({rel, name: to})});
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || r.status);
        n = j.folder || to;
      } else {
        if (XGD.minutesLeft() < 2) throw new Error("ادخل بحساب جوجل تاني وجرّب");
        await XGD.requestMove(rel, to);
      }
      const o = pendingMov(); o[rel] = {n, at: Date.now()}; store.set("movs", o);
    }
    closeViewer();
    await afterChange();
  } catch (e) { alert("النقل ما تمش: " + (e.message || e)); }
  gdMove.disabled = false;
});
// a phone-added picture lives only on Drive; anything else is an original on the clinic PC:
// the import tool on that PC deletes it (to its Recycle Bin), straight away or through a request left on Drive
const canDelete = f => f[9] === 2 ? false : f[9] === 1 ? GDON : (xiMode === "in" || GDON);
gdDel.addEventListener("click", async () => {
  const p = curP, f = p && p.f[vIdx];
  if (!f || !canDelete(f)) return;
  const pdf = /#p\d+$/.test(f[F.rel]);
  const what = f[F.t] === "l" ? "اللينك ده" : pdf ? "ملف الـPDF ده كله (كل صفحاته)" : "الصورة دي";
  const msg = `تحذف ${what} من أرشيف «${p.n}»؟\n\nهيتشال من كل الأجهزة.` +
    (f[9] === 1 ? "" : "\nالملف الأصلي هيتنقل لسلة المحذوفات (Recycle Bin) على كمبيوتر العيادة، ولو غلطت ترجّعه من هناك.");
  if (!confirm(msg)) return;
  gdDel.disabled = true;
  try {
    if (f[9] === 1) { await XGD.remove(f[F.th]); }
    else {
      const rel = f[F.rel].replace(/#p\d+$/, "");
      if (xiMode === "in") {
        const r = await fetch(XI_BASE + "/api/delete", {method: "POST", headers: {"Content-Type": "application/json", "X-XRay": "1"}, body: JSON.stringify({rel})});
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || r.status);
      } else {
        if (XGD.minutesLeft() < 2) throw new Error("ادخل بحساب جوجل تاني وجرّب");
        await XGD.requestDelete(rel);
      }
      const o = pendingDel(); o[rel] = Date.now(); store.set("dels", o);
    }
    closeViewer();
    if (GDON) { await XGD.poll(); applyData(); }
    else {
      ingest(); renderList(false); footText();
      if (curP) { const id = curP.i; curP = null; if (byId[id]) showPatient(byId[id]); else location.hash = "#/"; }
    }
  } catch (e) { alert("الحذف ما تمش: " + (e.message || e)); }
  gdDel.disabled = false;
});

function go(d) {
  if (!curP || vIdx < 0) return;
  const n = vIdx + d;
  if (n < 0 || n >= curP.f.length) return;
  history.replaceState(null, "", `#/p/${curP.i}/${n}`);
  showFile(curP, n);
}
function closeViewer() {
  if (vPushed) { vPushed = false; history.back(); }
  else if (curP) { history.replaceState(null, "", "#/p/" + curP.i); route(); }
}
$("#vclose").addEventListener("click", closeViewer);
$("#vprev").addEventListener("click", () => go(-1));
$("#vnext").addEventListener("click", () => go(1));

/* zoom / pan / pinch */
function zoomAt(ns, cx, cy) {
  ns = Math.min(12, Math.max(1, ns));
  const r = stage.getBoundingClientRect();
  const px = cx - (r.left + r.width / 2), py = cy - (r.top + r.height / 2);
  const k = ns / view.s;
  view.x = px - (px - view.x) * k; view.y = py - (py - view.y) * k; view.s = ns;
  if (ns === 1) { view.x = 0; view.y = 0; }
  applyT();
}
function stageCenter() { const r = stage.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }
$("#zin").addEventListener("click", () => zoomAt(view.s * 1.4, ...stageCenter()));
$("#zout").addEventListener("click", () => zoomAt(view.s / 1.4, ...stageCenter()));
$("#zfit").addEventListener("click", () => { view.s = 1; view.x = 0; view.y = 0; applyT(); });
$("#rot").addEventListener("click", () => { view.r = (view.r + 90) % 360; applyT(); });
$("#inv").addEventListener("click", () => { view.inv = !view.inv; applyT(); });
$("#bri").addEventListener("input", e => { view.bri = +e.target.value; applyT(); });
$("#con").addEventListener("input", e => { view.con = +e.target.value; applyT(); });
$("#rst").addEventListener("click", () => resetView(false));
$("#origBtn").addEventListener("click", () => {
  state.origOn = !state.origOn; store.set("state", {year: state.year, sort: state.sort, origOn: state.origOn});
  if (curP && vIdx >= 0) showFile(curP, vIdx);
});
stage.addEventListener("wheel", e => {
  if (vimg.hidden) return;
  e.preventDefault();
  zoomAt(view.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY);
}, {passive: false});
stage.addEventListener("dblclick", e => { if (vimg.hidden) return; view.s > 1.05 ? zoomAt(1, e.clientX, e.clientY) : zoomAt(2.5, e.clientX, e.clientY); });

const pts = new Map();
let lastDist = 0, lastMid = null, travelX = 0, travelY = 0, t0 = 0, moved = false;
stage.addEventListener("pointerdown", e => {
  if (vimg.hidden || e.target.closest(".nav")) return;
  stage.setPointerCapture(e.pointerId);
  pts.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (pts.size === 1) { travelX = travelY = 0; t0 = Date.now(); moved = false; stage.classList.add("drag"); }
  if (pts.size === 2) { const [a, b] = [...pts.values()]; lastDist = Math.hypot(a.x - b.x, a.y - b.y); lastMid = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}; }
});
stage.addEventListener("pointermove", e => {
  const p = pts.get(e.pointerId); if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (pts.size === 1) {
    travelX += dx; travelY += dy;
    if (Math.abs(travelX) + Math.abs(travelY) > 6) moved = true;
    if (view.s > 1.02) { view.x += dx; view.y += dy; applyT(); }
  } else if (pts.size === 2) {
    const [a, b] = [...pts.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y), mid = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2};
    if (lastDist) { view.x += mid.x - lastMid.x; view.y += mid.y - lastMid.y; zoomAt(view.s * dist / lastDist, mid.x, mid.y); }
    lastDist = dist; lastMid = mid; moved = true;
  }
});
function endPtr(e) {
  if (!pts.has(e.pointerId)) return;
  const was = pts.size;
  pts.delete(e.pointerId);
  if (was === 1) {
    stage.classList.remove("drag");
    // swipe to navigate (only when not zoomed)
    if (view.s <= 1.05 && Math.abs(travelX) > 60 && Math.abs(travelY) < 70 && Date.now() - t0 < 600) go(travelX < 0 ? 1 : -1);
  }
  if (pts.size < 2) lastDist = 0;
}
stage.addEventListener("pointerup", endPtr);
stage.addEventListener("pointercancel", endPtr);

document.addEventListener("keydown", e => {
  if (V.viewer.hidden) return;
  if (e.key === "Escape") closeViewer();
  else if (e.key === "ArrowLeft") go(1);
  else if (e.key === "ArrowRight") go(-1);
  else if (e.key === "+" || e.key === "=") zoomAt(view.s * 1.3, ...stageCenter());
  else if (e.key === "-") zoomAt(view.s / 1.3, ...stageCenter());
  else if (e.key === "0") { view.s = 1; view.x = view.y = 0; applyT(); }
  else if (e.key.toLowerCase() === "i") { view.inv = !view.inv; applyT(); }
  else if (e.key.toLowerCase() === "r") { view.r = (view.r + 90) % 360; applyT(); }
});

/* ---------- router ---------- */
function route() {
  const a = location.hash.match(/^#\/add(?:\/([a-z0-9]+))?/);   // back from a Google sign-in made just to add X-rays
  if (a) {
    history.replaceState(null, "", a[1] && byId[a[1]] ? "#/p/" + a[1] : "#/");
    route();
    setTimeout(() => openMAdd(a[1] ? byId[a[1]] : null), 300);
    return;
  }
  const m = location.hash.match(/^#\/p\/([a-z0-9]+)(?:\/(\d+))?/);
  if (!m) { pPushed = false; closeViewerUI(); showList(); return; }
  const p = byId[m[1]];
  if (!p) { history.replaceState(null, "", "#/"); route(); return; }
  showPatient(p);
  if (m[2] !== undefined) {
    if (V.viewer.hidden || curP !== p || vIdx !== +m[2]) openViewer(p, +m[2]);
  } else { vPushed = false; closeViewerUI(); }
}
window.addEventListener("hashchange", route);

/* ---------- boot ---------- */
function updateMode() {
  if (window.__bell) window.__bell();   // the 🔔 count (new notices come with every Drive check)
  el.mode.onclick = null; el.mode.style.cursor = "";
  if (appFresh) {   // a newer archive / app is waiting: the chip says so until the page reloads
    el.mode.textContent = "🔄 فيه جديد — دوس هنا"; el.mode.className = "chip warn"; el.mode.title = "";
    el.mode.style.cursor = "pointer"; el.mode.onclick = () => location.reload();
    return;
  }
  if (GDRIVE) {
    const off = !navigator.onLine || XGD.stale();
    el.mode.textContent = off ? "بدون إنترنت · المحفوظ على الجهاز" : "جوجل درايف ✔";
    el.mode.className = "chip " + (off ? "warn" : "ok");
    el.mode.title = XGD.email();
    return;
  }
  if (EMB) { el.mode.textContent = window.XLITE ? "نسخة خفيفة · بدون إنترنت" : "نسخة مستقلة · بدون إنترنت"; el.mode.className = "chip ok"; el.mode.title = "الصور جوه الملف نفسه"; }
  else if (location.protocol === "file:") { el.mode.textContent = "بدون سيرفر · معاينات"; el.mode.className = "chip warn"; el.mode.title = "الأصلية متاحة لما تشغّل البرنامج على الكمبيوتر"; }
  else if (serverOK) { el.mode.textContent = "الأصلية متاحة ✔"; el.mode.className = "chip ok"; }
  else { el.mode.textContent = "معاينات فقط"; el.mode.className = "chip warn"; el.mode.title = "السيرفر مش شغّال — الأصلية مش متاحة"; }
}
async function ping() {
  if (GDRIVE || EMB || !/^https?:$/.test(location.protocol)) return updateMode();
  try {
    const r = await fetch("api/ping", {cache: "no-store"});
    const j = r.ok ? await r.json() : null;
    serverOK = !!(j && j.ok);
  } catch (e) { serverOK = false; }
  updateMode();
  if (curP && vIdx >= 0 && !V.viewer.hidden) showFile(curP, vIdx);
}

el.sort.value = state.sort;
const footInfo = document.createElement("span");
el.foot.textContent = "";
el.foot.appendChild(footInfo);
function footText() { footInfo.textContent = `${num(P.length)} مريض/مجموعة · ${num(totalFiles)} ملف · آخر تحديث للفهرس: ${D.built}`; }
footText();
updateMode();
renderList(true);
route();
ping();
setInterval(() => { if (document.visibilityState === "visible") { const was = serverOK; ping().then(() => { if (was !== serverOK) updateMode(); }); } }, 30000);

{ const b = document.getElementById("boot"); if (b) b.remove(); }

/* ---------- add new X-rays: works on the clinic PC, where the import tool (import-tool/add-xray.bat) runs ---------- */
const defaultImportBase = "http://127.0.0.1:8766";
let savedImportBase = store.get("importBase");
if (savedImportBase === "http://127.0.0.1:8765") savedImportBase = defaultImportBase;
const XI_BASE = savedImportBase || defaultImportBase;
var xiMode = "";   // (var: the viewer may ask before this line runs) "" = tool not running, "in" = opens inside the app, "tab" = opens the tool's own page
function openImport(p) {
  if (xiMode === "in" && window.XImport) window.XImport.open({name: p ? p.n : "", onRebuilt: () => location.reload()});
  else if (xiMode === "tab") window.open(XI_BASE + "/", "xray-import");
  else if (GDON) openMAdd(p);
}
/* any device: the display copy goes to the clinic Google Drive, the original stays on the device */
let maddP = null;
async function openMAdd(p) {
  if (!GDON) return;
  if (!navigator.onLine) return alert("محتاج إنترنت عشان تضيف أشعة.");
  if (XGD.minutesLeft() < 15) return XGD.auth(false, "#/add" + (p ? "/" + p.i : ""));   // fresh sign-in first, then the dialog opens again
  try {
    if (!window.XMAdd) {
      maddP = maddP || new Promise((ok, bad) => {
        const s = document.createElement("script");
        s.src = "madd.js?v=" + (window.XAPP_V || "7"); s.onload = ok; s.onerror = () => { maddP = null; bad(new Error("madd")); };
        document.head.appendChild(s);
      });
      await maddP;
    }
  } catch (e) { return alert("شاشة الإضافة ما اتحملتش — اتأكد من النت وجرّب تاني."); }
  window.XMAdd.open({
    name: p ? p.n : "", year: p ? p.y : "", patients: P, ignore: XGD.ignore(), upload: XGD.upload,
    // finding an X-ray that is already in the archive (by its picture, not its name)
    sketches: XGD.sketches, preview: id => XGD.url(id, "p"),
    whoHas: id => { for (const q of P) if (q.f.some(f => f[F.th] === id)) return {n: q.n, y: q.y}; return null; },
    onDone: async (name, year) => {
      await XGD.poll();
      applyData();
      const k = norm(name), hit = P.find(q => q.y === year && norm(q.n) === k);
      if (hit) { pPushed = true; location.hash = "#/p/" + hit.i; }
    }
  });
}
// the buttons are made here when this copy of index.html doesn't have them yet (so only app.js has to be replaced)
function addBtn(id, label, title, after) {
  let b = document.getElementById(id);
  if (!b) {
    b = document.createElement("button"); b.id = id; b.type = "button"; b.className = "addx"; b.hidden = true;
    b.textContent = label; if (title) b.title = title;
    if (after) after.insertAdjacentElement("afterend", b);
  }
  return b;
}
const addX = addBtn("addX", "＋ إضافة أشعة", "", document.querySelector("#listView .bar h1"));
const addXp = addBtn("addXp", "＋ أشعة", "إضافة أشعة جديدة للمريض ده", document.querySelector("#patientView .ptitle"));
if (!document.getElementById("xr-addx-css")) {
  const st = document.createElement("style"); st.id = "xr-addx-css";
  st.textContent = ".addx{border:0;background:#3b82f6;color:#fff;font-weight:600;border-radius:99px;padding:7px 14px;font-size:.92rem;white-space:nowrap;cursor:pointer}.addx:hover{background:#60a5fa}#listView .bar h1{flex:1}";
  document.head.appendChild(st);
}
/* 🔄 refresh: fetch what is new right now (X-rays from the center, from phones, a new app version) */
const refX = addBtn("refX", "🔄 تحديث", "هات الجديد دلوقتي", document.querySelector("#listView .bar h1"));
refX.hidden = false;
refX.style.background = "#334155";
refX.addEventListener("click", async () => {
  if (refX.disabled) return;
  refX.disabled = true; refX.textContent = "⏳ بيتحدث…";
  try {
    if (GDRIVE && !appFresh && await XGD.poll()) {   // phones: everything comes from Drive, no need to reload the page
      applyData();
      refX.textContent = "✔ اتحدث";
      setTimeout(() => { refX.textContent = "🔄 تحديث"; refX.disabled = false; }, 2000);
      return;
    }
  } catch (e) {}
  location.reload();
});
addX.addEventListener("click", () => openImport(null));
addXp.addEventListener("click", () => openImport(curP));
addX.hidden = addXp.hidden = !GDON;

/* ✏️ a patient's name written wrong: correct it (the folder on the clinic PC is renamed, on every device) */
const renX = addBtn("renX", "✏️ تعديل الاسم", "تصحيح اسم المريض ده", addXp);
renX.style.background = "#334155";
renX.hidden = !GDON;
renX.addEventListener("click", async () => {
  const p = curP;
  if (!p || renX.disabled) return;
  const typed = prompt("الاسم الصح للمريض:", p.n);
  if (typed === null) return;
  const to = typed.replace(/\s+/g, " ").trim();
  if (!to || to === p.n) return;
  const other = P.find(q => q !== p && q.y === p.y && (q.c || "") === (p.c || "") && norm(q.n) === norm(to));
  if (!confirm(`تغيّر الاسم من «${p.n}» لـ «${to}»؟` + (other ? `\n\nفيه مريض اسمه «${other.n}» في ${p.y} بالفعل — الأشعة هتتجمع عنده في فولدر واحد.` : ""))) return;
  renX.disabled = true;
  try {
    await renamePatient(p, to);
    await refreshAfterRename();
    openPatientNamed(p.y, p.c, other ? other.n : to);
  } catch (e) { alert("تعديل الاسم ما تمش: " + (e.message || e)); }
  renX.disabled = false;
});
/* one patient card (one year) gets another name; when that name already exists there, the two folders become one */
async function renamePatient(p, to) {
  const rels = [...new Set(p.f.filter(f => !f[9]).map(f => f[F.rel].replace(/#p\d+$/, "")))];
  const phone = p.f.filter(f => f[9] === 1);
  if (rels.length) {
    if (xiMode === "in" || !GDON) {
      const r = await fetch(XI_BASE + "/api/rename", {method: "POST", headers: {"Content-Type": "application/json", "X-XRay": "1"},
        body: JSON.stringify({rels, from: p.n, name: to})});
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || r.status);
    } else {
      if (XGD.minutesLeft() < 2) throw new Error("ادخل بحساب جوجل تاني وجرّب");
      await XGD.requestRename(rels, p.n, p.y, p.c || "", to);
    }
  }
  for (const f of phone) await XGD.movePhone(f[F.th], to);
  const o = pendingRen(); o[p.y + "|" + (p.c || "") + "|" + p.n] = {from: p.n, y: p.y, c: p.c || "", to, at: Date.now()}; store.set("rens", o);
}
async function refreshAfterRename() {
  if (GDON) { await XGD.poll(); applyData(); } else { ingest(); renderList(false); footText(); }
}
function openPatientNamed(y, c, n) {
  const now = P.find(q => q.y === y && (q.c || "") === (c || "") && norm(q.n) === norm(n)) || P.find(q => norm(q.n) === norm(n));
  if (now) { history.replaceState(null, "", "#/p/" + now.i); curP = null; route(); }
}

/* 🔗 the same patient saved under two spellings (e.g. a center wrote the name differently the second time):
   join the two into one patient, under the name the user picks */
const mrgX = addBtn("mrgX", "🔗 دمج", "دمج مريضين متسجلين باسمين مختلفين", renX);
mrgX.style.background = "#334155";
const mrgL = addBtn("mrgL", "🔗 دمج", "دمج مريضين متسجلين باسمين مختلفين", refX);
mrgL.style.background = "#334155";
mrgX.hidden = mrgL.hidden = !GDON;
mrgX.addEventListener("click", () => openMerge(curP));
mrgL.addEventListener("click", () => openMerge(null));
function openMerge(first) {
  if (document.getElementById("xmg")) return;
  if (!document.getElementById("xmg-css")) {
    const st = document.createElement("style"); st.id = "xmg-css";
    st.textContent = `#xmg{position:fixed;inset:0;background:#0009;z-index:60;display:flex;align-items:center;justify-content:center;padding:12px}
#xmg .bx{background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:14px;width:min(520px,100%);max-height:92vh;overflow:auto;padding:16px;direction:rtl}
#xmg h3{margin:0 0 10px;font-size:1.1rem}#xmg .lb{margin:12px 0 6px;color:#94a3b8;font-size:.9rem}
#xmg input[type=search]{width:100%;box-sizing:border-box;padding:9px 12px;border-radius:10px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;font-size:1rem}
#xmg .ls{display:flex;flex-direction:column;gap:4px;margin-top:6px}
#xmg .it{display:flex;justify-content:space-between;gap:8px;text-align:right;padding:8px 10px;border-radius:9px;border:1px solid #334155;background:#1e293b;color:#e2e8f0;cursor:pointer;font-size:.95rem}
#xmg .it:hover{border-color:#60a5fa}#xmg .it.on{border-color:#3b82f6;background:#1e3a8a}#xmg .it small{color:#94a3b8;white-space:nowrap}
#xmg .nm{display:flex;flex-direction:column;gap:6px}#xmg .nm label{display:flex;gap:8px;align-items:center;padding:8px 10px;border:1px solid #334155;border-radius:9px;cursor:pointer}
#xmg .bt{display:flex;gap:8px;margin-top:14px}#xmg .bt button{flex:1;padding:10px;border:0;border-radius:10px;font-weight:600;font-size:1rem;cursor:pointer}
#xmg .go{background:#3b82f6;color:#fff}#xmg .go:disabled{opacity:.45}#xmg .no{background:#334155;color:#e2e8f0}#xmg .er{color:#fca5a5;margin-top:8px}`;
    document.head.appendChild(st);
  }
  const sel = [first || null, null];
  const w = document.createElement("div"); w.id = "xmg";
  w.innerHTML = `<div class="bx"><h3>🔗 دمج مريضين في مريض واحد</h3>
<div class="lb">المريض الأول</div><div data-k="0"></div>
<div class="lb">المريض التاني (نفس المريض بس متسجل باسم مختلف، في نفس السنة)</div><div data-k="1"></div>
<div class="pick"></div><div class="er"></div>
<div class="bt"><button class="go" disabled>ادمج</button><button class="no">إلغاء</button></div></div>`;
  document.body.appendChild(w);
  const close = () => w.remove();
  w.querySelector(".no").onclick = close;
  w.addEventListener("click", e => { if (e.target === w) close(); });
  const label = p => `<span>${esc(p.n)}</span><small>${num(p.y)}${p.c ? " · " + esc(p.c) : ""} · ${num(p.f.length)} ملف</small>`;
  const sim = (a, b) => {   // how alike two names look (letter pairs in common)
    const g = s => { s = norm(s).replace(/\s+/g, " "); const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
    const x = g(a), y = g(b); let c = 0, t = 0;
    for (const [k, v] of x) { c += Math.min(v, y.get(k) || 0); t += v; } for (const v of y.values()) t += v;
    return t ? 2 * c / t : 0;
  };
  function box(k) {
    const el = w.querySelector(`[data-k="${k}"]`);
    if (sel[k]) {
      el.innerHTML = `<div class="ls"><button type="button" class="it on">${label(sel[k])}</button></div>`;
      el.querySelector(".it").onclick = () => { sel[k] = null; box(k); names(); };
      return;
    }
    el.innerHTML = `<input type="search" placeholder="اكتب جزء من الاسم…"><div class="ls"></div>`;
    const inp = el.querySelector("input"), ls = el.querySelector(".ls");
    const fill = () => {
      const q = norm(inp.value.trim()), o = sel[1 - k];
      let c = P.filter(p => p !== o && p.f.length && (!o || p.y === o.y));   // each year keeps its own patients: merging is within one year only
      if (q) c = c.filter(p => norm(p.n).includes(q) || q.split(/\s+/).every(t => norm(p.n).includes(t)));
      if (o) c = c.map(p => [sim(p.n, o.n), p]).sort((a, b) => b[0] - a[0]).map(x => x[1]);
      else if (!q) c = [];
      ls.innerHTML = c.slice(0, 8).map((p, i) => `<button type="button" class="it" data-i="${i}">${label(p)}</button>`).join("");
      const shown = c.slice(0, 8);
      ls.querySelectorAll(".it").forEach(b => b.onclick = () => { sel[k] = shown[+b.dataset.i]; box(k); if (!sel[1 - k]) box(1 - k); names(); });
    };
    inp.oninput = fill; fill();
  }
  function names() {
    const pk = w.querySelector(".pick"), go = w.querySelector(".go");
    w.querySelector(".er").textContent = "";
    if (!sel[0] || !sel[1]) { pk.innerHTML = ""; go.disabled = true; return; }
    const ns = [...new Set([sel[0].n, sel[1].n])];
    pk.innerHTML = `<div class="lb">أنهي اسم الصح؟</div><div class="nm">` +
      ns.map((n, i) => `<label><input type="radio" name="xmgn" value="${i}" ${i ? "" : "checked"}> ${esc(n)}</label>`).join("") + `</div>`;
    go.disabled = false;
    go.onclick = async () => {
      const right = ns[+(pk.querySelector("input:checked") || {value: 0}).value];
      const a = sel[0], b = sel[1];
      // only this year: the card of the wrong spelling gets the right name; other years are left as they are
      if (a.y !== b.y) { w.querySelector(".er").textContent = "الدمج بيبقى في نفس السنة بس — كل سنة بتفضل لوحدها."; return; }
      const wrong = [a, b].filter(p => norm(p.n) !== norm(right));
      const cards = P.filter(p => p.y === a.y && wrong.some(x => norm(x.n) === norm(p.n) && (x.c || "") === (p.c || "")) && p.f.length);
      if (!confirm(`«${a.n}» و«${b.n}» هيبقوا مريض واحد باسم «${right}».\n\nموافق؟`)) return;
      go.disabled = true; go.textContent = "⏳ بيدمج…";
      try {
        for (const p of cards.length ? cards : wrong) await renamePatient(p, right);
        await refreshAfterRename();
        close();
        const keep = [a, b].find(p => norm(p.n) === norm(right)) || a;
        openPatientNamed(keep.y, keep.c, right);
      } catch (e) {
        w.querySelector(".er").textContent = "الدمج ما تمش: " + (e.message || e);
        go.disabled = false; go.textContent = "ادمج";
      }
    };
  }
  box(0); box(1); names();
  (w.querySelector("input[type=search]") || w.querySelector(".go")).focus();
}
async function probeImport() {
  // only the PC can have the tool; don't make phones knock on 127.0.0.1
  if (!/Windows|Macintosh|Linux x86/.test(navigator.userAgent) || /Android|iPhone|iPad/.test(navigator.userAgent)) return;
  try {
    const r = await fetch(XI_BASE + "/api/hello", {cache: "no-store"});
    if ((await r.json()).ok) xiMode = "in";
  } catch (e) {
    // running, but this page's address is not allowed to talk to it -> open the tool in its own tab
    try { await fetch(XI_BASE + "/api/hello", {mode: "no-cors", cache: "no-store"}); xiMode = "tab"; } catch (x) {}
  }
  if (xiMode === "in" && !window.XImport) {
    await new Promise((ok, bad) => {
      const s = document.createElement("script");
      s.src = XI_BASE + "/import.js?v=" + Date.now(); s.onload = ok; s.onerror = bad;
      document.head.appendChild(s);
    }).catch(() => { xiMode = "tab"; });
  }
  addX.hidden = addXp.hidden = !xiMode && !GDON;
  renX.hidden = mrgX.hidden = mrgL.hidden = xiMode !== "in" && !GDON;
}
probeImport();
setInterval(() => { if (!xiMode && document.visibilityState === "visible") probeImport(); }, 60000);
/* ---------- 🔔 تنبيهات: what happened by itself (X-rays from the center / the sensor, names corrected,
   moves, deletes, problems), written by the tool on the clinic PC. Phones get it inside index.json on Drive;
   the clinic PC reads notices.js next to data.js. New ones (since this device last opened the list) are counted. */
{
  const bell = addBtn("bellX", "🔔 تنبيهات", "التنبيهات", document.querySelector("#listView .bar h1"));
  bell.hidden = false;
  bell.classList.add("bell");
  const nst = document.createElement("style");
  nst.textContent = `.addx.bell{background:#334155}.addx.bell.has{background:#b45309}.addx.bell .nb{display:inline-block;background:#ef4444;color:#fff;border-radius:99px;padding:0 7px;margin-inline-start:6px;font-size:.78rem;line-height:1.5}
#xnt{position:fixed;inset:0;z-index:65;background:rgba(5,10,20,.75);display:flex;align-items:flex-start;justify-content:center;padding:max(10px,env(safe-area-inset-top)) 10px 20px}
#xnt .bx{background:#111a2e;color:#e8edf7;width:min(560px,100%);max-height:calc(100vh - 30px);display:flex;flex-direction:column;border-radius:16px;box-shadow:0 10px 40px #0008;direction:rtl}
#xnt .hd{display:flex;align-items:center;gap:8px;padding:14px 14px 10px;border-bottom:1px solid #22304d}#xnt .hd b{flex:1;font-size:1.1rem}
#xnt .x{background:#1e293b;border:0;color:#cbd5e1;border-radius:99px;width:36px;height:36px;font-size:1.1rem;cursor:pointer}
#xnt .ls{overflow:auto;padding:8px 10px 12px;display:flex;flex-direction:column;gap:6px}
#xnt .it{display:block;width:100%;text-align:right;background:#16213a;border:1px solid #22304d;color:#e8edf7;border-radius:11px;padding:10px 12px;font-size:.95rem;line-height:1.6;font-family:inherit}
#xnt button.it{cursor:pointer}#xnt button.it:hover{border-color:#3b82f6}
#xnt .it.new{border-color:#b45309;background:#2a1d0b}#xnt .it.bad{border-color:#7f1d1d}
#xnt .it small{display:block;color:#93a1bd;font-size:.8rem;margin-top:2px}#xnt .em{color:#93a1bd;text-align:center;padding:30px 10px}
@media (max-width:520px){#listView .bar #bellX{order:0;flex:0 0 auto}}`;
  document.head.appendChild(nst);
  let local = null;   // notices.js on the clinic PC (fresher than the copy on Drive)
  const onPC = !GDRIVE && !EMB && !PK && D && D.built && (location.protocol === "file:" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname));
  const readLocal = () => new Promise(res => {
    const s = document.createElement("script");
    s.src = "notices.js?t=" + Date.now();
    s.onload = () => { if (Array.isArray(window.XNOTICES)) local = window.XNOTICES; s.remove(); res(); };
    s.onerror = () => { s.remove(); res(); };
    document.head.appendChild(s);
  });
  const list = () => local || (GDON && XGD.notices && XGD.notices()) || [];
  const seen = () => +(store.get("nseen") || 0);
  const by = {pc: " — من الكمبيوتر", phone: " — من الموبايل"};
  const q = s => "«" + esc(s || "") + "»";
  const cnt = c => (c > 1 ? num(c) + " " : "") + "أشعة";
  function text(e) {
    const x = e.x || {}, c = e.c || 1, who = by[x.by] || "";
    switch (e.k) {
      case "center": return `📥 وصلت ${cnt(c)} من مركز الأشعة لـ ${q(e.n)}` + (x.typed ? ` (المركز كتب ${q(x.typed)})` : "");
      case "center_other": return `⚠️ المركز كتب ${q(x.typed)}، بس الاسم المكتوب على الأشعة ${q(e.n)} — اتحفظت ${cnt(c)} باسم ${q(e.n)}. لو غلط صحّحه بـ ✏️`;
      case "center_noname": return `❓ وصلت ${cnt(c)} من المركز من غير اسم — اتحفظت في ${q(e.n)}. صحّح الاسم بـ ✏️`;
      case "center_dup": return `♻️ المركز بعت ${cnt(c)} لـ ${q(e.n)} كانت موجودة قبل كده — ما اتضافتش تاني`;
      case "center_err": return `❌ أشعة من المركز لـ ${q(e.n)} ما اتحفظتش: ${esc(x.err || "")}`;
      case "sensor": return `🦷 اتضافت ${cnt(c)} سنسور لـ ${q(e.n)} في periapicals` + (x.pc ? ` (من جهاز ${esc(x.pc)})` : "");
      case "sensor_err": return `❌ أشعة سنسور لـ ${q(e.n)}${x.when ? ` (اتصورت ${num(x.when)})` : ""} ما اتحفظتش: ${esc(x.err || "")}`;
      case "sensor_again": return `🔁 أشعة سنسور لـ ${q(e.n)}${x.when ? ` (اتصورت ${num(x.when)})` : ""} وصلت فاضية، فاتطلبت تاني من الجهاز اللي بعتها — هتوصل لوحدها أول ما الجهاز ده يشتغل`;
      case "added": return `➕ اتضافت ${cnt(c)} لـ ${q(e.n)}` + (x.src ? ` (من ${esc(x.src)})` : "");
      case "moved": return `📦 اتنقلت ${cnt(c)} من ${q(x.frm)} لـ ${q(e.n)}${who}`;
      case "renamed": return `✏️ اتغير اسم ${q(x.frm)} لـ ${q(e.n)} (${num(c)} ملف)${who}`;
      case "deleted": return `🗑️ اتمسحت ${cnt(c)} من ${q(e.n)} (راحت سلة المحذوفات على الكمبيوتر)${who}`;
      case "rebuild_err": return `⚠️ تحديث الأرشيف على الكمبيوتر خلص بخطأ: ${esc(x.err || "")}`;
      case "drive_err": return `⚠️ رفع الأشعة على جوجل درايف وقف: ${esc(x.err || "")}`;
      case "info": return "ℹ️ " + esc(x.t || "");
      default: return esc(e.k);
    }
  }
  const z = n => String(n).padStart(2, "0");
  function when(at) {
    const d = new Date(String(at).replace(" ", "T"));
    if (isNaN(d)) return esc(at || "");
    const now = new Date(), min = Math.round((now - d) / 60000);
    const hm = num(z(d.getHours()) + ":" + z(d.getMinutes()));
    const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    if (min < 1) return "دلوقتي";
    if (min < 60) return `من ${num(min)} دقيقة`;
    const dd = Math.round((day(now) - day(d)) / 86400000);
    if (dd === 0) return "النهارده " + hm;
    if (dd === 1) return "امبارح " + hm;
    return num(d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate())) + " " + hm;
  }
  const baseTitle = document.title;
  function update() {
    const L = list(), s = seen(), n = L.filter(e => (e.id || 0) > s).length;
    bell.innerHTML = "🔔 تنبيهات" + (n ? `<span class="nb">${num(n)}</span>` : "");
    bell.classList.toggle("has", n > 0);
    bell.title = n ? `${num(n)} تنبيه جديد` : "التنبيهات";
    document.title = (n ? `(${num(n)}) ` : "") + baseTitle.replace(/^\(\S+\) /, "");
  }
  function open() {
    if (document.getElementById("xnt")) return;
    const L = list(), s = seen();
    const w = document.createElement("div"); w.id = "xnt";
    w.innerHTML = `<div class="bx"><div class="hd"><b>🔔 التنبيهات</b><button type="button" class="x" aria-label="إغلاق">✕</button></div><div class="ls"></div></div>`;
    const ls = w.querySelector(".ls");
    if (!L.length) ls.innerHTML = `<div class="em">مفيش تنبيهات لسه. أي حاجة تحصل لوحدها (أشعة من المركز أو السنسور، تعديل اسم، نقل، مسح، مشكلة) هتظهر هنا.</div>`;
    for (const e of L) {
      const p = e.n ? (P.find(r => r.y === e.y && norm(r.n) === norm(e.n)) || P.find(r => norm(r.n) === norm(e.n))) : null;
      const b = document.createElement(p ? "button" : "div");
      if (p) b.type = "button";
      b.className = "it" + ((e.id || 0) > s ? " new" : "") + (/_err$/.test(e.k) ? " bad" : "");
      b.innerHTML = text(e) + `<small>${when(e.at)}${e.y && e.y !== "periapicals" ? " · " + num(e.y) : ""}${p ? " · افتح ←" : ""}</small>`;
      if (p) b.onclick = () => { close(); location.hash = "#/p/" + p.i; };
      ls.appendChild(b);
    }
    const close = () => { w.remove(); document.removeEventListener("keydown", esc_); };
    const esc_ = ev => { if (ev.key === "Escape") close(); };
    w.querySelector(".x").onclick = close;
    w.addEventListener("click", ev => { if (ev.target === w) close(); });
    document.addEventListener("keydown", esc_);
    document.body.appendChild(w);
    const top = L.reduce((m, e) => Math.max(m, e.id || 0), 0);
    if (top > s) store.set("nseen", top);   // opened = read (the new ones stay marked until it is closed)
    update();
  }
  bell.addEventListener("click", open);
  window.__bell = update;
  update();
  if (onPC) { readLocal().then(update); setInterval(() => { if (document.visibilityState === "visible") readLocal().then(update); }, 60000); }
}
/* ---------- Google Drive: keep up to date, links in the footer ---------- */
const footLink = (txt, fn) => {
  const a = document.createElement("a"); a.href = "#"; a.textContent = " · " + txt; a.style.color = "inherit";
  a.onclick = e => { e.preventDefault(); fn(); }; el.foot.appendChild(a); return a;
};
if (GDON) {
  XGD.onData = applyData;
  XGD.onAuthLost = () => {   // the 1-hour Google pass ran out while pictures were loading
    if (!V.viewer.hidden || document.getElementById("xma") || !navigator.onLine || !XGD.canTrySilent()) return updateMode();
    XGD.auth(false);
  };
  /* every picture kept on this device in the background (phones / tablets / other PCs), with a small progress note */
  const pfBox = document.createElement("div");
  pfBox.style.cssText = "position:fixed;bottom:10px;left:50%;transform:translateX(-50%);z-index:40;background:#1e3a8a;color:#fff;padding:7px 14px;border-radius:999px;font-size:.85rem;box-shadow:0 2px 10px #0006;direction:rtl;display:none;white-space:nowrap";
  document.body.appendChild(pfBox);
  const pfFoot = document.createElement("span"); el.foot.appendChild(pfFoot);
  const prefetch = () => {
    if (!GDRIVE || !navigator.onLine) return;
    XGD.prefetch(s => {
      if (s.stage === "t") {
        pfBox.style.display = s.done < s.total ? "" : "none";
        pfBox.textContent = `⏳ بيحمّل كل الصور على الجهاز: ${num(s.done)} من ${num(s.total)}`;
      } else if (s.stage === "tdone") {
        pfBox.style.display = "none";
        if (!V.list.hidden) renderList(false);          // anything that showed ⚠ meanwhile
      } else if (s.stage === "p") {
        pfFoot.textContent = ` · الصور الكبيرة على الجهاز: ${num(s.pDone)} من ${num(s.pTotal)}`;
      } else if (s.stage === "all") {
        pfFoot.textContent = " · ✔ كل الصور متحملة على الجهاز";
      }
    });
  };
  setTimeout(prefetch, 1500);
  const tick = () => { if (document.visibilityState === "visible") XGD.poll().then(updateMode).then(prefetch); };
  setInterval(tick, 60000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (XGD.minutesLeft() < 2 && navigator.onLine && V.viewer.hidden && !document.getElementById("xma") && XGD.canTrySilent()) return XGD.auth(false);
    tick();
  });
  window.addEventListener("online", tick);
  window.addEventListener("offline", updateMode);
  footLink("حساب جوجل: " + (XGD.email() || "…"), () => {
    if (confirm("تخرج من حساب جوجل على الجهاز ده؟ (هتحتاج تدخل تاني عشان تشوف الأرشيف)")) { XGD.signOut(); location.reload(); }
  });
  if (GDRIVE) navigator.storage && navigator.storage.getDirectory && navigator.storage.getDirectory()
    .then(r => r.getFileHandle("archive.xrpack")).then(h => h.getFile()).then(f => {
      footLink(`مسح ملف الأرشيف القديم من الجهاز (${Math.round(f.size / 1048576)} ميجا)`, async () => {
        if (!confirm("ملف الأرشيف القديم مبقاش له لازمة (الأرشيف بقى من جوجل درايف). تمسحه وتوفّر المساحة؟")) return;
        try { (await navigator.storage.getDirectory()).removeEntry("archive.xrpack"); } catch (x) {}
        location.reload();
      });
    }).catch(() => {});
} else if (XGD.ready && !EMB && !PK) {
  footLink("ربط بجوجل درايف (عشان تظهر الأشعة اللي اتضافت من الموبايل)", () => XGD.auth(true));
}
if (PK && window.XPACK.saved) {
  if (XGD.ready) footLink("استخدم جوجل درايف بدل الملف (الأشعة الجديدة توصل لوحدها)", () => XGD.auth(true, "#/"));
  const a = document.createElement("a"); a.href = "#"; a.textContent = " · تغيير ملف الأرشيف";
  a.style.color = "inherit";
  a.onclick = async e => { e.preventDefault(); if (!confirm("تشيل ملف الأرشيف المحفوظ وتختار واحد جديد؟")) return;
    try { (await navigator.storage.getDirectory()).removeEntry("archive.xrpack"); } catch (x) {} location.reload(); };
  el.foot.appendChild(a);
}
if ((!EMB || PK) && "serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
/* ---------- a tab left open picks up a new archive / a new app version by itself ---------- */
const WEB = /^https?:$/.test(location.protocol);
if (!EMB && (WEB || (location.protocol === "file:" && D && D.built))) {
  const peek = async (f, n) => {   // the first n bytes of a file + its full size, never from a cache
    const r = await fetch(f, {cache: "no-store", headers: {Range: "bytes=0-" + (n - 1)}});
    if (!r.ok) throw new Error(r.status);
    const t = await r.text(), cr = r.headers.get("Content-Range");
    return {t, size: cr ? cr.split("/")[1] : String(t.length)};
  };
  // opened straight from the folder (file://): fetch is not allowed there, but a <script> tag still loads
  const builtFromFile = () => new Promise(res => {
    const keep = window.XDATA, s = document.createElement("script");
    s.src = "data.js?chk=" + Date.now();
    s.onload = s.onerror = () => { const b = window.XDATA && window.XDATA.built; window.XDATA = keep; s.remove(); res(b); };
    document.head.appendChild(s);
  });
  const localData = !GDRIVE && D && D.built;    // archive on this PC: data.js is rebuilt after every change
  let appSize = null;
  // reload by itself only when nobody is in the middle of something (viewer, search, a dialog)
  const idle = () => V.viewer.hidden && !el.q.value.trim() && !document.querySelector("#xmv, #xma, .xi:not([hidden])");
  const reloadIfIdle = () => { if (document.visibilityState !== "visible" || idle()) location.reload(); };
  const check = async () => {
    if (appFresh) return reloadIfIdle();
    try {
      if (WEB) {
        const a = await peek("app.js", 1);
        if (appSize === null) appSize = a.size; else if (a.size !== appSize) appFresh = true;
      }
      if (!appFresh && localData) {
        let b;
        if (WEB) { const m = (await peek("data.js", 120)).t.match(/"built":"([^"]+)"/); b = m && m[1]; }
        else b = await builtFromFile();
        if (b && b !== D.built) appFresh = true;
      }
    } catch (e) { return; }
    if (!appFresh) return;
    updateMode();
    reloadIfIdle();
    setInterval(reloadIfIdle, 5000);   // busy now: reload as soon as the viewer / dialog is closed
  };
  check();
  setInterval(check, 60000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
}
}

/* ---------- loader: embedded data, or an archive pack picked by the user ---------- */
window.XAPP_V = "4";
(async () => {
  const gret = XGD.ready ? XGD.takeReturn() : null;   // coming back from a Google sign-in?
  if (window.XDATA) {
    // the clinic PC's own archive: also show what was added from phones (when this PC is linked to Drive)
    if (XGD.on() || (gret && gret.ok)) {
      try {
        if (await XGD.boot(gret, true)) {
          window.XLOCAL = window.XDATA;
          window.XDATA = XGD.data(window.XLOCAL);
          window.XGD_MODE = "merge";
        }
      } catch (e) {}
    }
    return startApp();
  }
  const boot = document.getElementById("boot");
  const say = h => { if (boot) boot.innerHTML = `<div style="text-align:center;padding:24px;max-width:420px;line-height:1.9">${h}</div>`; };
  const gesc = s => String(s).replace(/[&<>]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;"}[c]));
  const BTN = "display:block;width:100%;border:0;border-radius:14px;padding:15px;font-size:1.05rem;font-weight:700;cursor:pointer;margin-top:14px";
  /* ---- the archive from the clinic Google Drive (the normal way on phones / tablets) */
  if (XGD.ready && (XGD.on() || gret)) {
    say("جاري فتح الأرشيف من جوجل درايف…");
    try {
      if (await XGD.boot(gret, false)) {
        window.XDATA = XGD.data();
        window.XGD_MODE = "drive";
        return startApp();
      }
      return;
    } catch (e) {
      const why = e.noroot ? `الحساب ده (${gesc(XGD.email() || "اللي دخلت بيه")}) مفيهوش أرشيف الأشعة. ادخل بحساب العيادة.`
        : e.auth ? "محتاج تدخل بحساب جوجل بتاع العيادة."
        : navigator.onLine ? "الأرشيف ما اتفتحش (" + gesc(e.message || e) + ")." : "مفيش إنترنت، والأرشيف لسه ما اتحفظش على الجهاز ده.";
      say(`<div style="font-size:1.3rem;color:#e8edf7;margin-bottom:8px">أرشيف الأشعة</div>${why}
        <button id="gsign" type="button" style="${BTN};background:#3b82f6;color:#fff">دخول بحساب جوجل</button>
        <button id="gretry" type="button" style="${BTN};background:#1e293b;color:#cbd5e1">حاول تاني</button>`);
      document.getElementById("gsign").onclick = () => { if (e.noroot) XGD.signOut(); XGD.auth(true, "#/"); };
      document.getElementById("gretry").onclick = () => location.reload();
      return;
    }
  }
  async function openPack(file, saved) {
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (new TextDecoder().decode(head.slice(0, 8)) !== "XRPACK1\n") throw new Error("bad");
    const n = new DataView(head.buffer).getUint32(8, true);
    const idx = JSON.parse(await file.slice(12, 12 + n).text());
    window.XDATA = idx.data;
    window.XPACK = {file, base: 12 + n, img: idx.img, saved: !!saved};
    startApp();
  }
  let root = null;
  try { root = await navigator.storage.getDirectory(); } catch (e) {}
  if (root) {
    try { const f = await (await root.getFileHandle("archive.xrpack")).getFile(); if (f.size > 12) return await openPack(f, true); } catch (e) {}
  }
  const pick = msg => {
    say(`<div style="font-size:1.3rem;color:#e8edf7;margin-bottom:8px">أرشيف الأشعة</div>${msg || (XGD.ready ? "ادخل بحساب جوجل بتاع العيادة، والأرشيف هيفتح ويتحدث لوحده." : "اختار ملف الأرشيف <b>XRay Archive.xrpack</b> من على الجهاز.")}
      ${XGD.ready ? `<button id="gsign" type="button" style="${BTN};background:#3b82f6;color:#fff">دخول بحساب جوجل</button>
      <div style="font-size:.85rem;margin-top:22px">أو اختار ملف أرشيف <b>.xrpack</b> من على الجهاز (من غير تحديث تلقائي):</div>` : ""}
      <div style="margin-top:${XGD.ready ? 8 : 18}px;background:${XGD.ready ? "#1e293b" : "#3b82f6"};border-radius:14px;padding:14px">
      <input id="pk" type="file" style="width:100%;color:#fff;font-size:1rem"></div>
      <div id="pkst" style="font-size:.9rem;margin-top:12px;min-height:1.5em"></div>
      ${root ? '<div style="font-size:.8rem;margin-top:6px">هيتحفظ على الجهاز، ومش هتحتاج تختاره تاني.</div>' : ""}`);
    const st = t => { const d = document.getElementById("pkst"); if (d) d.textContent = t; };
    const onFile = async file => {
      if (!file) return st("ما اتختارش ملف.");
      try {
        st("جاري قراءة الملف… (" + Math.round(file.size / 1048576) + " MB)");
        const head = new TextDecoder().decode(await file.slice(0, 8).arrayBuffer());
        if (head !== "XRPACK1\n") return pick('<span style="color:#fca5a5">ده مش ملف الأرشيف (' + esc(file.name) + '). اختار الملف اللي آخره xrpack.</span>');
        await openPack(file, false);          // show the archive right away
        if (root) saveCopy(file);             // then keep a private copy in the background
      } catch (x) { pick('<span style="color:#fca5a5">الملف ما اتفتحش: ' + esc((x && (x.name + " " + x.message)) || x) + '</span>'); }
    };
    const inp = document.getElementById("pk");
    inp.onchange = e => onFile(e.target.files[0]);
    const gs = document.getElementById("gsign");
    if (gs) gs.onclick = () => XGD.auth(true, "#/");
    boot.ondragover = e => e.preventDefault();
    boot.ondrop = e => { e.preventDefault(); onFile(e.dataTransfer.files[0]); };
  };
  const esc = s => String(s).replace(/[&<>]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;"}[c]));
  async function saveCopy(file) {
    const t = document.createElement("div");
    t.style.cssText = "position:fixed;bottom:10px;left:10px;z-index:99;background:#1e293b;color:#cbd5e1;padding:6px 12px;border-radius:10px;font-size:.8rem;direction:rtl";
    document.body.appendChild(t);
    try {
      if (navigator.storage.persist) navigator.storage.persist();
      const h = await root.getFileHandle("archive.xrpack", {create: true});
      const w = await h.createWritable();
      const CH = 4 * 1048576;
      for (let o = 0; o < file.size; o += CH) {
        await w.write(file.slice(o, o + CH));
        t.textContent = "جاري حفظ الأرشيف على الجهاز… " + Math.round(Math.min(o + CH, file.size) / file.size * 100) + "٪";
      }
      await w.close();
      t.textContent = "الأرشيف اتحفظ ✔ المرة الجاية هيفتح لوحده";
    } catch (x) {
      try { await root.removeEntry("archive.xrpack"); } catch (y) {}
      t.textContent = "الأرشيف ما اتحفظش على الجهاز (" + ((x && x.name) || "خطأ") + ") — هتختاره كل مرة";
    }
    setTimeout(() => t.remove(), 6000);
  }
  pick();
})();
