// Game day: one screen for the table. Rules search, tonight's map, and each
// faction's notes, for a planned game (/games/<id>/day).
//
// It keeps working without a connection. The last game day opened is saved on
// the phone, without passwords, and cleared on sign-out. Rules, tiles and
// symbols come from the service worker's cache.

import { $, $$, esc, plural, store } from "../lib.js";
import { navigate } from "../router.js";
import { hydrateSymbols } from "../factions.js";
import { get } from "./api.js";
import { factionName } from "./names.js";
import { loadMapModel, loadArt, drawMapWithLabels } from "../map/load.js";
import { loadRules } from "../rules/data.js";
import { rewriteLinks, citeButtons, showSources } from "../rules/page.js";
import { pageUrl, searchUrl } from "../rules/urls.js";
import { dayLong, expansionsText, safeTiLink, safeMiltyLink, sym, copyText, todayLocal } from "./ui.js";

// ── Which game is on ───────────────────────────────────────────────────────

const NIGHT_ENDS = 6; // games run past midnight, so until 6 am it's still last night's

export function isGameDay(g, now = new Date()) {
  if (g?.status !== "planned") return false;
  const night = new Date(now);
  if (now.getHours() < NIGHT_ENDS) night.setDate(night.getDate() - 1);
  return g.played_on === todayLocal(now) || g.played_on === todayLocal(night);
}

// Tonight's game from a list: one you're seated in if there is one.
export function gameToday(games, me) {
  const today = games.filter((g) => isGameDay(g));
  return today.find((g) => g.seats.some((s) => s.player_id === me.id)) ?? today[0] ?? null;
}

export const dayHref = (id) => `/games/${id}/day`;

// ── The copy kept on the phone ─────────────────────────────────────────────

const SAVED = "gameDay";
const KEPT = ["id", "status", "played_on", "points_to_win", "pok", "te", "map_string", "notes", "seats", "ti_assistant_url", "milty_url"];

const saveDay = (g, me) =>
  store.set(SAVED, { me: me.id, at: Date.now(), game: Object.fromEntries(KEPT.map((k) => [k, g[k]])) });
export const forgetDay = () => store.set(SAVED, null);

// The saved game for an offline visit to /games (tonight's only) or /games/<id>/day.
export function savedDayFor(rest) {
  const saved = store.get(SAVED, null);
  if (!saved?.game) return null;
  if (rest === "" ? isGameDay(saved.game) : rest === `/${saved.game.id}/day`) return saved;
  return null;
}

// ── Page ───────────────────────────────────────────────────────────────────

export async function renderDay(env, id) {
  const { ctx, me } = env;
  const { game } = await get(`/api/games/${id}`);
  if (ctx.stale()) return;
  if (game.status !== "planned" || game.deleted_at) {
    if (store.get(SAVED, null)?.game?.id === game.id) forgetDay();
    return navigate(`/games/${id}`, { replace: true });
  }
  saveDay(game, me);
  await draw(env, game, me.id, null);
}

export const renderSavedDay = (env, saved) => draw(env, saved.game, saved.me, saved.at);

