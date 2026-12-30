import { Player, readScore } from "./player.js";

// The same page runs in two places: from the computer, or on the iPad by itself
// (offline/build.py), where songs come from the iPad's own shelf.
const shelf = "offline" in document.documentElement.dataset ? await import("./shelf.js") : null;

const $ = id => document.getElementById(id);
const make = (tag, text) => { const e = document.createElement(tag); if (text != null) e.textContent = text; return e; };
const show = id => { for (const p of ["pair", "library", "reader"]) $(p).hidden = p !== id; keepScreenOn(); };

const onComputer = ["localhost", "127.0.0.1"].includes(location.hostname);
const NO_LINK = onComputer ? "試譜練習沒有在執行。請雙擊「啟動試譜練習」，再使用新打開的網頁。"
  : "連不到電腦。請確認電腦開著、沒有睡眠、試譜練習已啟動，而且在同一個 Wi-Fi。";

const player = new Player(() => refresh());
let osmd, song, part, score, places = [], loop = { from: 0, to: 3 }, zoom = 1, opening = 0;
try { zoom = Number(localStorage.getItem("zoom")) || 1; } catch { /* private browsing */ }

// Browsers allow this only on a secure page, so in practice on the iPad's own copy.
let screenLock;
async function keepScreenOn() {
  const want = !$("reader").hidden && !document.hidden;
  try {
    if (want && (!screenLock || screenLock.released)) screenLock = await navigator.wakeLock?.request("screen");
    else if (!want) await screenLock?.release();
  } catch { /* low battery, or not supported */ }
}

// ---------- songs and pairing ----------

// The songs, or null after showing why there are none.
async function getSongs() {
  if (shelf) return shelf.list();
  let r;
  try { r = await fetch("/api/songs"); } catch { offline(); return null; }
  if (r.status === 401) { show("pair"); $("code").focus(); return null; }
  return r.json();
}

async function getXml(song, part) {
  if (shelf) return shelf.file(song, part);
  const r = await fetch(`/songs/${song}/${part}.musicxml`);
  if (!r.ok) throw new Error(r.status);
  return r.text();
}

async function home() {
  player.pause();
  const list = await getSongs();
  if (!list) return;
  if (!list.length) special = false;
  $("songs").replaceChildren(...list.map(s => {
    const li = make("li");
    li.append(!special ? openRow(s) : shelf ? editRow(s) : pickRow(s));
    return li;
  }));
  show("library");
  $("songs").hidden = $("list-tools").hidden = !list.length;
  showTools(list);
  if (shelf) return;
  showJobs();
  if (onComputer) connectInfo();
}

// ---------- the list: open a song, or (after the button above it) save several / tidy up ----------

let special = false;
let shownSongs = [];
const picked = new Set();

function openRow(s) {
  const b = make("button");
  b.className = "open";
  b.append(make("strong", s.title), make("span", s.from), make("span", s.note));
  b.onclick = () => { location.hash = s.id; };
  return b;
}

function showTools(list) {
  const picking = special && !shelf;
  shownSongs = list;
  $("list-mode").textContent = shelf ? (special ? "完成" : "整理歌單") : special ? "取消" : "存多首到平板";
  $("list-mode").onclick = () => {
    special = !special;
    $("list-note").textContent = "";
    picked.clear();
    for (const s of list) picked.add(s.id);
    home();
  };
  $("pick-all").hidden = $("pick-save").hidden = !picking;
  if (!picking) return;
  const chosen = list.filter(s => picked.has(s.id)), all = chosen.length === list.length;
  $("pick-all").textContent = all ? "全部不選" : "全選";
  $("pick-all").onclick = () => {
    for (const s of list) if (all) picked.delete(s.id); else picked.add(s.id);
    for (const box of $("songs").querySelectorAll("input")) box.checked = !all;
    showTools(list);
  };
  $("pick-save").textContent = `存成一個檔案（${chosen.length} 首）`;
  $("pick-save").disabled = !chosen.length;
  $("pick-save").onclick = async () => {
    $("pick-save").disabled = true;
    try {
      const songs = [];
      for (const s of chosen) songs.push(await pack(s));
      const d = new Date(), two = n => String(n).padStart(2, "0");
      save({ format: "score-practice-song", version: 2, songs },
        `試譜 ${songs.length} 首 ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`);
      special = false;
      $("list-note").textContent = `已存成一個檔案，共 ${songs.length} 首。把它傳到平板後，按「匯入歌曲檔」。`;
      home();
    } catch { $("list-note").textContent = NO_LINK; $("pick-save").disabled = false; }
  };
}

