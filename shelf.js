// The iPad's own bookshelf: songs are kept in this browser and never sent anywhere.

const $ = id => document.getElementById(id);
const ID = /^[a-z0-9][a-z0-9-]{0,80}$/, PART = /^[a-z0-9-]{1,40}$/;

function open() {
  return new Promise((ok, fail) => {
    const r = indexedDB.open("score-practice", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("songs", { keyPath: "id" });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
}

async function use(mode, fn) {
  const db = await open();
  try {
    return await new Promise((ok, fail) => {
      const t = db.transaction("songs", mode), r = fn(t.objectStore("songs"));
      t.oncomplete = () => ok(r.result);
      t.onabort = t.onerror = () => fail(t.error);
    });
  } finally { db.close(); }
}

export async function list() {
  const all = await use("readonly", s => s.getAll());
  for (const s of all) s.title = s.name || s.title;
  return all.sort((a, b) => a.title.localeCompare(b.title, "zh-Hant"));
}

export async function file(id, part) {
  const song = await use("readonly", s => s.get(id));
  if (!song?.files[part]) throw new Error("missing part");
  return song.files[part];
}

export const remove = id => use("readwrite", s => s.delete(id));

// The new name is kept beside the title, so importing the song again does not undo it.
export function rename(id, name) {
  return use("readwrite", store => {
    const r = store.get(id);
    r.onsuccess = () => {
      const s = r.result;
      if (!s) return;
      s.name = name.trim().slice(0, 100);
      if (s.name === s.title) s.name = "";
      store.put(s);
    };
    return r;
  });
}

// Checks a file of one or several songs, then keeps all of them or none.
// A newer copy of a song replaces the old one.
export async function add(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error("這不是歌曲檔。"); }
  if (d?.format !== "score-practice-song") throw new Error("這不是歌曲檔。");
  if (d.version !== 1 && d.version !== 2) throw new Error("這個歌曲檔比較新，請先連網重新打開一次再匯入。");
  const songs = (d.version === 1 ? [d] : Array.isArray(d.songs) ? d.songs : []).map(check);
  if (!songs.length) throw new Error("歌曲檔不完整，請重新存一次。");
  await use("readwrite", store => {
    let r;
    for (const s of songs) {
      r = store.get(s.id);
      r.onsuccess = e => { s.name = e.target.result?.name || ""; store.put(s); };
    }
    return r;
  });
  return songs.map(s => s.name || s.title);
}

function check(d) {
  const s = d?.song, words = [s?.title, s?.from, s?.note];
  const good = ID.test(s?.id) && words.every(x => typeof x === "string" && x.length < 1000) && Array.isArray(s.parts) &&
    s.parts.length > 0 && s.parts.length < 20 && s.parts.every(p => PART.test(p?.id) && typeof p.name === "string" &&
      typeof d.files?.[p.id] === "string" && d.files[p.id].includes("<score-partwise"));
  if (!good) throw new Error("歌曲檔不完整，請重新存一次。");
  const parts = s.parts.map(p => ({ id: p.id, name: p.name.slice(0, 60) }));
  return { id: s.id, title: s.title, from: s.from, note: s.note, parts, files: Object.fromEntries(parts.map(p => [p.id, d.files[p.id]])) };
}

// Shows the import button, or on an iPad first how to put the page on the home
// screen: Safari and the home-screen app keep separate storage.
export function setup(changed) {
  const inSafari = navigator.standalone === false;
  $("shelf").hidden = false;
  $("shelf-home").hidden = !inSafari;
  $("shelf-tools").hidden = inSafari;
  $("shelf-add").onclick = () => $("shelf-file").click();
  $("shelf-file").onchange = async e => {
    const files = [...e.target.files], done = [], failed = [];
    $("shelf-error").textContent = "";
    for (const f of files) {
      try {
        if (f.size > 100e6) throw new Error("檔案太大。");
        done.push(...await add(await f.text()));
      } catch (x) { failed.push(`${f.name}：${x instanceof DOMException ? "平板無法儲存，請確認還有空間。" : x.message}`); }
    }
    e.target.value = "";
    $("shelf-done").textContent = done.length > 3 ? `已存到平板，共 ${done.length} 首。` : done.length ? `已存到平板：${done.join("、")}` : "";
    $("shelf-error").textContent = failed.join(" ");
    if (done.length) { navigator.storage?.persist?.(); changed(); }
  };
  if (!inSafari) ready();
}

async function ready() {
  const say = t => { $("shelf-ready").textContent = t; };
  if (!("serviceWorker" in navigator)) return say("這個瀏覽器不能離線使用。");
  say("正在準備離線使用，請先保持連網…");
  try {
    await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready; // only once every file is stored
    say("離線已準備好，沒有網路也能使用。");
  } catch {
    say(navigator.serviceWorker.controller ? "離線已準備好，沒有網路也能使用。" : "還沒準備好離線使用，請連網後重新打開。");
  }
}
