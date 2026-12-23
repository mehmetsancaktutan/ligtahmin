// 5. tur arayüzünün DOM'suz parçaları: Puan segmentleri (yalnız aktif olanlar), paylaş kartı şablonları (puan motordan,
// biçim burada), sezon tahmini sayacı. Demo verisi ?simdi saatleriyle (devre arası, 18. hafta, kupa finali).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PLAYERS } from "../../js/data.js";
import { createDemoStore } from "../../js/store-demo.js";
import { seasonTable, oneAboveGap } from "../../js/scoring.js";
import * as S from "../../js/stats.js";
import { puanSegments } from "../../js/ui/standings.js";
import { weekCardSpec, karneCardSpec, halfCardSpec, yearCardSpec } from "../../js/ui/share.js";
import { picksDone } from "../../js/ui/season.js";

const at = (iso) => Date.parse(iso);
const ARA = at("2026-12-28T12:00:00+03:00");
const QF = at("2027-01-23T12:00:00+03:00");
const KUPA = at("2027-02-02T12:00:00+03:00");

async function modelAt(t) {
  const store = createDemoStore({ storage: null, now: () => t, search: "" });
  return store.load();
}
const appFor = (model, t) => ({ state: { model, me: "Batuhan" }, now: () => t });

test("Puan segmentleri: devre arasında Sezon + Haftalar (9. tur) + her zaman sonda Süper Lig (7. tur)", async () => {
  const m = await modelAt(ARA);
  assert.deepEqual(puanSegments(appFor(m, ARA)).map((x) => x.id), ["sezon", "haftalar", "lig"]);
  assert.deepEqual(puanSegments(appFor(m, ARA)).map((x) => x.label), ["Sezon", "Haftalar", "Süper Lig"]);
  // kapanmış hafta yokken (sezon başı) Haftalar segmenti gizli
  const t0 = at("2026-08-01T12:00:00+03:00");
  const m0 = await modelAt(t0);
  assert.deepEqual(puanSegments(appFor(m0, t0)).map((x) => x.id), ["sezon", "lig"]);
});

test("Puan segmentleri: 18. hafta başladı → 2. Yarı, kilit geçti → Sezon Tahmini, ilk yarı dondu → Kış Kupası", async () => {
  const m = await modelAt(QF);
  assert.deepEqual(puanSegments(appFor(m, QF)).map((x) => x.id), ["sezon", "haftalar", "ikinci", "tahmin", "kupa", "lig"]);
  const k = await modelAt(KUPA);
  // kısa etiketler tek satıra sığar; tam ad ipucunda / ekran okuyucuda
  assert.deepEqual(puanSegments(appFor(k, KUPA)).map((x) => x.label), ["Sezon", "Haftalar", "2. Yarı", "Tahmin", "Kupa", "Lig"]);
  assert.deepEqual(puanSegments(appFor(k, KUPA)).map((x) => x.full || x.label), ["Sezon", "Hafta hafta tahminler", "2. Yarı", "Sezon Tahmini", "Kış Kupası", "Süper Lig"]);
});

test("puan durumu: ölçüte göre sıra ve lidere fark motordan (puan arayüzde hesaplanmaz)", async () => {
  const m = await modelAt(KUPA);
  const t = seasonTable(m);
  const puan = S.standingsView(m, t, "puan");
  assert.deepEqual(puan.rows.map((r) => [r.player, r.rank, r.value]), t.rows.map((r) => [r.player, r.rank, r.total]));
  assert.equal(puan.rows[0].behind, 0);
  assert.ok(puan.rows.every((r) => r.behind === t.rows[0].total - r.total));
  const last = t.weeks[t.weeks.length - 1];
  const hafta = S.standingsView(m, t, "hafta");
  assert.equal(hafta.week, last);
  assert.ok(hafta.resolved >= 1 && hafta.resolved <= 9);
  for (const r of hafta.rows) assert.equal(r.value, t.rows.find((x) => x.player === r.player).weekly[last] ?? 0);
  assert.ok(hafta.rows.every((r, k) => k === 0 || hafta.rows[k - 1].value >= r.value));
  assert.ok(hafta.rows.every((r, k) => k === 0 || (hafta.rows[k - 1].value === r.value ? hafta.rows[k - 1].rank === r.rank : r.rank === k + 1)));
  const son5 = S.standingsView(m, t, "son5");
  for (const r of son5.rows) assert.equal(r.value, t.weeks.slice(-5).reduce((n, w) => n + (r.weekly[w] ?? 0), 0));
  assert.deepEqual(S.standingsView(m, t, "tam").rows.map((r) => r.value), [...t.rows.map((r) => r.exact)].sort((a, b) => b - a));
  assert.equal(S.standingsView(m, t, "yok").by, "puan");
  const d = S.standingsDetail(m, t.rows[0]);
  assert.equal(d.weeksWon, t.rows[0].weeksWon);
  assert.equal(d.best.points, Math.max(...Object.values(t.rows[0].weekly)));
  assert.equal(d.joker.used, S.jokerStats(m, t.rows[0].player).used);
});

