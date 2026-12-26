// Safety net on the page's calculations — run before every deploy
// (deploy.sh). Expected values are worked out by hand in the comments,
// except the notes, which are compared to tests/golden-notes.json.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadPage } from "./page.mjs";

const { T, errors, close } = loadPage();
after(close);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, a + " ≠ " + b);
const plain = (s) => String(s).replace(/[  ]/g, " "); // the page uses non-breaking spaces

test("la page démarre sans erreur de script", () => {
  assert.deepEqual(errors, []);
});

// ---------- formats ----------
test("fmtUSD : centimes sous 100 $, aucun à partir de 100 $", () => {
  assert.equal(plain(T.fmtUSD(12.5)), "12,50 $");
  assert.equal(plain(T.fmtUSD(99.994)), "99,99 $");
  assert.equal(plain(T.fmtUSD(99.996)), "100 $"); // rounds to 100,00 → no cents
  assert.equal(plain(T.fmtUSD(1234.5)), "1 235 $");
  assert.equal(plain(T.fmtUSD(-45.2)), "-45,20 $");
  assert.equal(plain(T.fmtUSDSigned(250)), "+250 $");
  assert.equal(plain(T.fmtUSDSigned(-3)), "-3,00 $");
});
test("fmtCents et fmtPct : virgule française, signe + sur les gains", () => {
  assert.equal(plain(T.fmtCents(0.375)), "37,5 ¢");
  assert.equal(plain(T.fmtCents(0.999)), "99,9 ¢");
  assert.equal(plain(T.fmtPct(12.345)), "+12,35 %");
  assert.equal(plain(T.fmtPct(-4)), "-4,00 %");
  assert.equal(plain(T.fmtPct(0)), "0,00 %");
});
test("isPriceDecided : seulement à 0,05 ¢ des bornes", () => {
  assert.equal(T.isPriceDecided(0.9995), true);
  assert.equal(T.isPriceDecided(0.999), false);
  assert.equal(T.isPriceDecided(0.0005), true);
  assert.equal(T.isPriceDecided(0.5), false);
  assert.equal(T.isPriceDecided(null), false);
});

// ---------- PnL / ROI ----------
const bet = (o) => Object.assign({ question: "A vs B", leaderName: "A", leaderPriceAtSnapshot: 0.4, winningSide: "A" }, o);
test("PnL d'un pari gagné : mise × (1/cote − 1)", () => {
  near(T.hypotheticalFlatPnl(bet(), 100), 150); // 100 × (1/0,40 − 1)
  near(T.hypotheticalFlatPnl(bet({ leaderPriceAtSnapshot: 0.8 }), 50), 12.5); // 50 × 0,25
});
test("PnL d'un pari perdu : −mise, y compris « l'autre camp » inconnu", () => {
  near(T.hypotheticalFlatPnl(bet({ winningSide: "B" }), 100), -100);
  near(T.hypotheticalFlatPnl(bet({ winningSide: T.OTHER_SIDE_SENTINEL }), 100), -100);
});
test("pas de PnL tant que le résultat ou la cote manque", () => {
  assert.equal(T.hypotheticalFlatPnl(bet({ winningSide: null }), 100), null);
  assert.equal(T.hypotheticalFlatPnl(bet({ leaderPriceAtSnapshot: null }), 100), null);
  assert.equal(T.hypotheticalFlatPnl(bet({ leaderPriceAtSnapshot: 0 }), 100), null);
});
test("pari réel de Seb : le PnL réel prime, à l'échelle de la mise demandée", () => {
  const seb = bet({ realPnl: 30, stakeUsd: 200 }); // formula alone would give +300
  near(T.hypotheticalFlatPnl(seb, 200), 30);
  near(T.hypotheticalFlatPnl(seb, 100), 15);
});
test("Saison : mise fixe ; Mes Positions : la mise de chaque pari", () => {
  const list = [bet({ stakeUsd: 20 }), bet({ stakeUsd: 60, winningSide: "B" }), bet({ stakeUsd: 10, winningSide: null })];
  const F = T.HYPOTHETICAL_FLAT_STAKE;
  const s = T.aggregateFlatPnl(list, T.SNAPSHOTS_STORE); // +1,5 F − F over 2 F staked
  assert.equal(s.count, 2);
  near(s.pnl, 0.5 * F); near(s.stakeSum, 2 * F); near(s.roi, 25);
  const p = T.aggregateFlatPnl(list, T.POSITIONS_STORE); // +30 − 60 over 80 staked
  near(p.pnl, -30); near(p.stakeSum, 80); near(p.roi, -37.5);
});
test("ROI nul sans pari décidé", () => {
  const r = T.aggregateFlatPnl([bet({ winningSide: null })], T.SNAPSHOTS_STORE);
  assert.equal(r.count, 0); assert.equal(r.roi, null);
});
test("Comparateur (1 000 $) : gagné, perdu, pas encore joué", () => {
  near(T.crPnl(1, 0.5), 1000);
  near(T.crPnl(1, 0.8), 250);
  assert.equal(T.crPnl(0, 0.5), -1000);
  assert.equal(T.crPnl(null, 0.5), 0);
});

// ---------- cashout ----------
test("cashout : étiquette avec le prix de vente", () => {
  assert.equal(plain(T.snapCashoutTag({ cashout: { price: 0.75 } })), "💸 Cashout à 75,0 ¢ · ");
  assert.equal(plain(T.snapCashoutTag({ cashout: { price: 0.6, part: true } })), "💸 Cashout partiel à 60,0 ¢ · ");
  assert.equal(T.snapCashoutTag({}), "");
});
test("cashout : ce que garder aurait donné, et l'écart", () => {
  // 100 $ at 50 ¢, sold for +40 $; held to a win it was +100 $ → cost 60 $
  const cost = plain(T.snapCashoutFinalHtml(bet({ leaderPriceAtSnapshot: 0.5, stakeUsd: 100, realPnl: 40, cashout: { hold: 100, price: 0.7 } }), T.POSITIONS_STORE));
  assert.match(cost, /A gagnant/); assert.match(cost, /gardé : \+100 \$/); assert.match(cost, /coûté 60,00 \$/);
  // sold for −20 $; held to a loss it was −100 $ → saved 80 $
  const saved = plain(T.snapCashoutFinalHtml(bet({ leaderPriceAtSnapshot: 0.5, stakeUsd: 100, realPnl: -20, winningSide: "B", cashout: { hold: -100, price: 0.4 } }), T.POSITIONS_STORE));
  assert.match(saved, /A perdant/); assert.match(saved, /gardé : -100 \$/); assert.match(saved, /sauvé 80,00 \$/);
  assert.match(T.snapCashoutFinalHtml(bet({ cashout: { hold: null, price: 0.7 } }), T.POSITIONS_STORE), /pas encore connu/);
});