function pickRow(s) {
  const row = make("label"), box = make("input"), text = make("div");
  row.className = "pick";
  box.type = "checkbox"; box.checked = picked.has(s.id);
  box.onchange = () => {
    if (box.checked) picked.add(s.id); else picked.delete(s.id);
    showTools(shownSongs);
  };
  text.append(make("strong", s.title), make("span", s.from));
  row.append(box, text);
  return row;
}

function editRow(s) {
  const row = make("div"), text = make("div"), rename = make("button", "改名"), remove = make("button", "刪除");
  row.className = "edit"; remove.className = "delete";
  rename.ariaLabel = `改名：${s.title}`; remove.ariaLabel = `刪除：${s.title}`;
  text.append(make("strong", s.title), make("span", s.from));
  row.append(text, rename, remove);
  const failed = () => { $("list-note").textContent = "平板無法儲存，請再試一次。"; };
  remove.onclick = async () => {
    if (!confirm(`要從平板刪除「${s.title}」嗎？練習設定也會刪除。之後可以用歌曲檔再匯入。`)) return;
    try {
      await shelf.remove(s.id);
      try { localStorage.removeItem(`song:${s.id}`); } catch { /* private browsing */ }
      $("list-note").textContent = `已刪除：${s.title}`;
      home();
    } catch { failed(); }
  };
  rename.onclick = () => {
    const form = make("form"), name = make("input"), ok = make("button", "儲存"), no = make("button", "取消");
    form.className = "edit"; ok.className = "primary"; no.type = "button";
    name.value = s.title; name.maxLength = 100; name.ariaLabel = "歌名"; name.autocomplete = "off";
    name.placeholder = "空白會改回原本的歌名";
    form.append(name, ok, no);
    form.onsubmit = async e => {
      e.preventDefault();
      try { await shelf.rename(s.id, name.value); $("list-note").textContent = ""; home(); } catch { failed(); }
    };
    no.onclick = () => { form.replaceWith(row); rename.focus(); };
    row.replaceWith(form);
    name.focus(); name.select();
  };
  return row;
}

function offline() {
  show("library");
  $("list-tools").hidden = true;
  $("songs").replaceChildren(make("li", NO_LINK));
  $("songs").firstChild.style.padding = "20px";
}

async function connectInfo() {
  const info = await (await fetch("/api/connect")).json();
  const body = $("connect-body");
  body.replaceChildren();
  if (!info.urls.length) body.append(make("p", "目前只開放這台電腦。請用「啟動試譜練習」開啟，iPad 才連得到。"));
  else {
    body.append(make("p", "iPad 和電腦連同一個 Wi-Fi，用 Safari 開啟："));
    for (const u of info.urls) { const p = make("p"); p.append(make("code", u)); body.append(p); }
    const p = make("p", "配對碼："); p.append(make("code", info.code)); body.append(p);
  }
  $("connect").hidden = false;
}

$("quit").onclick = async () => {
  if (busy && !confirm("還有歌曲沒有採完。關閉後會暫停，下次啟動再接著做。要關閉嗎？")) return;
  try { if (!(await fetch("/api/quit", { method: "POST" })).ok) return; } catch { /* already stopped */ }
  clearTimeout(jobTimer);
  $("import").hidden = $("songs").hidden = $("list-tools").hidden = true;
  $("list-note").textContent = "";
  $("connect").replaceChildren(make("p", "試譜練習已關閉，可以關掉這個網頁。要再使用時，請雙擊「啟動試譜練習」。"));
};