test("sezon tahmini: şu an puanı = kendi tablomuz cevap sayılınca seasonPickPoints", async () => {
  const m = await modelAt(KUPA);
  const table = S.leagueTable(m);
  const now = S.seasonPickPointsNow(m, table);
  const answers = {
    champion: [table.rows[0].team],
    top4: table.rows.filter((r) => r.zone === "top4").map((r) => r.team),
    relegated: table.rows.filter((r) => r.zone === "relegated").map((r) => r.team),
  };
  assert.deepEqual(now.rows, S.seasonPickPoints({ ...m, seasonAnswers: answers }).rows);
  for (const r of now.rows) {
    const st = S.seasonPickStatus(m, r.player, table);
    assert.equal(r.champion + r.top4 + r.relegated, ["champion", "top4", "relegated"].reduce((n, q) => n + (st[q]?.filter((x) => x.holds).length || 0), 0), r.player);
  }
});

test("paylaş kartı: hafta özeti satırları weekSummary ile aynı (puan arayüzde hesaplanmaz)", async () => {
  const m = await modelAt(ARA);
  const spec = weekCardSpec(m, 14, "Batuhan");
  const sum = S.weekSummary(m, 14);
  assert.equal(spec.title, "14. hafta");
  assert.deepEqual(spec.rows.map((r) => [r.player, r.value, r.rank]), sum.table.map((r) => [r.player, r.points, r.rank]));
  assert.equal(spec.rows.filter((r) => r.hi).length, 1);
  assert.equal(weekCardSpec(m, 30), null);   // sonuçsuz hafta
});

test("paylaş kartı: karne en fazla 5 kutu, devre şampiyonu dondurulmuş ilk yarıdan, 2026 hedefi bir üstteki farktan", async () => {
  const m = await modelAt(QF);
  const karne = karneCardSpec(m, "Batuhan", QF);
  assert.ok(karne.boxes.length <= 5 && karne.boxes.length >= 1);
  assert.deepEqual(karne.boxes.map((b) => b.text), S.karneBoxes(m, "Batuhan", QF).map((b) => b.text));
  const half = halfCardSpec(m, QF);
  const hc = S.halfChampion(m, QF);
  assert.equal(half.title, hc.champions.join(", "));
  assert.deepEqual(half.rows.map((r) => r.value), hc.table.map((r) => r.points));
  const a = await modelAt(ARA);
  const year = yearCardSpec(a, "Batuhan", ARA);
  const row = seasonTable(a).rows.find((r) => r.player === "Batuhan");
  assert.equal(year.boxes[0].text, `${row.rank}.`);
  const gap = oneAboveGap(seasonTable(a).rows, "Batuhan");
  assert.equal(year.boxes[2].text, gap ? (gap.gap ? `−${gap.gap}` : "0") : "1.");
  // hedef oynanmamış bütün haftalara bölünür (sabit 17 değil)
  const st = seasonTable(a);
  const back = PLAYERS.map((p) => ({ p, gap: oneAboveGap(st.rows, p) })).find((x) => x.gap?.gap > 0);
  const per = (back.gap.gap / Math.max(1, 34 - st.weeks.length)).toFixed(1).replace(".", ",");
  assert.ok(yearCardSpec(a, back.p, ARA).boxes[2].sub.endsWith(`haftada +${per}`));
});

test("sezon tahmini sayacı: tam girilen soru sayısı (düşen sayısı ayardan)", async () => {
  const m = await modelAt(ARA);
  assert.equal(picksDone(m, "Batuhan"), 3);
  assert.equal(picksDone(m, "Rıdvan"), 2);
  assert.equal(picksDone(m, "Samet"), 0);
  const fewer = { ...m, settings: { ...m.settings, relegationCount: 2 } };
  assert.equal(picksDone(fewer, "Batuhan"), 2);   // 3 düşen girilmiş ama ayar 2 → o soru eksik sayılır
  assert.ok(PLAYERS.every((p) => picksDone(m, p) <= 3));
});
