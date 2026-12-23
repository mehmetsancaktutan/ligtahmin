// 6–7. tur arayüz yardımcıları (saf): kapanış metni (durum satırı ve program penceresi), saat eki, geri sayım,
// bildirim kartının 7 gün kuralı, Puan segmentlerinde Süper Lig.
import { test } from "node:test";
import assert from "node:assert/strict";
import { atSuffix, closeText, closeCountdown, whenShort, whenFull, shortName, daysUntil } from "../../js/ui/lig.js";
import { fmtKickoff } from "../../js/ui/dom.js";
import { matchOrder, urgency, SOON_MS, URGENT_MS } from "../../js/ui/predict.js";
import { pushCardDue, PUSH_AGAIN_MS } from "../../js/ui/moments.js";
import { weekCloseInfo, weekRuleText, closeRuleText } from "../../js/lock.js";
import { rulesList } from "../../js/ui/settings.js";
import { createDemoStore } from "../../js/store-demo.js";

const at = (iso) => Date.parse(iso);

test("saat eki Türkçe okunuşa göre: 19:00'da, 20:00'de, 18:45'te, 14:40'ta, 13:00'te", () => {
  const cases = { "19:00": "'da", "20:00": "'de", "18:45": "'te", "14:40": "'ta", "13:00": "'te", "16:00": "'da", "21:30": "'da", "12:50": "'de", "11:00": "'de", "15:00": "'te" };
  for (const [t, ek] of Object.entries(cases)) assert.equal(atSuffix(t), ek, t);
});

test("geri sayım: '1 sa 20 dk', '2 g 4 sa', '12 dk'", () => {
  assert.equal(closeCountdown(80 * 60000), "1 sa 20 dk");
  assert.equal(closeCountdown((2 * 24 + 4) * 3600000 + 59000), "2 g 4 sa");
  assert.equal(closeCountdown(12 * 60000 + 30000), "12 dk");
  assert.equal(closeCountdown(0), "0 dk");
});

test("kapanış metni: açık hafta geri sayım, kapanmış '· 19:00', tentatif tarih + saat, bilinmiyor", async () => {
  // 16. hafta: ilk maç 18 Ara Cum 20:00 (İst) → kapanış 19:00
  const now = at("2026-12-18T17:40:00+03:00");
  const model = await createDemoStore({ storage: null, now: () => now, search: "" }).load();
  const open = closeText(weekCloseInfo(model, 16, now));
  assert.equal(open.state, "open");
  assert.equal(open.text(now), "Tahminler 1 sa 20 dk sonra kapanıyor");
  assert.equal(closeText(weekCloseInfo(model, 16, now), { short: true }).text(now), "1 sa 20 dk sonra kapanıyor");
  const later = at("2026-12-18T21:00:00+03:00");
  const closed = closeText(weekCloseInfo(model, 16, later));
  assert.equal(closed.state, "closed");
  assert.equal(closed.text(later), "Tahminler kapandı · 19:00");
  assert.equal(closed.text(at("2026-12-19T12:00:00+03:00")), "Tahminler kapandı · Cum 19:00");
  assert.equal(closed.text(at("2027-01-05T12:00:00+03:00")), "Tahminler kapandı", "6 günden eski kapanışta saat yok");
  // 17. hafta: saatler yer tutucu (17 Oca Paz) → kapanış 15 Oca Cum 19:00, geri sayım değil tarih
  const t17 = at("2027-01-12T12:00:00+03:00");
  const m17 = await createDemoStore({ storage: null, now: () => t17, search: "" }).load();
  const tent = closeText(weekCloseInfo(m17, 17, t17));
  assert.equal(tent.tentative, true);
  assert.equal(tent.text(t17), "Tahminler en geç 15 Oca Cum 19:00'da kapanır", "tarih + gün; 'en geç' (kesin değil)");
  assert.equal(closeText(weekCloseInfo(m17, 17, t17), { short: true }).text(t17), "En geç 15 Oca 19:00", "dar satır: kupa çipiyle telefona sığsın");
  // tentatif kapanışa 24 saatten az kala normal geri sayım
  const son = at("2027-01-15T18:50:00+03:00");
  assert.equal(tent.text(at("2027-01-14T18:59:00+03:00")), "Tahminler en geç 15 Oca Cum 19:00'da kapanır");
  assert.equal(tent.text(at("2027-01-14T20:00:00+03:00")), "Tahminler 23 sa 0 dk sonra kapanıyor");
  assert.equal(tent.text(son), "Tahminler 10 dk sonra kapanıyor");
  // kural cümlesi: 17. hafta saati kesin olmayan maça bağlı, 16. hafta genel kural (6. turdaki gibi)
  assert.equal(weekRuleText(m17, 17, t17), "Saatler belli olmazsa ilk maç gününden 2 gün önce 19:00'da kapanır.");
  assert.equal(weekRuleText(model, 16, now), closeRuleText(model));
  assert.ok(rulesList(m17, t17).find(([k]) => k === "Kilit")[1].endsWith(weekRuleText(m17, 17, t17)), "Kurallar > Kilit istisnayı da yazar");
  // takvim günü farkı (İstanbul), yukarı yuvarlama değil
  assert.equal(daysUntil(at("2027-01-15T19:00:00+03:00"), at("2026-12-23T12:00:00+03:00")), 23);
  assert.equal(daysUntil(at("2027-01-15T00:30:00+03:00"), at("2027-01-14T23:30:00+03:00")), 1);
  assert.equal(closeText({ at: null }).state, "unknown");
});