// ---------- note ----------
test("consensusGate : rampe linéaire entre le plancher et 1", () => {
  near(T.consensusGate(0, 0.5, 0.2), 0.2);
  near(T.consensusGate(0.25, 0.5, 0.2), 0.6); // halfway up the ramp
  near(T.consensusGate(0.5, 0.5, 0.2), 1);
  near(T.consensusGate(2, 0.5, 0.2), 1); // capped
});
const golden = JSON.parse(readFileSync(new URL("./golden-notes.json", import.meta.url), "utf8"));
test("notes : " + golden.length + " snapshots réels donnent la même note qu'à la référence", () => {
  const drift = [];
  golden.forEach((c) => {
    const out = T.normalizeSnapshotNumbers(JSON.parse(JSON.stringify(c.input)));
    const got = { note: out.noteAtSnapshot, leaderName: out.leaderName, traderCount: out.traderCount, totalStake: Math.round(out.totalStake * 100) / 100 };
    if (JSON.stringify(got) !== JSON.stringify(c.expected)) drift.push(c.input.question + " : " + JSON.stringify(c.expected) + " → " + JSON.stringify(got));
  });
  assert.deepEqual(drift, [], "notes changées (si c'est voulu : node tests/make-golden.mjs)");
});
test("note : toujours entre 0 et 10, camp majoritaire en tête", () => {
  golden.forEach((c) => {
    assert.ok(c.expected.note >= 0 && c.expected.note <= 10, c.input.question);
    const top = c.input.sides.slice().sort((a, b) => b.traderCount - a.traderCount || b.stake - a.stake)[0];
    if (top.traders.every((t) => t.stake >= 1000)) assert.equal(c.expected.leaderName, top.name, c.input.question);
  });
});

// ---------- type de pari ----------
test("Type : props = événement Polymarket sans date dans le slug", () => {
  assert.equal(T.isLongTermSlug("epl-winner-2026-27"), true);
  assert.equal(T.isLongTermSlug("epl-ars-che-2026-11-08"), false);
  assert.equal(T.isLongTermSlug(""), false);
  assert.equal(T.snapOrigin({ eventSlug: "epl-winner-2026-27", isManual: true }), "props");
  assert.equal(T.snapOrigin({ eventSlug: "epl-ars-che-2026-11-08", isManual: true }), "manual");
  assert.equal(T.snapOrigin({ eventSlug: "epl-ars-che-2026-11-08", cmp: {} }), "cmp");
  assert.equal(T.snapOrigin({ eventSlug: "epl-ars-che-2026-11-08", origin: "fin" }), "fin");
  assert.equal(T.snapOrigin({ eventSlug: "epl-ars-che-2026-11-08" }), "auto");
});

// ---------- synchro / stockage ----------
test("fiche incomplète (sans question ou sans date) écartée", () => {
  assert.equal(T.isCompleteRecord({ id: "a", question: "Q", savedAt: "2026-11-01T10:00:00Z" }), true);
  assert.equal(T.isCompleteRecord({ id: "a", winningSide: "A" }), false);
  assert.equal(T.isCompleteRecord({ id: "a", question: "Q", savedAt: "pas une date" }), false);
});
test("stockage local : le HTML de carte n'est retiré que s'il est reconstructible, le lien est gardé", () => {
  const html = '<a href="https://polymarket.com/fr/event/epl-ars-che-2026-11-08">x</a>';
  const [auto, manual, noSides] = T.compactForStorage([
    { id: 1, cardHtml: html, sides: [{ name: "A" }] },
    { id: 2, cardHtml: html, sides: [{ name: "A" }], isManual: true },
    { id: 3, cardHtml: html },
  ]);
  assert.equal(auto.cardHtml, undefined); assert.equal(auto.eventSlug, "epl-ars-che-2026-11-08");
  assert.equal(manual.cardHtml, html);
  assert.equal(noSides.cardHtml, html);
});
test("opérations de synchro : chacune ne touche que sa fiche", () => {
  const base = [{ id: "a", question: "Q1", savedAt: "2026-11-01T10:00:00Z" }, { id: "b", question: "Q2", savedAt: "2026-11-02T10:00:00Z" }];
  const ap = (op) => T.applyOpToList(JSON.parse(JSON.stringify(base)), op);
  const other = (l) => assert.deepEqual(l.find((s) => s.id === "b"), base[1]);
  let l = ap({ type: "setSide", id: "a", winningSide: "A" }); assert.equal(l[0].winningSide, "A"); other(l);
  l = ap({ type: "setConf", id: "a", confidence: "S" }); assert.equal(l[0].confidence, "S"); other(l);
  l = ap({ type: "editPosition", id: "a", patch: { stakeUsd: 50, comment: "ok" } }); assert.equal(l[0].stakeUsd, 50); assert.equal(l[0].comment, "ok"); assert.equal(l[0].question, "Q1"); other(l);
  l = ap({ type: "setSavedAt", id: "a", savedAt: "2026-11-03T10:00:00Z" }); assert.equal(l[0].savedAt, "2026-11-03T10:00:00Z"); other(l);
  l = ap({ type: "trash", id: "a", deletedAt: "2026-11-04T10:00:00Z" }); assert.equal(l.find((s) => s.id === "a").deletedAt, "2026-11-04T10:00:00Z"); other(l);
  l = T.applyOpToList(l, { type: "restore", id: "a" }); assert.equal(l.find((s) => s.id === "a").deletedAt, undefined);
  l = ap({ type: "delete", id: "a" }); assert.deepEqual(l.map((s) => s.id), ["b"]);
  l = ap({ type: "add", id: "c", snapshot: { id: "c", question: "Q3", savedAt: "2026-11-05T10:00:00Z" } }); assert.equal(l.length, 3);
  assert.deepEqual(ap({ type: "inconnu", id: "a" }), base);
});

