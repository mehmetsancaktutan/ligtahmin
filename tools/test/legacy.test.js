// Eski biçim: geri dönüş ve düşmanca JSON.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromLegacy, toLegacy } from "../../js/legacy.js";
import { buildSeedRecord } from "../../js/demo-seed.js";
import { seededRandom } from "../../js/util.js";
import { PLAYERS, WEEKS, MATCHES_PER_WEEK } from "../../js/data.js";

/** Modeli karşılaştırılabilir düz nesneye çevir. */
const plain = (model) => JSON.parse(JSON.stringify({
  predictions: model.predictions, results: model.results, deadlines: model.deadlines,
}));

function randomRecord(rng) {
  const e = () => {
    const r = rng();
    const s = () => Math.floor(rng() * 8);
    if (r < 0.8) return { home: s(), away: s() };
    if (r < 0.9) return { home: s(), away: null };
    return { home: null, away: s() };
  };
  const rec = { __RESULTS__: {} };
  for (let w = 1; w <= WEEKS; w++) {
    if (rng() < 0.5) continue;
    rec.__RESULTS__[w] = {};
    for (let i = 0; i < MATCHES_PER_WEEK; i++) if (rng() < 0.7) rec.__RESULTS__[w][i] = e();
  }
  for (const p of PLAYERS) {
    rec[p] = {};
    for (let w = 1; w <= WEEKS; w++) {
      if (rng() < 0.5) continue;
      rec[p][w] = {};
      for (let i = 0; i < MATCHES_PER_WEEK; i++) if (rng() < 0.7) rec[p][w][i] = e();
    }
  }
  return rec;
}

test("fromLegacy → toLegacy → fromLegacy tahmin ve sonuçları birebir korur (yarım kayıtlar dahil)", () => {
  const records = [buildSeedRecord()];
  const rng = seededRandom(7);
  for (let i = 0; i < 100; i++) records.push(randomRecord(rng));
  for (const rec of records) {
    const first = fromLegacy(rec);
    const again = fromLegacy(toLegacy(first.model));
    assert.deepEqual(plain(again.model), plain(first.model));
    assert.equal(again.report.predictions, first.report.predictions);
    assert.equal(again.report.results, first.report.results);
    assert.equal(again.report.partial, first.report.partial);
    assert.equal(again.report.skipped.length, 0);
    assert.equal(again.report.stalePoints.length, 0, "toLegacy puanları yeniden hesaplar");
  }
});

test("eski kayıttaki tahminler ve sonuçlar kaybolmadan okunur", () => {
  const rec = buildSeedRecord();
  const { model, report } = fromLegacy(rec);
  let preds = 0;
  for (const p of PLAYERS) for (const w of Object.keys(rec[p] || {})) {
    for (const i of Object.keys(rec[p][w])) {
      preds++;
      assert.deepEqual({ ...model.predictions[p][w][i] }, rec[p][w][i], `${p}/${w}/${i}`);
    }
  }
  assert.equal(report.predictions, preds);
  assert.equal(report.partial, 2);
  assert.deepEqual(report.skipped, []);
  assert.equal(report.stalePoints.length, 1);
  assert.equal(report.stalePoints[0].player, "Bora");
  assert.equal(report.stalePoints[0].week, 7);
});

test("jsonbin dışa aktarım sarmalı ({record, metadata}) açılır", () => {
  const rec = buildSeedRecord();
  const a = fromLegacy(rec);
  const b = fromLegacy({ record: rec, metadata: { id: "x", private: true } });
  assert.deepEqual(plain(b.model), plain(a.model));
});

test("toLegacy eski sitenin okuyacağı türetilmiş alanları üretir", () => {
  const { model } = fromLegacy(buildSeedRecord());
  const out = toLegacy(model);
  assert.equal(out.__FINALIZED__["1"], true);
  assert.equal(out.__WEEK_RESOLVED__["14"], 9);
  assert.equal(out.__WEEK_RESOLVED__["15"], 1);
  assert.equal(typeof out.__POINTS__.Bora["7"], "number");
  assert.equal(out.__STATS__.Samet["4"].played, false);
  assert.ok(!("16" in out.__FINALIZED__), "sonucu olmayan hafta eski siteye kesinleşmiş gitmez");
});