test("kısa zaman: bugün yalnız saat, 6 gün içinde gün + saat, uzaksa tarih + saat", () => {
  const now = at("2026-12-18T10:00:00+03:00");
  assert.equal(whenShort(at("2026-12-18T19:00:00+03:00"), now), "19:00");
  assert.match(whenShort(at("2026-12-19T19:00:00+03:00"), now), /^Cmt 19:00$/);
  assert.match(whenShort(at("2027-01-15T19:00:00+03:00"), now), /^15 Oca 19:00$/);
});

test("bildirim kartı: ilk kez çıkar; kapatılınca 7 gün sonra bir kez daha; ikinci kapatmadan sonra hiç", () => {
  const t = at("2026-12-18T12:00:00+03:00");
  assert.equal(pushCardDue(null, t), true);
  assert.equal(pushCardDue({ n: 1, at: t - PUSH_AGAIN_MS + 60000 }, t), false);
  assert.equal(pushCardDue({ n: 1, at: t - PUSH_AGAIN_MS }, t), true);
  assert.equal(pushCardDue({ n: 2, at: 0 }, t), false);
});

test("dar yerlerde kısa takım adı", () => {
  assert.equal(shortName("Amed Sportif Faaliyetler"), "Amedspor");
  assert.equal(shortName("Galatasaray"), "Galatasaray");
});

test("mutlak an tarih + gün + saat; kart saatinde ayın günü (Cuma ile sonraki Pazartesi karışmasın)", () => {
  assert.equal(whenFull(at("2027-01-15T19:00:00+03:00")), "15 Oca Cum 19:00");
  const now = at("2026-12-18T17:40:00+03:00");
  assert.equal(fmtKickoff("2026-12-21T17:00:00Z", now, { withDate: true }), "Pzt 21 20:00");
  assert.equal(fmtKickoff("2026-12-21T17:00:00Z", now), "Pzt 20:00");
  assert.equal(fmtKickoff("2027-01-20T17:00:00Z", now, { withDate: true }), "20 Oca Çar 20:00", "uzak tarih eski biçim");
  assert.equal(fmtKickoff("2027-01-17T12:00:00Z", now, { tentative: true, withDate: true }), "17 Oca Paz");
});

test("kart sırası başlama saatine göre: ilk kart haftanın ilk maçı; ertelenen en sonda; geri sayım aciliyeti", async () => {
  const now = at("2026-12-12T13:30:00+03:00");
  const model = await createDemoStore({ storage: null, now: () => now, search: "" }).load();
  const order = matchOrder(model, 15);
  assert.equal(order.length, 9);
  assert.deepEqual([...order].sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const ks = order.map((i) => Date.parse(model.fixtures[15][i].kickoff));
  for (let k = 1; k < ks.length; k++) assert.ok(ks[k - 1] <= ks[k], `sıralı ${k}`);
  assert.equal(model.fixtures[15][order[0]].home, "Arca Çorum FK", "Cuma maçı başta (fikstürde 0. sıradaki Pazartesi maçı değil)");
  model.fixtures[15][order[0]].status = "PST";
  assert.equal(matchOrder(model, 15).at(-1), order[0], "ertelenen en sonda");
  assert.equal(urgency(SOON_MS + 1), null);
  assert.equal(urgency(SOON_MS), "soon");
  assert.equal(urgency(URGENT_MS + 1), "soon");
  assert.equal(urgency(URGENT_MS), "urgent");
});