async function draw({ main, ctx }, g, meId, savedAt) {
  const tonight = isGameDay(g);
  document.title = `${tonight ? "Tonight's game" : "Game day"} · TI4 Table`;
  const seats = [...g.seats].sort((a, b) => (a.seat_index ?? 99) - (b.seat_index ?? 99));
  const time = savedAt && new Date(savedAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });

  main.innerHTML = `<div class="games-page g-game g-day">
    <header class="day-head">
      <h1>${tonight ? "Tonight’s game" : esc(dayLong(g.played_on))}</h1>
      <p class="gsub">${esc(plural(seats.length, "player"))}, first to ${esc(g.points_to_win)} points, ${esc(expansionsText(g))}.</p>
    </header>
    ${savedAt ? `<p class="day-saved" role="status">You’re offline. This is the plan as of ${esc(time)}.</p>` : ""}
    <form class="day-search" role="search">
      <input type="search" aria-label="Search the rules" placeholder="Search the rules" autocomplete="off" enterkeyhint="search">
      <button class="btn" type="submit">Search</button>
    </form>
    <section class="day-map" aria-label="Map"></section>
    <section aria-labelledby="day-factions"><h2 id="day-factions">Factions at the table</h2>
      <div class="day-seats" role="group" aria-label="Choose a faction">${seats.map((s, i) => seatButton(s, i, meId)).join("")}</div>
      <div class="day-faction rbody"></div>
    </section>
    ${g.notes ? `<h2>Notes</h2><p class="gnotes">${esc(g.notes)}</p>` : ""}
    ${linksHtml(g)}
    <div class="gactions">
      ${g.can_edit ? `<a class="btn btn-primary" href="/games/${g.id}/edit?finish=1">Enter results</a>` : ""}
      <a class="btn" href="/games/${g.id}">Game details</a>
      <a class="btn" href="/games?all=1">All games</a>
    </div>
  </div>`;
  void hydrateSymbols(main);

  $(".day-search", main).addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("input", e.target).value.trim();
    if (q) navigate(searchUrl(q));
  });
  $("[data-copy-pw]", main)?.addEventListener("click", () => copyText(g.ti_assistant_password, "Password copied", $(".gcred code", main)));

  await Promise.all([showMap($(".day-map", main), g, ctx), wireFactions(main, g, seats, meId, ctx)]);
  if (!ctx.stale()) scrollTo(0, ctx.restoring ? (ctx.scroll ?? 0) : 0);
}

function linksHtml(g) {
  const link = (url, label) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  const links = [
    safeTiLink(g.ti_assistant_url) && link(g.ti_assistant_url, "Open in TI Assistant"),
    safeMiltyLink(g.milty_url) && link(g.milty_url, "Open the Milty draft"),
  ].filter(Boolean);
  const pw = g.ti_assistant_password
    ? `<p class="gcred muted">TI Assistant password: <code>${esc(g.ti_assistant_password)}</code> <button type="button" class="btn" data-copy-pw>Copy password</button></p>`
    : "";
  return links.length ? `<p class="glinks">${links.join(" ")}</p>${pw}` : "";
}

// ── Map ────────────────────────────────────────────────────────────────────

// Same remembered choices as the Map page (mapView, mapIds).
async function showMap(box, g, ctx) {
  if (!g.map_string) {
    const add = g.can_edit ? ` <a href="/games/${g.id}/edit">Add the map string to the plan</a> and it shows up here.` : "";
    box.innerHTML = `<p class="muted">No map yet.${add}</p>`;
    return;
  }
  const model = await loadMapModel(g.map_string).catch(() => null);
  if (ctx.stale()) return;
  if (!model) {
    box.innerHTML = `<p class="muted">The map couldn’t be drawn. Check the map string in the plan.</p>`;
    return;
  }
  const labels = {};
  for (const s of g.seats) if (s.seat_index != null) labels[s.seat_index + 1] = { name: s.player_name, faction: s.faction };

  box.innerHTML = `<div class="day-fig"></div>
    <div class="map-controls">
      <div class="view-toggle" role="group" aria-label="Map view">
        <button type="button" data-view="analysis">Planet values</button>
        <button type="button" data-view="art">Tile art</button>
      </div>
      <button type="button" class="ids-toggle">Tile numbers</button>
    </div>
    <p class="day-more"><a href="/map?m=${esc(encodeURIComponent(g.map_string))}">Full map report</a></p>`;

  const paint = async () => {
    const view = store.get("mapView", "analysis") === "art" ? "art" : "analysis";
    const tileIds = store.get("mapIds", "0") === "1";
    for (const b of $$("[data-view]", box)) b.setAttribute("aria-pressed", String(b.dataset.view === view));
    $(".ids-toggle", box).setAttribute("aria-pressed", String(tileIds));
    const art = view === "art" ? await loadArt() : new Set();
    const svg = await drawMapWithLabels(model, labels, `Map for ${plural(model.report.seats.length, "player")}`, { view, art, tileIds });
    if (!ctx.stale()) $(".day-fig", box).innerHTML = svg;
  };
  box.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.view) store.set("mapView", b.dataset.view);
    else store.set("mapIds", store.get("mapIds", "0") === "1" ? "0" : "1");
    void paint();
  });
  await paint();
}

// ── Factions ───────────────────────────────────────────────────────────────