$("pair-form").onsubmit = async e => {
  e.preventDefault();
  $("pair-error").textContent = "";
  try {
    const r = await fetch("/api/pair", { method: "POST", body: JSON.stringify({ code: $("code").value }) });
    if (r.ok) return route();
    $("pair-error").textContent = r.status === 429 ? "輸入錯誤太多次，請等一分鐘再試。" : "配對碼不對，請看電腦上的數字再輸入一次。";
  } catch { $("pair-error").textContent = NO_LINK; }
  $("code").select();
};

// ---------- transcribing from an address ----------

const time = s => s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
let jobTimer, jobCount = 0, busy = false;
async function showJobs() {
  clearTimeout(jobTimer);
  if (shelf || $("library").hidden) return;
  let info;
  try {
    const r = await fetch("/api/jobs");
    if (!r.ok) return;
    info = await r.json();
  } catch { jobTimer = setTimeout(showJobs, 10000); return; }
  $("import").hidden = !info.enabled;
  const finished = info.jobs.length < jobCount;
  jobCount = info.jobs.length;
  if (!jobCount) busy = false;
  if (finished) return home();
  // Keep the rows, and any focused button, while only the progress changes.
  const old = new Map([...$("jobs").children].map(li => [li.dataset.id, li]));
  const rows = info.jobs.map(j => {
    const key = `${j.state}${j.cancelling}`;
    let li = old.get(j.id);
    if (!li || li.dataset.key !== key) {
      const open = li?.querySelector("details").open;
      li = jobRow(j, key);
      li.querySelector("details").open = !!open;
    }
    li.querySelector("ol").replaceChildren(...j.plan.map(p => {
      const s = make("li", p.name);
      s.className = p.state;
      s.append(make("span", p.state === "done" ? (p.seconds == null ? "完成" : `完成，${time(p.seconds)}`)
        : p.state === "running" ? "進行中" : p.state === "failed" ? "失敗" : "還沒開始"));
      return s;
    }));
    showLog(li, j.id);
    li.querySelector("strong").textContent = j.title || "讀取歌曲資料中";
    li.querySelector("span").textContent = j.state === "failed" ? `${j.name}：${j.error}`
      : j.state === "waiting" ? "等待中，前一首完成後開始"
      : j.cancelling ? "取消中…"
      : `第 ${j.step} 步，共 ${j.steps} 步：${j.name}。已 ${time(j.elapsed)}${j.minutes ? `，整首約需 ${j.minutes[0]}～${j.minutes[1]} 分鐘` : ""}`;
    const bar = li.querySelector("progress");
    if (bar) { bar.max = j.steps; bar.value = j.step - 1; }
    return li;
  });
  // Moving a row resets its log's scroll position and any selected text, so only do it on a real change.
  const shown = $("jobs").children;
  if (rows.length !== shown.length || rows.some((r, n) => r !== shown[n])) $("jobs").replaceChildren(...rows);
  busy = info.jobs.some(j => j.state !== "failed");
  if (busy) jobTimer = setTimeout(showJobs, 3000);
}

async function showLog(li, id) {
  const more = li.querySelector("details");
  if (!more.open) return;
  let info;
  try {
    const r = await fetch(`/api/jobs/${id}/log`);
    if (!r.ok) return;
    info = await r.json();
  } catch { return; }
  more.querySelector("p").textContent = `電腦可用記憶體 ${info.memory} GB` +
    (info.quiet == null ? "" : `，記錄在 ${time(info.quiet)}前更新${info.quiet > 120 ? "（有些步驟會安靜幾分鐘，太久會自動停止）" : ""}`);
  const log = more.querySelector("pre");
  const atEnd = log.scrollTop + log.clientHeight > log.scrollHeight - 30;
  if (log.textContent === info.text) return;
  log.textContent = info.text || "還沒有記錄。";
  if (atEnd) log.scrollTop = log.scrollHeight; // stay put when someone scrolled up to read
}

