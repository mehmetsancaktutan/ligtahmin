// js/data-teams.js — tools/build-teams.mjs ile TheSportsDB arşivinden ÜRETİLDİ. Elle değiştirme.
// 18/18 takımın bilgisi arşivde; olmayanların alanları null (gösterilmez).

/** takım → {stadium, founded, short} */
export const TEAM_INFO = Object.freeze({
  "Galatasaray": Object.freeze({"stadium":"Rams Park","founded":1905,"short":"GAL"}),
  "Arca Çorum FK": Object.freeze({"stadium":"Çorum Şehir Stadyumu","founded":1997,"short":null}),
  "Kasımpaşa": Object.freeze({"stadium":"Recep Tayyip Erdoğan Stadyumu","founded":1921,"short":null}),
  "Trabzonspor": Object.freeze({"stadium":"Papara Park","founded":1967,"short":null}),
  "Konyaspor": Object.freeze({"stadium":"Konya Büyükşehir Belediye Stadyumu","founded":1981,"short":null}),
  "Çaykur Rizespor": Object.freeze({"stadium":"Çaykur Didi Stadyumu","founded":1953,"short":null}),
  "Gençlerbirliği": Object.freeze({"stadium":"Eryaman Stadyumu","founded":1923,"short":null}),
  "Fenerbahçe": Object.freeze({"stadium":"Chobani Stadyumu","founded":1907,"short":null}),
  "Gaziantep FK": Object.freeze({"stadium":"Gaziantep Stadyumu","founded":1988,"short":null}),
  "Corendon Alanyaspor": Object.freeze({"stadium":"Gain Park Stadyumu","founded":1948,"short":null}),
  "İstanbul Başakşehir": Object.freeze({"stadium":"Başakşehir Fatih Terim Stadyumu","founded":2014,"short":null}),
  "Kocaelispor": Object.freeze({"stadium":"Kocaeli Stadyumu","founded":1966,"short":null}),
  "Amed Sportif Faaliyetler": Object.freeze({"stadium":"Diyarbakır Stadyumu","founded":1990,"short":null}),
  "Erzurumspor FK": Object.freeze({"stadium":"Kazım Karabekir Stadyumu","founded":2005,"short":null}),
  "Beşiktaş": Object.freeze({"stadium":"Tüpraş Stadyumu","founded":1903,"short":null}),
  "Eyüpspor": Object.freeze({"stadium":"Recep Tayyip Erdoğan Stadyumu","founded":1919,"short":null}),
  "Samsunspor": Object.freeze({"stadium":"Samsun 19 Mayıs Stadyumu","founded":1965,"short":null}),
  "Göztepe": Object.freeze({"stadium":"Gürsel Aksel Stadyumu","founded":1925,"short":null}),
});