test("düşmanca JSON çökmez, alınmayan her şey rapora düşer", () => {
  const evil = JSON.parse(`{
    "__proto__": { "polluted": true },
    "constructor": { "1": { "0": { "home": 1, "away": 1 } } },
    "Mallory": { "1": { "0": { "home": 1, "away": 0 } } },
    "Batuhan": {
      "1": { "0": { "home": "<img src=x onerror=alert(1)>", "away": 1 },
             "1": { "home": [1], "away": 2 },
             "2": { "home": 1.5, "away": 0 },
             "3": { "home": -1, "away": 0 },
             "4": { "home": 2, "away": 1 },
             "5": [1, 2],
             "6": "2-1",
             "7": { "home": null, "away": null },
             "9": { "home": 1, "away": 1 },
             "__proto__": { "home": 1, "away": 1 } },
      "99": { "0": { "home": 1, "away": 1 } },
      "0": { "0": { "home": 1, "away": 1 } },
      "01": { "0": { "home": 1, "away": 1 } },
      "2": [ { "home": 1, "away": 1 } ],
      "3": { "0": { "home": 1e3, "away": 1 } }
    },
    "Bora": "çöp",
    "__RESULTS__": { "1": { "4": { "home": 2, "away": 1 }, "0": { "home": "3", "away": 1 } }, "x": {} },
    "__DEADLINES__": { "1": "bugün değil", "2": "2026-01-01T10:00:00Z", "77": "2026-01-01T10:00:00Z" },
    "__POINTS__": { "Batuhan": { "1": "<b>9</b>" }, "__proto__": { "1": 3 } }
  }`);
  const { model, report } = fromLegacy(evil);

  assert.equal(({}).polluted, undefined, "prototip kirlenmedi");
  assert.equal(Object.getPrototypeOf(model.predictions), null);
  assert.deepEqual({ ...model.predictions.Batuhan[1][4] }, { home: 2, away: 1 });
  assert.equal(Object.keys(model.predictions.Batuhan).length, 1, "yalnız 1. hafta alındı");
  assert.deepEqual(Object.keys(model.predictions.Batuhan[1]).sort(), ["4"]);
  assert.equal(model.predictions.Mallory, undefined);
  assert.equal(model.predictions.constructor, undefined);
  assert.deepEqual(Object.keys(model.results[1]), ["4"]);
  assert.equal(model.deadlines[2], "2026-01-01T10:00:00.000Z");
  assert.equal(model.deadlines[1], undefined);
  assert.equal(report.predictions, 1);
  assert.equal(report.results, 1);

  const paths = report.skipped.map((s) => s.path);
  for (const p of ["/__proto__", "/constructor", "/Mallory", "/Bora", "/Batuhan/1/0", "/Batuhan/1/1", "/Batuhan/1/2",
    "/Batuhan/1/3", "/Batuhan/1/5", "/Batuhan/1/6", "/Batuhan/1/7", "/Batuhan/1/9", "/Batuhan/1/__proto__",
    "/Batuhan/99", "/Batuhan/0", "/Batuhan/01", "/Batuhan/2", "/Batuhan/3/0", "/__RESULTS__/1/0", "/__RESULTS__/x",
    "/__DEADLINES__/1", "/__DEADLINES__/77"]) {
    assert.ok(paths.includes(p), `rapora düştü: ${p}`);
  }
  for (const s of report.skipped) assert.equal(typeof s.reason, "string");
  assert.equal(report.stalePoints[0].stored, "<b>9</b>", "bayat değer metin olarak raporlanır (ekranda kaçışlı)");
});

test("kayıt olmayan girdiler çökmez", () => {
  for (const bad of [null, undefined, 42, "metin", [], [1, 2], true, { record: [] }]) {
    const { model, report } = fromLegacy(bad);
    assert.deepEqual(plain(model), { predictions: {}, results: {}, deadlines: {} });
    if (bad !== null && typeof bad === "object" && !Array.isArray(bad)) continue;
    assert.equal(report.skipped.length, 1);
  }
});

test("düşmanca __POINTS__ değeri (toString'i fonksiyon olmayan nesne) çökertmez", () => {
  const evil = JSON.parse('{"Batuhan":{"1":{"0":{"home":1,"away":1}}},"__POINTS__":{"Batuhan":{"1":{"toString":1},"2":{"valueOf":1,"toString":null}}}}');
  const { model, report } = fromLegacy(evil);
  assert.deepEqual({ ...model.predictions.Batuhan[1][0] }, { home: 1, away: 1 });
  assert.equal(report.stalePoints.length, 2);
  for (const s of report.stalePoints) assert.equal(s.stored, "object");
});

test("aralık dışı skor rapora asıl değeriyle düşer", () => {
  const { report } = fromLegacy({ Bora: { "1": { "0": { home: -1, away: 0 }, "1": { home: 2, away: 100 }, "2": { home: "x".repeat(50), away: 1 } } } });
  const reasons = Object.fromEntries(report.skipped.map((s) => [s.path, s.reason]));
  assert.match(reasons["/Bora/1/0"], /ev skoru geçersiz \(-1\) · eski sitede puan almış olabilir/);
  assert.match(reasons["/Bora/1/1"], /deplasman skoru geçersiz \(100\)/);
  assert.ok(reasons["/Bora/1/2"].length < 80, "uzun metin kısaltılır");
});