function seatButton(s, i, meId) {
  const mark = s.faction ? sym(s.faction) : `<span class="day-unpicked" aria-hidden="true">?</span>`;
  const mine = s.player_id === meId;
  return `<button type="button" class="day-seat" data-i="${i}" aria-pressed="false">
    ${mark}<span class="day-name">${mine ? "You" : esc(s.player_name)}</span>
    <span class="visually-hidden">${esc(factionName(s.faction))}</span></button>`;
}

// The Firmament and the Obsidian share one rules page.
const rulesPageId = (faction) => (faction === "F_obsidian" ? "F_firmament" : faction);

// That page marks each heading with its side: "o Black Ops", "x Malevolency".
const sideName = (t) => t.replace(/^o\s+/, "Firmament: ").replace(/^x\s+/, "Obsidian: ");

// A faction's rules page cut at its headings, so each ability opens on its own.
// Leaves out replaced card versions and headings with no notes; the full page has them.
function abilitiesHtml(page) {
  const tpl = document.createElement("template");
  tpl.innerHTML = page.html;
  const out = [];
  for (const h of tpl.content.querySelectorAll("article > h2:not(.removed)")) {
    const notes = [];
    for (let el = h.nextElementSibling; el && el.nodeName !== "H2"; el = el.nextElementSibling) notes.push(el);
    if (!notes.some((el) => el.querySelector("li"))) continue;
    // Plain text in the summary: a link inside it would fight with opening it.
    const kind = h.querySelector("sub")?.textContent.replace(/[()]/g, "") ?? "";
    h.querySelector("sub")?.remove();
    const body = document.createElement("div");
    body.append(...notes);
    for (const a of body.querySelectorAll("a.pn")) a.setAttribute("href", pageUrl(page.id, { anchor: a.dataset.anchor }));
    for (const el of body.querySelectorAll("[id]")) el.removeAttribute("id");
    const kindHtml = kind ? `<span class="day-kind">${esc(kind)}</span>` : "";
    out.push(`<details><summary><span>${esc(sideName(h.textContent.trim()))}</span>${kindHtml}</summary>${body.innerHTML}</details>`);
  }
  return out.join("");
}

function seatLine(s, meId) {
  const parts = [s.player_id === meId ? "You" : s.player_name];
  if (s.color) parts.push(s.color);
  if (s.seat_index != null) parts.push(`seat ${s.seat_index + 1}`);
  if (s.is_speaker_start) parts.push(s.player_id === meId ? "start as speaker" : "starts as speaker");
  return parts.join(", ");
}

async function wireFactions(main, g, seats, meId, ctx) {
  const panel = $(".day-faction", main);
  let rules = null;
  try {
    rules = await loadRules();
  } catch {
    // The panel says so below; the rest of the page still works.
  }
  if (ctx.stale()) return;

  const unpicked = g.can_edit
    ? `<p class="muted"><a href="/games/${g.id}/edit">Pick a faction in the plan</a> to see its notes here.</p>`
    : `<p class="muted">The notes show up here once a faction is picked.</p>`;
  const show = (i) => {
    const s = seats[i];
    for (const b of $$(".day-seat", main)) b.setAttribute("aria-pressed", String(Number(b.dataset.i) === i));
    const page = rules?.byId.get(rulesPageId(s.faction));
    let notes = `<p class="muted">The faction notes didn’t load. Open this page once with a connection and they’ll work offline.</p>`;
    if (!s.faction) notes = unpicked;
    else if (page) notes = `${abilitiesHtml(page)}<p class="day-more"><a href="${esc(pageUrl(page.id))}">Full faction page</a></p>`;
    panel.innerHTML = `<h3>${esc(factionName(s.faction))}</h3><p class="day-who">${esc(seatLine(s, meId))}</p>${notes}`;
    rewriteLinks(panel);
    citeButtons(panel);
  };

  $(".day-seats", main).addEventListener("click", (e) => {
    const b = e.target.closest(".day-seat");
    if (!b) return;
    const i = Number(b.dataset.i);
    // Kept in history so Back from a rules page returns to the same faction.
    history.replaceState({ ...history.state, daySeat: i }, "");
    show(i);
  });
  panel.addEventListener("click", (e) => {
    const cite = e.target.closest(".cite");
    if (cite) showSources(rules, cite);
  });

  const mine = seats.findIndex((s) => s.player_id === meId);
  show(seats[history.state?.daySeat] ? history.state.daySeat : Math.max(mine, 0));
}