test("stockage plein : la liste passe dans le stockage de secours et reste lisible", () => {
  const key = "vtTestBigList", list = [{ id: "a1", question: "Lens – Lille", savedAt: "2026-11-09T20:00:00Z" }];
  const ls = T.__ls;
  const orig = ls.setItem;
  Object.getPrototypeOf(ls).setItem = function (k) { if (k === key) throw new Error("QuotaExceededError"); return orig.apply(this, arguments); };
  try {
    assert.equal(T.storeListSafely(key, list), true);
    assert.equal(typeof T.bigMem[key], "string");
    assert.deepEqual(JSON.parse(JSON.stringify(T.readStoredList(key))), list);
    // a later save of the same list goes straight to the fallback store
    assert.equal(T.storeListSafely(key, list.concat([{ id: "b2", question: "Lyon – OM", savedAt: "2026-11-10T20:00:00Z" }])), true);
    assert.equal(T.readStoredList(key).length, 2);
  } finally { Object.getPrototypeOf(ls).setItem = orig; delete T.bigMem[key]; }
});

// A page with bets already stored draws charts, stats and cards at start-up,
// before every table of the script exists: a function called there that
// needs a later table breaks the whole page (seen 2026-11-21, sports).
test("la page démarre aussi avec des paris déjà enregistrés", () => {
  const base = { savedAt: "2026-11-01T18:00:00.000Z", eventDate: "2026-11-01T19:00:00.000Z", leaderPriceAtSnapshot: 0.8 };
  const seed = { vtSnapshots: [
    { ...base, id: "t1", question: "Will Arsenal FC win on 2026-11-01?", leaderName: "Yes", winningSide: "Yes", eventSlug: "epl-ars-che-2026-11-01", isManual: true, confidence: "A", realStake: 500 },
    { ...base, id: "t2", question: "Lens – Lille", leaderName: "Lens", winningSide: "Lille", isManual: true, confidence: "B", stakeUsd: 300, liveMin: 75 },
    { ...base, id: "t3", question: "Lyon – OM", leaderName: "Lyon", winningSide: "Lyon", isManual: true, cmp: { comp: "Ligue 1", delta: 120, slug: "fl1-lyo-om-2026-11-01" }, closePrice: 0.84 },
    { ...base, id: "t4", question: "Will Nice be relegated from the 2026-27 Ligue 1?", leaderName: "No", eventSlug: "will-nice-be-relegated", isManual: true, stakeUsd: 20 },
    { ...base, id: "t5", question: "Finland vs. San Marino", leaderName: "Finland", winningSide: "Finland", isManual: true, eventDate: "2026-10-12T19:00:00.000Z", savedAt: "2026-10-12T18:00:00.000Z" },
  ] };
  const p = loadPage(seed);
  try {
    assert.deepEqual(p.errors, []);
    assert.equal(p.T.SNAPSHOTS_STORE.load().length, 5);
    // hidden tabs are drawn when opened (2026-12-11)
    assert.ok(!p.T.__doc.querySelector("#tab-snapshots.active") || p.T.__doc.querySelector("#snapshots-snapPnlChartBox svg"));
    p.T.__doc.querySelector('.tab-btn[data-tab="snapshots"]').click();
    assert.deepEqual(p.errors, []);
    assert.ok(p.T.__doc.querySelector("#snapshots-snapPnlChartBox svg"), "le graphique de Saison est dessiné");
    assert.ok(p.T.__doc.querySelectorAll(".snap-search-results > *").length >= 4, "les cartes sont affichées");
  } finally { p.close(); }
});

test("filtre Sports : chaque sport a ses propres lettres, et les deux raccourcis", () => {
  const bet = (slug, confidence) => ({ id: slug + confidence, question: "x", eventSlug: slug + "-aaa-bbb-2026-11-01", confidence });
  const L1 = T.snapSportBucket(bet("fl1", "A")), PL = T.snapSportBucket(bet("epl", "A"));
  assert.match(L1, /Ligue 1$/); assert.match(PL, /Premier League$/);
  const st = {};
  const pass = (slug, c) => T.sportFilterPasses(st, bet(slug, c));
  assert.equal(pass("lal", "B"), true); // aucun filtre : tout passe
  T.sportTierToggle(st, L1, "A-"); // « A- » de Ligue 1 seulement
  assert.equal(pass("fl1", "A-"), true); assert.equal(pass("fl1", "A"), false);
  assert.equal(pass("epl", "A-"), false, "A- de Premier League ne s'allume pas");
  T.sportTierToggle(st, PL, "S");
  assert.equal(pass("epl", "S"), true); assert.equal(pass("epl", "A-"), false); assert.equal(pass("fl1", "S"), false);
  T.sportTierToggle(st, L1, "A-"); // on retire la seule lettre : le sport sort du filtre
  assert.equal(pass("fl1", "A-"), false); assert.equal(T.sportSelLabels(st).join(" | "), PL + " (S)");
  T.sportToggle(st, PL); T.sportToggle(st, L1); // ligne cliquée : sport entier
  assert.equal(pass("fl1", "B"), true); assert.equal(pass("epl", "S"), false);
  T.sportTierToggle(st, L1, "B"); // sport entier, on retire une lettre
  assert.equal(pass("fl1", "B"), false); assert.equal(pass("fl1", "A-"), true);
  const [onlyTwo, plusSA] = T.sportPresets();
  st.pnlChartSportSel = onlyTwo.sel;
  assert.equal(pass("fl1", "B"), true); assert.equal(pass("epl", null), true); assert.equal(pass("lal", "S"), false);
  st.pnlChartSportSel = plusSA.sel;
  assert.equal(pass("epl", "B"), true); assert.equal(pass("lal", "S"), true); assert.equal(pass("lal", "A"), true);
  assert.equal(pass("lal", "A-"), false); assert.equal(pass("lal", "B"), false); assert.equal(pass("lal", null), false);
  T.sportTierToggle(st, T.snapSportBucket(bet("lal", "A")), "A"); // avec « autres sports », une lettre retirée ne vaut que pour ce sport
  assert.equal(pass("lal", "A"), false); assert.equal(pass("lal", "S"), true); assert.equal(pass("sea", "A"), true);
  T.sportToggle(st, ""); assert.equal(pass("lal", "B"), true);
});