function jobRow(j, key) {
  const li = make("li"), text = make("div");
  li.dataset.id = j.id; li.dataset.key = key; li.className = j.state;
  text.append(make("strong"), make("span"));
  if (j.state === "running") { const p = make("progress"); p.ariaLabel = "採譜進度"; text.append(p); }
  const more = make("details"), log = make("pre");
  log.tabIndex = 0; log.ariaLabel = "即時記錄";
  more.append(make("summary", "步驟與即時記錄"), make("ol"), make("p"), log);
  more.ontoggle = () => showLog(li, j.id);
  text.append(more);
  li.append(text);
  const act = (label, action) => {
    const b = make("button", label);
    b.onclick = async () => {
      b.disabled = true;
      try { await fetch(`/api/jobs/${j.id}/${action}`, { method: "POST" }); } catch { /* the next refresh shows the truth */ }
      showJobs();
    };
    li.append(b);
  };
  if (j.state === "failed") { act("重試", "retry"); act("移除", "remove"); }
  else if (!j.cancelling) act("取消", "remove");
  return li;
}

$("import-form").onsubmit = async e => {
  e.preventDefault();
  $("import-error").textContent = "";
  try {
    const r = await fetch("/api/jobs", { method: "POST", body: JSON.stringify({ url: $("url").value, language: $("language").value }) });
    const answer = await r.json();
    if (r.status === 401) return home();
    if (!r.ok) { $("import-error").textContent = answer.error; return; }
    $("url").value = "";
    if (answer.song) { location.hash = answer.song; return; }
  } catch { $("import-error").textContent = NO_LINK; return; }
  showJobs();
};
document.addEventListener("visibilitychange", () => { keepScreenOn(); if (!document.hidden) showJobs(); });

// ---------- the score ----------

// What each song was last practised with, kept on this device only.
let settings = {};
function recall(id) {
  let s;
  try { s = JSON.parse(localStorage.getItem(`song:${id}`)); } catch { /* private browsing, or damaged */ }
  settings = s && typeof s === "object" ? s : {};
}
function remember(change) {
  Object.assign(settings, change);
  try { localStorage.setItem(`song:${song.id}`, JSON.stringify(settings)); } catch { /* private browsing */ }
}

async function openSong(id) {
  const list = await getSongs();
  if (!list) return;
  song = list.find(s => s.id === id);
  if (!song) { location.hash = ""; return; }
  show("reader");
  $("title").textContent = song.title;
  $("note").textContent = song.note;
  $("tabs").replaceChildren(...song.parts.map(p => {
    const b = make("button", p.name);
    b.role = "tab"; b.dataset.part = p.id;
    b.onclick = () => { remember({ part: p.id }); openPart(p.id); };
    return b;
  }));
  player.pause(); player.rest = 0; player.loop = null;
  loop = { from: 0, to: 3 };
  recall(song.id);
  player.speed = settings.speed >= 0.4 && settings.speed <= 1.2 ? settings.speed : 1;
  $("speed").value = Math.round(player.speed * 100);
  await openPart((song.parts.find(p => p.id === settings.part) ?? song.parts[0]).id, true);
}

async function openPart(id, first) {
  const mine = ++opening;
  const keep = player.beat, go = player.playing;
  player.pause();
  part = id;
  for (const b of $("tabs").children) b.setAttribute("aria-selected", b.dataset.part === id);
  $("pack").hidden = $("pdf").hidden = !!shelf;
  $("pdf").href = `/songs/${song.id}/${id}.pdf`;
  $("pdf").style.visibility = song.parts.find(p => p.id === id).pdf ? "" : "hidden";
  $("status").textContent = "載入樂譜中…";
  try {
    const xml = await getXml(song.id, id);
    if (mine !== opening) return;
    score = readScore(xml);
    player.setScore(score);
    player.rest = Math.min(keep, score.end);
    const { from, to } = settings.loop ?? {}, bars = score.bars;
    // A newer transcription may have fewer bars; then the old loop means nothing.
    if (first && Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from <= to && to < bars.length) {
      loop = { from, to };
      player.loop = { from: bars[from].start, to: bars[to].start + bars[to].len };
      player.rest = player.loop.from;
    }
    osmd ??= new opensheetmusicdisplay.OpenSheetMusicDisplay($("score"), {
      autoResize: false, drawTitle: false, drawSubtitle: false, drawComposer: false, drawPartNames: false, backend: "svg",
      autoGenerateMultipleRestMeasuresFromRestMeasures: false, // every bar needs its own place on the page
    });
    await osmd.load(xml);
    if (mine !== opening) return;
    $("status").textContent = "";
    draw();
    if (go) { player.seek(player.rest); await player.play(false); refresh(); }
  } catch (e) {
    console.error(e);
    if (mine === opening) $("status").textContent = "這份譜打不開。請返回後再試一次。";
  }
}

// One file with every part, for the iPad's own copy to import.
$("pack").onclick = async () => {
  const s = song;
  try {
    save({ format: "score-practice-song", version: 1, ...await pack(s) },
      `試譜 ${s.title.replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/ +/g, " ").trim().slice(0, 50)}`);
  } catch { $("status").textContent = NO_LINK; }
};

async function pack(s) {
  const files = {};
  for (const p of s.parts) files[p.id] = await getXml(s.id, p.id);
  return { files, song: { id: s.id, title: s.title, from: s.from, note: s.note, parts: s.parts.map(p => ({ id: p.id, name: p.name })) } };
}

function save(data, name) {
  const a = make("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  a.download = `${name}.json`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function draw() {
  osmd.zoom = zoom * (innerWidth < 600 ? 0.7 : 1);
  osmd.render();
  const u = 10 * osmd.zoom;
  // Where each bar sits on the page, and the x of each note inside it.
  places = osmd.GraphicSheet.MeasureList.map((row, i) => {
    const box = row[0].PositionAndShape, x = box.AbsolutePosition.x * u, w = box.Size.width * u;
    const stops = row[0].staffEntries
      .map(s => [s.relInMeasureTimestamp.RealValue * 4, s.PositionAndShape.AbsolutePosition.x * u])
      .filter(s => s[0] < score.bars[i].len - 0.001)
      .sort((a, b) => a[0] - b[0]);
    if (!stops.length) stops.push([0, x]);
    stops.push([score.bars[i].len, x + w]);
    return { x, y: box.AbsolutePosition.y * u, w, h: 4 * u, stops };
  });
  loop.to = Math.min(loop.to, places.length - 1);
  refresh();
  follow(true);
}

const barAt = beat => Math.max(0, score.bars.findLastIndex(b => b.start <= beat + 0.001));

function place(el, x, y, w, h) {
  el.style.left = x + "px"; el.style.top = y + "px"; el.style.height = h + "px";
  if (w != null) el.style.width = w + "px";
}

let lastBar = -1;
function follow(force) {
  if (!places.length) return;
  const beat = Math.min(player.beat, score.end - 0.001), i = barAt(beat), p = places[i];
  if (!p) return;
  const at = beat - score.bars[i].start;
  let k = p.stops.findLastIndex(s => s[0] <= at + 0.001);
  k = Math.min(Math.max(k, 0), p.stops.length - 2);
  const [b0, x0] = p.stops[k], [b1, x1] = p.stops[k + 1];
  const part = b1 > b0 ? Math.min(1, Math.max(0, (at - b0) / (b1 - b0))) : 0;
  place($("playhead"), x0 + (x1 - x0) * part, p.y - 14, null, p.h + 28);
  if (i === lastBar && !force) return;
  lastBar = i;
  place($("bar-mark"), p.x, p.y - 12, p.w, p.h + 24);
  if (!player.playing && !force) return;
  const box = $("scroll"), y = p.y + $("sheet").offsetTop;
  if (y - 40 < box.scrollTop || y + p.h * 2.6 > box.scrollTop + box.clientHeight)
    box.scrollTo({ top: Math.max(0, y - 60), behavior: "smooth" });
}

function refresh() {
  $("play").textContent = player.playing ? "暫停" : "播放";
  $("speed-out").textContent = score ? `${Math.round(player.speed * 100)}%（每分鐘 ${Math.round(score.bpm / score.bars[0].pulse * player.speed)} 拍）` : "";
  $("loop").setAttribute("aria-pressed", !!player.loop);
  $("click").setAttribute("aria-pressed", player.click);
  $("count").setAttribute("aria-pressed", player.countIn);
  $("loop-panel").hidden = !player.loop;
  $("loop-from").textContent = loop.from + 1;
  $("loop-to").textContent = loop.to + 1;
  $("loop-marks").replaceChildren(...(player.loop ? places.slice(loop.from, loop.to + 1) : []).map(p => {
    const d = make("div"); place(d, p.x, p.y + p.h + 12, p.w, 4); return d;
  }));
  follow();
  if (player.playing) requestAnimationFrame(step);
}

let stepping = false;
function step() {
  if (stepping) return;
  stepping = true;
  const run = () => { if (!player.playing) { stepping = false; follow(); return; } follow(); requestAnimationFrame(run); };
  run();
}

// ---------- controls ----------

const setLoop = () => {
  const a = score.bars[loop.from], b = score.bars[loop.to];
  player.change(() => { player.loop = { from: a.start, to: b.start + b.len }; });
  remember({ loop: { ...loop } });
  refresh();
};

$("back").onclick = () => { location.hash = ""; };
$("play").onclick = async () => { if (player.playing) player.pause(); else await player.play(); refresh(); };
$("start").onclick = () => { player.seek(player.loop ? player.loop.from : 0); refresh(); follow(true); };
$("speed").oninput = e => { player.change(() => { player.speed = e.target.value / 100; }); remember({ speed: player.speed }); refresh(); };
$("click").onclick = () => { player.change(() => { player.click = !player.click; }); refresh(); };
$("count").onclick = () => { player.countIn = !player.countIn; refresh(); };
$("loop").onclick = () => {
  if (player.loop) { player.change(() => { player.loop = null; }); remember({ loop: null }); refresh(); return; }
  loop.from = barAt(player.beat);
  loop.to = Math.min(loop.from + 3, score.bars.length - 1);
  setLoop();
};
$("loop-panel").onclick = e => {
  const b = e.target.closest("button");
  if (!b) return;
  const last = score.bars.length - 1;
  loop[b.dataset.loop] = Math.min(last, Math.max(0, loop[b.dataset.loop] + Number(b.dataset.by)));
  if (loop.from > loop.to) { if (b.dataset.loop === "from") loop.to = loop.from; else loop.from = loop.to; }
  setLoop();
};
const resize = by => {
  zoom = Math.min(1.8, Math.max(0.6, Math.round((zoom + by) * 10) / 10));
  try { localStorage.setItem("zoom", zoom); } catch { /* private browsing */ }
  draw();
};
$("smaller").onclick = () => resize(-0.1);
$("larger").onclick = () => resize(0.1);
$("score").onclick = e => {
  const r = $("sheet").getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const i = places.findIndex(p => x >= p.x && x < p.x + p.w && y > p.y - p.h && y < p.y + p.h * 2);
  if (i < 0) return;
  player.seek(score.bars[i].start);
  refresh(); follow(true);
};
document.onkeydown = e => {
  if (e.code !== "Space" || $("reader").hidden || e.target.closest("button, a, input")) return;
  e.preventDefault(); $("play").click();
};
let timer, width = innerWidth;
addEventListener("resize", () => {
  if (innerWidth === width) return;
  width = innerWidth;
  clearTimeout(timer);
  timer = setTimeout(() => { if (!$("reader").hidden && places.length) draw(); }, 200);
});

function route() {
  const id = decodeURIComponent(location.hash.slice(1));
  return id ? openSong(id) : home();
}
addEventListener("hashchange", route);
shelf?.setup(() => { if ($("reader").hidden) home(); });
window.practice = { player, get places() { return places; }, get score() { return score; } }; // for testing
route();