test("Confiance : réussite vs seuil de rentabilité (cote d'entrée moyenne)", () => {
  const bet = (i, confidence, price, won) => ({ id: "be" + i, question: "x", leaderName: "Yes", winningSide: won == null ? null : won ? "Yes" : "No", leaderPriceAtSnapshot: price, confidence });
  const list = [bet(1, "A", 0.9, true), bet(2, "A", 0.8, true), bet(3, "A", 0.7, false), bet(4, "A", 0.6, true), // 3 / 4 = 75 %, seuil 75 %
    bet(5, "B", 0.9, false), bet(6, "B", 0.8, true), bet(7, "B", 0.5, null), // en cours : ne compte pas
    bet(8, null, 0.5, true)];
  const rows = T.confBreakEvenRows(list, T.SNAPSHOTS_STORE);
  // Array.from : tableau de la page (autre « realm ») ; + 0 : pas de « -0 »
  const r = (l) => Array.from(rows.find((x) => x[0] === l).slice(1), (v) => Math.round(v * 100) / 100 + 0);
  assert.deepEqual(r("A"), [4, 3, 75, 75, 0]);
  assert.deepEqual(r("B"), [2, 1, 50, 85, -35]);
  assert.deepEqual(r("Sans lettre"), [1, 1, 100, 50, 50]);
  assert.deepEqual(r("Toutes"), [7, 5, 71.43, 74.29, -2.86]);
  assert.equal(T.confBreakEvenRows([bet(9, "A", 0.9, null)], T.SNAPSHOTS_STORE).length, 0);
});

test("Sports : la compétition d'un ancien pari sans lien se lit dans les équipes du titre", () => {
  const g = (q, leader, date) => T.guessCompFromTeams(q, leader, date);
  // même championnat
  assert.equal(g("Rennes - Strasbourg", "Strasbourg +2,5 gagne (live)", "2026-10-25"), "fl1");
  assert.equal(g("OM - RCSA", "RCSA +1,5", "2026-08-21"), "fl1");
  assert.equal(g("Arsenal - Manchester CIty (live 2-0)", "City No", "2026-08-16"), "epl");
  assert.equal(g("Bourmenouth - Sunderland", "Bournemouth -1,5 gagne (live)", "2026-10-18"), "epl"); // faute de frappe
  assert.equal(g("Seville - FC Barcelone", "Barcelone", "2026-09-19"), "lal");
  assert.equal(g("Exact Score: Deportivo Alavés 0 - 0 Getafe CF?", "No", "2026-08-15"), "lal");
  // coupe d'Europe que les deux jouent
  assert.equal(g("Vikingur - Bayern", "Bayern", "2026-10-13"), "ucl");
  assert.equal(g("Bodo Glimt - Borussia", "Dortmund +2,5 gagne", "2026-10-14"), "ucl");
  assert.equal(g("OL - Crystal Palace", "Crystal Palace ou Nul", "2026-10-15"), "uel");
  assert.equal(g("Brighton - Tromso", "Brighton", "2026-08-27"), "col"); // adversaire inconnu, un jeudi
  // même pays, pas le même championnat : la coupe
  assert.equal(g("Arsenal - Fleetwood", "Arsenal", "2026-10-27"), "efl");
  assert.equal(g("Osnabruck - Bayern", "Osnabruck -1,5 buts", "2026-09-02"), "dfb");
  assert.equal(g("Hambourg - Verl", "Hamburg", "2026-08-24"), "dfb"); // adversaire inconnu, pas de coupe d'Europe
  // sélections
  assert.equal(g("Pays Bas - Allemagne", "Allemagne +2,5 gagne", "2026-09-21"), "unl");
  assert.equal(g("Belarus - Saint Marin", "Belarus 1H", "2026-10-03"), "unl");
  assert.equal(g("Tunisie - Botswana", "Tunisie", "2026-09-28"), "afcq");
  // une seule équipe : championnat le week-end, coupe d'Europe en semaine
  assert.equal(g("Will Sunderland AFC win on 2026-08-22?", "No", "2026-08-22"), "epl");
  assert.equal(g("Will RB Leipzig win on 2026-09-10?", "No", "2026-09-10"), "ucl");
  assert.equal(g("Will Vitória SC win on 2026-08-14?", "No", "2026-08-14"), "por"); // pas l'EC Vitória brésilien
  // rien de sûr : pas d'avis
  assert.equal(g("Cleveland Guardians vs. Cincinnati Reds", "Cincinnati Reds", "2026-07-28"), null); // baseball, pas le FC Cincinnati
  assert.equal(g("SE Palmeiras vs. Club Cerro Porteño: O/U 2.5", "Under", "2026-08-12"), null);
  assert.equal(g("Ancien snapshot A", "Oui", "2026-08-15"), null);
  // dans la vue Sports : même libellé qu'un pari qui a son lien Polymarket
  const typed = T.snapSportBucket({ id: "old1", question: "Lille - PSG", leaderName: "Lille -2,5", eventDate: "2026-08-28" });
  assert.equal(typed, T.snapSportBucket({ id: "new1", question: "x", eventSlug: "fl1-lil-psg-2026-08-28" }));
  assert.equal(T.snapSportBucket({ id: "old2", question: "Arsenal - Fleetwood", leaderName: "Arsenal", eventDate: "2026-10-27" }), "EFL Cup");
});

test("Épargne Avenir : les paris en S, ceux à 92 ¢ et plus, et les props", () => {
  const rec = (o) => Object.assign({ id: "x", isManual: true, eventSlug: "epl-ars-che-2026-12-05", leaderPriceAtSnapshot: 0.6, confidence: "A" }, o);
  assert.equal(T.eaKeep(rec({})), false);
  assert.equal(T.eaKeep(rec({ confidence: "S" })), true);
  assert.equal(T.eaKeep(rec({ confidence: "A-" })), false);
  assert.equal(T.eaKeep(rec({ confidence: "A+" })), false);
  assert.equal(T.eaKeep(rec({ ea: true })), true); // ajouté à la main (bouton 💰)
  // le bouton 💰 de la carte Seb : proposé sur un pari hors critères, allumé une fois ajouté, absent sinon
  const seb = (o) => rec(Object.assign({ sebKey: "0xabc|No", leaderPriceAtSnapshot: 0.914 }, o));
  const sebStore = { name: "seb", allowOriginEdit: true };
  assert.match(T.eaButtonHtml(seb({}), ""), /snap-ea-btn"[^>]*>💰 Épargne Avenir</);
  assert.match(T.eaButtonHtml(seb({ ea: true }), ""), /snap-ea-btn active"[^>]*>💰 Épargne Avenir ✓</);
  assert.equal(T.eaButtonHtml(seb({ leaderPriceAtSnapshot: 0.95 }), ""), "");
  assert.equal(T.eaButtonHtml(rec({}), ""), ""); // pas un pari Seb
  assert.match(T.originButtonsHtml(seb({}), sebStore), /data-snap-id="x" data-store="seb"[^>]*>💰 Épargne Avenir</);
  assert.equal(T.originButtonsHtml(seb({}), { name: "snapshots" }), "");
  assert.equal(T.applyOpToList([seb({})], { type: "editPosition", id: "x", patch: { ea: true } })[0].ea, true);
  assert.equal(T.eaKeep(rec({ leaderPriceAtSnapshot: 0.92 })), true);
  assert.equal(T.eaKeep(rec({ leaderPriceAtSnapshot: 0.9199 })), false);
  assert.equal(T.eaKeep(rec({ confidence: null, eventSlug: "will-nice-be-relegated" })), true); // prop
  assert.equal(T.eaKeep(rec({}), { avg: 0.95 }), true); // le prix d'entrée du pari prime
  // la rubrique principale, puis les anciens onglets de paris dans Archives
  const groups = Array.from(T.TAB_GROUPS, (g) => g.id);
  assert.equal(groups[0], "epargne");
  const arch = T.TAB_GROUPS.filter((g) => g.id === "archives")[0];
  for (const t of ["seb", "seb2", "snapshots", "test"]) assert.ok(Array.from(arch.tabs).includes(t), t);
});

test("onglets Seb : cashouts et props masqués par défaut, les props seulement dans leur catégorie", () => {
  const rec = (o) => Object.assign({ id: "x", isManual: true, eventSlug: "epl-ars-che-2026-12-05", leaderPriceAtSnapshot: 0.95, winningSide: "A", leaderName: "A" }, o);
  const store = (st, seb = true) => ({ openFirst: seb, state: Object.assign({ pnlChartOriginFilter: [], manualVsAutoFilter: null, showSmallStakes: true, pnlChartTierFilter: [], pnlChartTraderFilter: [] }, st) });
  const cash = rec({ cashout: { price: 0.9 } }), prop = rec({ eventSlug: "will-nice-be-relegated" });
  assert.equal(T.sebDefaultHidden(store({}), rec({})), false);
  assert.equal(T.sebDefaultHidden(store({}), cash), true);
  assert.equal(T.sebDefaultHidden(store({ showCashouts: true }), cash), false);
  assert.equal(T.sebDefaultHidden(store({}), prop), true);
  assert.equal(T.sebDefaultHidden(store({ pnlChartOriginFilter: ["props"] }), prop), false);
  assert.equal(T.sebDefaultHidden(store({ pnlChartOriginFilter: ["manual"] }), prop), true);
  assert.equal(T.sebDefaultHidden(store({ manualVsAutoFilter: "props" }), prop), false);
  // les autres onglets (Saison, All Time) ne masquent rien
  assert.equal(T.sebDefaultHidden(store({}, false), cash), false);
  assert.equal(T.sebDefaultHidden(store({}, false), prop), false);
  // la liste filtrée (cartes, stats, panneaux) suit
  const ids = (st) => Array.from(T.pnlChartFilterList([rec({ id: "n" }), Object.assign({}, cash, { id: "c" }), Object.assign({}, prop, { id: "p" })], store(st)), (s) => s.id).join("");
  assert.equal(ids({}), "n");
  assert.equal(ids({ showCashouts: true }), "nc");
  assert.equal(ids({ pnlChartOriginFilter: ["props"] }), "p");
});

// ---------- 🎯 Copiables (2026-12-06) ----------
test("copyAutoRating : note automatique = ROI par pari prudent", () => {
  // ROI prudent = ROI rapproché de 0 de la moitié de la marge ; note = 5 + 4 × prudent ÷ 10 %, demi-points, 1 à 9,5
  assert.equal(T.copyAutoRating({ roi: 0.12, roiMargin: 0.04 }), 9);        // prudent +10 % → 9
  assert.equal(T.copyAutoRating({ roi: 0.012, roiMargin: 0.012 }), 5);      // LeLynxMalynx : +0,6 % → 5,24 → 5
  assert.equal(T.copyAutoRating({ roi: -0.071, roiMargin: 0.013 }), 2.5);   // −6,45 % → 2,42 → 2,5
  assert.equal(T.copyAutoRating({ roi: 0.03, roiMargin: 0.119 }), 5);       // marge plus large que le ROI → rien de prouvé
  assert.equal(T.copyAutoRating({ roi: 0.5, roiMargin: 0 }), 9.5);          // plafond
  assert.equal(T.copyAutoRating({ roi: -0.5, roiMargin: 0 }), 1);           // plancher
  assert.equal(T.copyAutoRating({}), 5);                                    // pas encore mesuré
  assert.equal(T.copyAutoRating(null), 5);
  // chaque nouveau profil encore dans la banque a une note calculée, entre 1 et 9,5
  // (2026-12-26 : les copiables non rentables ont quitté TRADERS ; le 🎯 ne montre que ceux qui y sont)
  const news = Object.keys(T.COPY_PROFILES).filter((n) => T.COPY_PROFILES[n].isNew);
  assert.equal(news.length, 7);
  const kept = news.filter((n) => Array.from(T.TRADERS).some((x) => x.name === n));
  assert.ok(kept.length >= 1);
  for (const n of kept) {
    const t = Array.from(T.TRADERS).filter((x) => x.name === n)[0];
    assert.equal(t.weight, T.copyAutoRating(T.COPY_PROFILES[n]), n);
    assert.ok(t.weight >= 1 && t.weight <= 9.5, n);
  }
});
test("copiables : la taille de la mise pèse fortement dans la note de corrélation", () => {
  assert.equal(T.copyConviction(3000, 1000), 3);
  assert.equal(T.copyConviction(10, 1000), 0.2);   // plancher ×0,2
  assert.equal(T.copyConviction(1e6, 1000), 5);    // plafond ×5
  assert.equal(T.copyConviction(500, 0), 1);       // mise habituelle inconnue
  assert.equal(T.copyVoteWeight(8, 2), 2);
  assert.equal(T.copyVoteWeight(9, 1), 1.25);
  assert.equal(T.copyVoteWeight(4, 1), 0.25);      // jamais sous ×0,25
  // un seul trader, mise habituelle : 1 + 9×(1 − e^−0,25)×0,9 = 2,79 → 2,8
  assert.equal(T.copyCorrelationNote([{ w: 1, n: 1 }]).note, 2.8);
  // même trader à ×3 : 1 + 9×(1 − e^−0,75)×0,9 = 5,27 → 5,3
  assert.equal(T.copyCorrelationNote([{ w: 3, n: 1 }]).note, 5.3);
  // deux d'accord à leur mise habituelle : 1 + 9×(1 − e^−0,5) = 4,54 → 4,5
  assert.equal(T.copyCorrelationNote([{ w: 2, n: 2 }]).note, 4.5);
  // deux à ×5 leur mise habituelle : net 10 → 1 + 9×(1 − e^−2,5) = 9,26 → 9,3
  assert.equal(T.copyCorrelationNote([{ w: 10, n: 2 }]).note, 9.3);
  // camps opposés de même poids : s'annulent
  assert.equal(T.copyCorrelationNote([{ w: 1, n: 1 }, { w: 1, n: 1 }]).note, 1);
  // le camp le plus lourd mène, le camp d'en face se retranche : net 1,5 → 1 + 9×(1 − e^−0,375) = 3,81 → 3,8
  const r = T.copyCorrelationNote([{ w: 0.5, n: 1 }, { w: 2, n: 2 }]);
  assert.equal(r.lead, 1);
  assert.equal(r.note, 3.8);
});
test("recensement : ROI = gain ÷ mise, frais 5 % × (1 − prix), marge méthode delta", () => {
  // 100 $ à 50 ¢ gagné : +100 − 2,50 = +97,50 ; 100 $ à 80 ¢ perdu : −100 − 1 = −101
  const s = T.csStats([{ b: { res: 1 }, p: 0.5 }, { b: { res: 0 }, p: 0.8 }]);
  assert.equal(s.n, 2);
  assert.ok(Math.abs(s.roi - -3.5 / 200) < 1e-12);
  // écarts à roi × mise (−1,75) : +99,25 et −99,25 → 2 × √(2 × 99,25²) ÷ 200
  assert.ok(Math.abs(s.margin - 2 * Math.sqrt(2 * 99.25 * 99.25) / 200) < 1e-12);
  assert.equal(s.win, 0.5);
});
test("recensement : avant-match = l'entrée du suiveur (franchissement + 10 min) avant le coup d'envoi", () => {
  const mk = (t, ko, p, res) => ({ tr: "A", src: "bf", res, m: { ko, sp: "⚽" }, x: [{ t, p, a: null, d: 0, w: [], g: [], h: 0 }, null, null] });
  const f = { tr: "", sp: "", when: "pre", lv: "0", lo: "70", hi: "85", agr: "", hedge: "", src: "", px: "p" };
  const bets = [mk(1000, 1700, 0.75, 1), mk(1000, 1500, 0.75, 1), mk(1000, 1700, 0.9, 1), mk(1000, 1700, 0.75, null)];
  const r = T.csPick(f, bets);
  assert.equal(r.rows.length, 1);  // 2e : entrée à 1600 > coup d'envoi 1500 ; 3e : hors tranche
  assert.equal(r.pending, 1);
});

test("💎 ≥ 90 ¢ : premier franchissement où son prix moyen atteint le minimum, championnat = préfixe de l'événement", () => {
  const b = { m: { ev: "UCL-ast-psg-2026-12-08", sl: "x" }, x: [{ v: 0.89 }, { v: 0.925 }, { v: 0.95 }] };
  assert.equal(T.q9Cross(b, 0.90), 1);
  assert.equal(T.q9Cross(b, 0.95), 2);
  assert.equal(T.q9Cross(b, 0.96), -1);
  assert.equal(T.q9Cross({ x: [{ v: 0.9 }, null, null] }, 0.90), 0);
  assert.equal(T.q9Lg(b), "ucl");
  assert.equal(T.q9Lg({ m: { ev: null, sl: "col-scf-pao-2026-12-10-scf" } }), "col");
});

test("💎 Par match : libellés courts des paris (le match est connu)", () => {
  const L = (ti, o) => { const r = T.q9BetLabel({ m: { ti }, o }); return r.l + (r.c ? " [" + r.c + "]" : ""); };
  assert.equal(L("Exact Score: Real Betis Balompié 1 - 3 Como 1907?", "No"), "Betis 1–3 Como [Non]");
  assert.equal(L("Spread: Coventry City FC (-5.5)", "Manchester United FC"), "Man United +5,5");
  assert.equal(L("Spread: Paris Saint-Germain FC (-3.5)", "Paris Saint-Germain FC"), "PSG −3,5");
  assert.equal(L("Real Betis Balompié vs. Como 1907: O/U 6.5", "Under"), "Moins de 6,5 buts");
  assert.equal(L("AEK vs. LASK Linz: 1st Half O/U 1.5", "Over"), "Plus de 1,5 buts (1re mi-temps)");
  assert.equal(L("BV Borussia 09 Dortmund vs. Villarreal CF: BV Borussia 09 Dortmund O/U 1.5", "Under"), "Moins de 1,5 buts pour Dortmund");
  assert.equal(L("Club Brugge KV vs. Aston Villa FC: O/U 8.5 Total Corners", "Over"), "Plus de 8,5 corners");
  assert.equal(L("Will Club Atlético de Madrid win on 2026-09-09?", "Yes"), "Victoire Atlético [Oui]");
  assert.equal(L("Will AEK vs. LASK Linz end in a draw?", "No"), "Match nul [Non]");
  assert.equal(L("FC Porto vs. Manchester City FC: Both Teams to Score", "Yes"), "Les deux équipes marquent [Oui]");
  assert.equal(L("Liverpool FC to score first vs. Club Atlético de Madrid?", "No"), "Liverpool marque en premier [Non]");
});

test("Test manuel : libellé du pari, prix d'achat et enregistrement", () => {
  const ml = { sportsMarketType: "moneyline", groupItemTitle: "Manchester United FC", outcomes: '["Yes", "No"]', outcomePrices: '["0.485", "0.515"]', bestBid: 0.48, bestAsk: 0.49, conditionId: "0xabc" };
  assert.equal(T.mbLabel(ml, 0), "Manchester United FC gagne");
  assert.equal(T.mbLabel(ml, 1), "Manchester United FC ne gagne pas");
  near(T.mbPrice(ml, 0), 0.49);       // buying Yes = best ask
  near(T.mbPrice(ml, 1), 0.52);       // buying No = 1 − best bid
  assert.equal(T.mbLabel({ sportsMarketType: "moneyline", groupItemTitle: "Draw (A vs. B)", outcomes: '["Yes", "No"]' }, 1), "Pas de match nul");
  assert.equal(T.mbLabel({ sportsMarketType: "moneyline", outcomes: '["Suns", "Rockets"]' }, 1), "Rockets gagne");
  assert.equal(T.mbLabel({ sportsMarketType: "spreads", groupItemTitle: "RB Leipzig (-1.5)", line: -1.5, outcomes: '["RB Leipzig", "Manchester United FC"]' }, 1), "Manchester United FC (+1,5)");
  assert.equal(T.mbLabel({ sportsMarketType: "totals", groupItemTitle: "O/U 2.5", line: 2.5, outcomes: '["Over", "Under"]' }, 1), "moins de 2,5");
  assert.equal(T.mbLabel({ sportsMarketType: "soccer_team_totals", groupItemTitle: "Manchester United FC O/U 0.5", line: 0.5, outcomes: '["Over", "Under"]' }, 0), "Manchester United FC : plus de 0,5");
  const rec = T.mbRecord({ slug: "ucl-mnu-rbl-2026-12-08", title: "Manchester United FC vs. RB Leipzig", startTime: "2026-12-08T20:00:00Z" }, ml, 1, 0.52, "Ligue des Champions");
  assert.equal(rec.question, "Manchester United FC – RB Leipzig");
  assert.equal(rec.leaderName, "Manchester United FC ne gagne pas");
  assert.equal(rec.mb.cid, "0xabc"); assert.equal(rec.mb.oi, 1);
  assert.equal(T.isCmpSideList(rec), true); // never mixed with Saison / All Time
});

test("graphique : un cashout n'est ni gagné ni perdu, sauf s'il perd plus de 100 €", () => {
  assert.equal(T.cashoutNeutral({ cashout: {} }, 40), true);     // sold in profit
  assert.equal(T.cashoutNeutral({ cashout: {} }, -80), true);    // −80 $ ≈ −74 € : under 100 €
  assert.equal(T.cashoutNeutral({ cashout: {} }, -150), false);  // −150 $ ≈ −138 € : a loss
  assert.equal(T.cashoutNeutral({}, -500), false);               // not a cashout: counted as usual
});

test("numéro du trade : ordre des matchs, sans les mises < 50 $, props à part sur les onglets Seb", () => {
  const b = (id, day, o) => Object.assign({ id, eventDate: `2026-10-${day}T18:00:00Z`, savedAt: "2026-10-30T00:00:00Z", stakeUsd: 500, isManual: true }, o);
  const list = [b("c", "20"), b("a", "10"), b("small", "11", { stakeUsd: 5 }), b("prop", "12", { origin: "props" }), b("gone", "13", { deletedAt: "2026-10-14" }), b("b", "15")];
  assert.deepEqual({ ...T.tradeNumbers(list, { openFirst: true }) }, { a: "1", b: "2", c: "3", prop: "P1" });
  assert.deepEqual({ ...T.tradeNumbers(list, {}) }, { a: "1", prop: "2", b: "3", c: "4" });
});

test("📅 intervalle : bornes, bouts ouverts et chiffres de la fenêtre", () => {
  const day = (m, d, h = 0) => new Date(2026, m - 1, d, h).getTime();
  const dom = { t0: day(8, 3), t1: day(12, 21) };
  const same = (r, from, to) => { assert.equal(r.from, from); assert.equal(r.to, to); };
  same(T.rangeNormalize(day(9, 1), day(11, 1), dom), day(9, 1), day(11, 1));
  same(T.rangeNormalize(day(11, 1), day(9, 1), dom), day(9, 1), day(11, 1)); // handles crossed
  same(T.rangeNormalize(day(8, 1), day(11, 1), dom), null, day(11, 1));      // edge reached = open end
  assert.equal(T.rangeNormalize(day(8, 3), day(12, 21), dom), null);         // everything = no filter
  const st = { pnlRange: { from: day(9, 1), to: day(11, 1) } }, at = (t) => ({ eventDate: new Date(t).toISOString(), savedAt: new Date(t).toISOString() });
  assert.equal(T.rangePasses(st, at(day(8, 31, 23))), false);
  assert.equal(T.rangePasses(st, at(day(9, 1, 12))), true);
  assert.equal(T.rangePasses(st, at(day(10, 31, 21))), true);
  assert.equal(T.rangePasses(st, at(day(11, 1, 12))), false);
  assert.equal(T.rangeLabel(st.pnlRange), "du 01/09 au 31/10");
  const o = T.rangeStats([{ t: day(8, 20), pnl: 9, stake: 9 }, { t: day(9, 5), pnl: 50, stake: 1000 }, { t: day(9, 6), pnl: -1000, stake: 1000 }, { t: day(9, 7), pnl: -20, stake: 500, neutral: true }], day(9, 1), day(11, 1));
  assert.deepEqual({ ...o }, { n: 3, pnl: -970, stake: 2500, win: 1, dec: 2 }); // the neutral cashout: in the money, out of the winrate
});

test("Bande de chaleur : paris par jour, trous, changement d'heure", () => {
  const at = (m, d, h, no) => ({ date: new Date(2026, m - 1, d, h), no });
  const c = T.rhythmCells([at(10, 23, 21, 1), at(10, 25, 1, 2), at(10, 25, 23, 3), at(10, 29, 0, 4)]); // 25/10 lasts 25 h in France
  assert.equal(c.map((x) => x.n).join(""), "1020001");
  assert.match(T.rhythmTip(c, 2), /25\/10 — 2 paris · trades n° 2, 3$/);
  assert.equal(T.rhythmTip(c, 4), "du 26/10 au 28/10 — aucun pari pendant 3 jours");
  const long = T.rhythmCells([at(1, 1, 12), at(12, 31, 12)]); // over 310 days: weeks
  assert.equal(long.length, 53);
  assert.equal(long.reduce((a, x) => a + x.n, 0), 2);
});

test("Courbe en dates : chaque pari dans la case de son jour", () => {
  const at = (m, d, h) => ({ date: new Date(2026, m - 1, d, h) });
  const l = [at(10, 1, 15), at(10, 1, 21), at(10, 4, 21), at(10, 10, 21)], x = T.rhythmPositions(l), sp = T.rhythmSpan(l);
  assert.equal(sp.days, 10);
  assert.deepEqual([...x].map((v) => +(v * 10).toFixed(2)), [0.25, 0.75, 3.5, 9.5]);
  assert.ok(T.rhythmAt(sp, +new Date(2026, 9, 3, 12)) === 0.25);
  assert.ok(T.rhythmAt(sp, +new Date(2026, 8, 21)) < 0); // before the first bet: no marker
});

test("Carte sur une ligne : titre du pari en français", () => {
  const f = T.betTitleFr;
  assert.equal(f("Will Racing Club de Lens win on 2026-12-20?", "Yes"), "Lens gagne");
  assert.equal(f("Will Zamora CF win on 2026-12-15?", "No"), "Zamora ne gagne pas");
  assert.equal(f("Spread: ACF Fiorentina (-2.5)", "Cagliari Calcio"), "Cagliari +2,5 contre Fiorentina");
  assert.equal(f("Spread: FC Barcelona (-1.5)", "FC Barcelona"), "Barcelona −1,5");
  assert.equal(f("Spread: Le Mans FC (-1.5)", "Paris FC"), "Paris FC +1,5 contre Le Mans");
  assert.equal(f("FC Lorient vs. Stade Brestois 29: O/U 2.5", "Under"), "Moins de 2,5 buts · Lorient – Brest");
  assert.equal(f("Serbia vs. Germany: Serbia O/U 1.5", "Under"), "Moins de 1,5 buts pour Serbie contre Allemagne");
  assert.equal(f("Spurs vs. Knicks: O/U 221.5", "Over"), "Plus de 221,5 · Spurs – Knicks");
  assert.equal(f("Guayaquil: Daniel Galan vs Mateo Del Pino", "Daniel Galan"), "Daniel Galan bat Mateo Del Pino");
  assert.equal(f("Set Handicap: Seong-Chan Hong (-1.5) vs Yibing Wu (+1.5)", "Yibing Wu"), "Yibing Wu +1,5 set contre Seong-Chan Hong");
  assert.equal(f("Will it rain?", "No"), "Will it rain : non");
});

test("Seules les pertes sont teintées ; un petit cashout n'en est pas une", () => {
  assert.equal(T.snapIsLoss({ winningSide: "Yes", leaderName: "Yes" }, 30), false);
  assert.equal(T.snapIsLoss({ winningSide: "No", leaderName: "Yes" }, -1000), true);
  assert.equal(T.snapIsLoss({ cashout: {}, winningSide: "Yes", leaderName: "Yes" }, -20), false);
  assert.equal(T.snapIsLoss({ cashout: {}, winningSide: "Yes", leaderName: "Yes" }, -344), true);
  assert.equal(T.snapIsLoss({ leaderName: "Yes" }, null), false);
});

test("🧪 Test 10 k$ : seulement les 10 000 $ atteints avant le coup d'envoi", () => {
  const X = (t, v, p) => [t, v, p, null, 0, [], [], 0], m = [["0xa", "Will Lens win on 2026-12-20?", "s", "fl1-x", 1000], ["0xb", "Bitcoin", "s", "btc", null]];
  const c = { traders: ["RN1"], m, b: [
    [0, 0, 0, "Yes", 1, 1, 0, 0, X(900, 0.8, 0.82), 25000, 31000], // avant
    [0, 0, 1, "No", 1, 0, 0, 0, X(1000, 0.2, 0.2), 12000, 60000], // au coup d'envoi : live
    [0, 0, 1, "No", 1, 0, X(1, 0.2, 0.2), X(2, 0.2, 0.2), 0, 6000, 30000], // jamais 10 k$
    [0, 1, 0, "Up", 1, 1, 0, 0, X(5, 0.5, 0.5), 15000, 30000], // pas un match
    [0, 0, 2, "Draw", 1, 0.5, 0, 0, X(10, 0.4, null), 10000, 25000]] };
  const b = T.bkBets(c);
  assert.deepEqual([...b].map((x) => x.o), ["Yes", "Draw"]);
  const r = T.bkRecords(b, {}, { price: "his" });
  assert.equal(r[0].winningSide, "Yes");
  assert.equal(Math.round(T.hypotheticalFlatPnl(r[0], 1000)), 250);
  assert.equal(Math.round(T.hypotheticalFlatPnl(r[1], 1000)), 250); // partagé à 50 ¢, payé 40 ¢
  const k = T.bkRecords(b, {}, { price: "copy" });
  assert.equal(k.length, 1); // pas de prix relevé : laissé de côté
  assert.equal(k[0].leaderPriceAtSnapshot, 0.82);
});

test("🧪 Test 10 k$ : filtres mise, note et cote", () => {
  const b = { tr: "JJJJ", s: 50000, v: 0.7, p: 0.68 }; // JJJJ : noté 8
  const ok = (r, price = "his") => T.bkRangesPass(b, r, price);
  assert.equal(ok({}), true);
  assert.equal(ok({ size: [50, null] }), true);
  assert.equal(ok({ size: [100, null] }), false);
  assert.equal(ok({ note: [7, 8] }), true); // 8 compris
  assert.equal(ok({ note: [8.5, null] }), false);
  assert.equal(ok({ odds: [50, 70] }), false); // 70 ¢ va dans 70–100
  assert.equal(ok({ odds: [70, 100] }), true);
  assert.equal(ok({ odds: [50, 70] }, "copy"), true); // 68 ¢ dix minutes après
  assert.equal(ok({ size: [20, null], note: [9, null] }), false); // les filtres s'ajoutent
  assert.equal(T.bkRangesPass({ ...b, tr: "inconnu" }, { note: [1, null] }, "his"), false);
  assert.equal(T.bkRangeNum("62,5 ¢"), 62.5);
  assert.equal(T.bkRangeNum(""), null);
});

test("Épargne Avenir, cotes au centime : zones et seuils", () => {
  const p = (x) => ({ leaderPriceAtSnapshot: x, leaderName: "Yes", isManual: true });
  assert.equal(T.bucketKeyOf("eaprice", p(0.914)), "Moins de 92 ¢");
  assert.equal(T.bucketKeyOf("eaprice", p(0.92)), "92 – 93 ¢");
  assert.equal(T.bucketKeyOf("eaprice", p(0.959)), "95 – 96 ¢");
  assert.equal(T.bucketKeyOf("eaprice", p(0.985)), "98 ¢ et plus");
  assert.equal(T.bucketHas({ dim: "eamin", key: "0.95" }, p(0.96)), true);
  assert.equal(T.bucketHas({ dim: "eamin", key: "0.95" }, p(0.949)), false);
});
