# Kurulum: Supabase'e geçiş

Bu adımlar bir kez yapılır. Panelde menü adları biraz farklı olabilir; aradığın sözcük **kalın** yazılı.

## Önce: sırlar

- **Kimseye gönderme, sohbete yapıştırma, dosyaya yazma:** veritabanı şifresi (projeyi açarken verdiğin), secret key
  (`sb_secret_...` ile başlar), `supabase login` belirteci. Claude da bunları istemez, gerekmez.
- **Paylaşılabilir:** proje adresi (`https://<ref>.supabase.co`) ve publishable key (`sb_publishable_...`). Bunlar zaten
  sitede görünür; güvenliği veritabanındaki kurallar sağlar.
- Davet kodu yalnız sahibine, özelden gider. Şifreyi herkes kendisi belirler; kimse (sen de) başkasının şifresini bilmez.
- Bir sırrın sızdığını düşünürsen: secret key için **Settings → API Keys** bölümünden yenisini oluştur; veritabanı şifresi için
  **Settings → Database** bölümünde şifreyi sıfırla.

## Adımlar

1. **Proje adresi ve anahtar.** Supabase projesinde **Settings → API Keys** bölümünü aç. Proje adresini ve **Publishable key**
   değerini (`sb_publishable_...`) not et. İkisini Claude'a verebilirsin. Secret key'e dokunma.

2. **Kurulum dosyasını adresle üret.** Claude çalıştırır:
   `node tools/build-setup.mjs https://<ref>.supabase.co`
   Sonra `supabase/KURULUM.sql` dosyasının 2. satırında senin proje adresin yazmalı (`ornek-proje` yazıyorsa bu adım yapılmamış demektir).
   Yapıldı (14 Ara): dosya `https://pnupjyczsxwagipaecyf.supabase.co` ile, joker/derbi kuralları 16. haftadan üretildi (3. satır).
   Başka bir hafta istersen Claude `node tools/build-setup.mjs https://pnupjyczsxwagipaecyf.supabase.co <hafta>` ile yeniden üretir.

3. **Veritabanını kur.** İki yoldan birini seç. Yalnız boş projede, bir kez çalışır. Hata çıkarsa hiçbir şey yarım kalmaz (dosya tek
   parça çalışır); hatayı Claude'a gönder, düzeltip yeniden çalıştırırsın.
   - **Yol A, panelden:** **SQL Editor → New query**. `supabase/KURULUM.sql` dosyasının tamamını yapıştır, **Run**. Onay sorarsa
     onayla. Sonunda "Success" görünmeli.
   - **Yol B, terminalden:** Terminalde kendin `supabase login` yaz (tarayıcı açılır, onayla). Sonra Claude, senin onayınla şunları
     çalıştırır:
     `supabase link --project-ref <ref>` (veritabanı şifresi sorarsa boş bırakıp Enter)
     `supabase db query --linked -f supabase/KURULUM.sql`
     `link` komutu depoda `supabase/.temp/` klasörü açar; bu klasör repoya eklenmez.
   - **Kurulum daha önce yapıldıysa** (davet özelliğinden önce): KURULUM.sql'i yeniden çalıştırma; yalnız
     `supabase/60_invite.sql` dosyasını aynı yolla bir kez çalıştır.
   - **Kurulum daha önce yapıldıysa** (5. tur: sezon tahmini, sonuç kaydı, devre şampiyonu ve Kış Kupası öncesi):
     KURULUM.sql'i yeniden çalıştırma. Claude `node tools/build-setup.mjs sezon https://<ref>.supabase.co` ile güncelleme
     dosyasını üretir; çıktının tamamını aynı yolla bir kez çalıştır (tek işlem; yeniden çalıştırmak zararsız).
     Sonra `70_game.sql`'i bir daha çalıştırırsan `80_season.sql`'i de çalıştır (ayar fonksiyonu onda genişliyor).
   - **Kurulum daha önce yapıldıysa** (6–7. tur: haftalık kilit, üç kademeli hatırlatma, bildirim durumu, program bildirimi,
     goller öncesi): KURULUM.sql'i yeniden çalıştırma. Claude `node tools/build-setup.mjs tur7 https://<ref>.supabase.co` ile
     güncelleme dosyasını üretir; çıktının tamamını aynı yolla bir kez çalıştır (tek işlem; yeniden çalıştırmak zararsız). Hemen
     ardından 4. adımdaki gibi `bildirim` fonksiyonunu yeniden kur (yeni `index.ts` + `logic.ts`; eski fonksiyon yeni sütunu okur ama
     eski kuralla hatırlatır). Sıra önemli: önce SQL, sonra fonksiyon.
   - **Kurulum daha önce yapıldıysa** (10. tur: "derbiye joker konmaz" öncesi): KURULUM.sql'i yeniden çalıştırma. Claude
     `node tools/build-setup.mjs oyun <kural haftası>` ile güncelleme dosyasını üretir (kural haftası kurulumdakiyle aynı olsun;
     zaten kayıtlı değer değişmez). Çıktının tamamını aynı yolla bir kez çalıştır, hemen ardından `supabase/80_season.sql`
     dosyasının tamamını da çalıştır (ayar fonksiyonu ve devre dondurma puanı onda; ikisi de yeniden çalıştırılabilir). Sonra
     4. adımdaki gibi `bildirim` fonksiyonunu yeniden kur (yeni `logic.ts`), en son siteyi yayına al. Sıra: önce SQL, sonra
     fonksiyon, sonra site. Derbide kalmış eski joker silinmez: puanda çarpılmaz (derbi ×2), oyuncu onu başka maça taşıyabilir.

4. **İki fonksiyonu kur: `bildirim` ve `davet`.** Adlar tam olarak böyle olmalı. İki yoldan biri:
   - **Yol A, panelden:** **Edge Functions → Deploy a new function → Via Editor**. Adı `bildirim` yap.
     `supabase/functions/bildirim/index.ts` içeriğini yapıştır. Yeni dosya ekle, adı `logic.ts`, içine
     `supabase/functions/bildirim/logic.ts` içeriğini yapıştır. **Deploy**. Sonra fonksiyonun ayarlarında
     **Verify JWT** (ya da "Enforce JWT verification") anahtarını **kapat** ve kaydet.
     Aynısını `davet` adıyla `supabase/functions/davet/index.ts` ve `supabase/functions/davet/logic.ts` için yap
     (onda da **Verify JWT** kapalı: kodu giriş yapmamış kişi kullanır, yetki kodun kendisidir).
   - **Yol B, terminalden** (3. adımdaki giriş yapılmışsa): Claude, senin onayınla depo kökünden çalıştırır:
     `supabase functions deploy bildirim --no-verify-jwt --use-api`
     `supabase functions deploy davet --no-verify-jwt --use-api`

   Fonksiyonlara elle anahtar girmen gerekmez. Proje adresi ve secret key fonksiyona Supabase tarafından kendiliğinden verilir.
   Bildirim anahtarlarını (VAPID) fonksiyon ilk çalışmada kendisi üretir.

5. **Kendi kendine kayıt olmayı kapat.** Hesaplar yalnız davet koduyla açılır. İki yoldan biri:
   - **Yol A, terminalden:** Claude, senin onayınla `supabase config push` çalıştırır (`supabase/config.toml`: kayıt kapalı, en kısa
     şifre 8). Komut önce farkları gösterir. Listede bunlardan başka bir ayar (ör. `site_url`) değişecekse onaylama, Yol B'yi kullan.
   - **Yol B, panelden:** **Authentication → Sign In / Providers** bölümünde **Allow new users to sign up** anahtarını kapat;
     aynı yerde en kısa şifre uzunluğunu 8 yap ve kaydet. E-posta ile giriş (**Email**) açık kalsın.

   Kayıt kapalıyken de davet fonksiyonu hesap açabilir (sunucu tarafında, secret key ile).

6. **Siteyi Supabase'e bağla.** `js/config.js` dosyasında iki satır doldurulur (Claude yazabilir). Yapıldı (14 Ara): proje
   adresi ve publishable key yazılı. Bu yüzden 3–7. adımlar bitmeden siteyi yayına alma (veritabanı boşken giriş çalışmaz);
   arada denemek için adrese `?demo` ekle.
   ```js
   export const SUPABASE_URL = "https://<ref>.supabase.co";
   export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_...";
   ```
   Site yalnız `sb_publishable_` ile başlayan anahtarı kabul eder. Başka bir şey yazılırsa demo modunda açılır.
   Buraya asla `sb_secret_...` yazılmaz.

7. **İlk admin kodu.** **SQL Editor**'de çalıştır:
   `select private.bootstrap_admin_invite();`
   Sonuç `AKD-XXXX-XXXX` biçiminde bir koddur (7 gün geçerli, tek kullanımlık; veritabanında yalnız özeti durur, kimseye gösterme).
   Siteyi aç (yayına almadan önce Claude senin bilgisayarında açabilir) → **Şifremi unuttum → Davet kodum var** → kodu ve kendi şifreni (2 kez) yaz →
   **Katıl**. Admin olarak girmiş olursun. Sonraki girişlerde **Admin** → şifren.

8. **Eski veriyi aktar.** Ne zaman yaptığın fark etmez. Otomatik sonuç ilk saatte geçmiş haftaların sonuçlarını kendisi doldurur;
   sonra aktarılan eski sonuç otomatik skordan farklıysa eski sitedeki değer yazılır ve **Admin → Çakışmalar** listesinde
   görünür (istersen "Otomatik skoru kullan"). Aynıysa dokunulmaz. Başlama saati henüz gelmemiş maçın sonucu aktarılmaz.
   Tahminler her durumda aktarılır.
   1. Arkadaşlara "eski siteye artık tahmin yazmayın" de. Yedekten sonra eski siteye yazılan tahmin yeni siteye geçmez.
   2. Batuhan jsonbin panelinden yedeği (JSON dosyası) indirip sana gönderir.
   3. **Yedek alınır alınmaz eski anahtarı iptal et.** Eski sitenin jsonbin anahtarı (X-Master-Key) sitenin kodunda ve git
      geçmişinde açıkta duruyor; depo herkese açıksa herkes kutuyu okuyup değiştirebilir. Batuhan jsonbin panelinde
      **API Keys** bölümünden bu anahtarı siler (ya da yeniler) ve kutuyu kapatır. Anahtarı kimseye gönderme, sohbete yapıştırma.
      Aktarma raporunda tuhaf bir şey görürsen (oynanmamış haftaya sonuç, beklenmedik tahmin) aktarmadan önce Claude'a sor.
   4. Siteyi aç. Yayına almadan önce Claude siteyi senin bilgisayarında açabilir. **Admin** ile gir.
   5. **Admin** sekmesi → **Veri** → **Eski veriyi aktar** → dosyayı seç.
   6. Önce rapor gelir: kaç tahmin, kaç sonuç aktarılacak, atlananlar ve nedeni. Uygunsa onayla.
   7. Sonuç raporunda yeni eklenenler ve atlananlar yazar. Aynı dosyayı yeniden aktarmak zararsızdır; var olan kayıtların
      üstüne yazılmaz ("otomatikten farklı, eski yazıldı" sayısı ayrıca gösterilir).
   8. Puan Durumu'nu eski sitedekiyle karşılaştır.

9. **Yayına al.** Claude değişiklikleri senin onayınla GitHub'a gönderir; site GitHub Pages'te güncellenir.
   Her yayında `sw.js` içindeki `VERSION` bir artırılır (yoksa telefonlarda eski kabuk kalır).
   Depoda `.github/workflows/uyku-onleme.yml` var: haftada 2 kez (Pazartesi ve Perşembe sabahı) Supabase'e tek okuma
   isteği atar, proje devre arasında uykuya geçmez. Sır gerekmez; adresi ve publishable key'i `js/config.js`'ten okur.
   GitHub'da **Actions** sekmesinde iş açık olmalı; ilk yayından sonra **Uyku önleme → Run workflow** ile bir kez dene,
   yeşil tik görmelisin.

10. **Oyuncuları davet et.** **Yayındaki siteden** yap (kopyalanan metne o an açık sayfanın adresi yazılır; bilgisayarındaki
    önizlemeden üretirsen yanlış adres gider). **Admin → Oyuncular** → kişinin yanında **Davet kodu üret** → **Kopyala** →
    metni o kişiye özelden gönder (site gönderim yapmaz). Metin: "Süper Lig Tahmin'e katıl: <site adresi> · Davet kodun:
    AKD-XXXX-XXXX (7 gün geçerli)". Oyuncu sitede kendi ismine dokunur → kod + kendi şifresi (2 kez) → **Katıl**; otomatik girer.
    Durum "Davet bekliyor"dan "Bağlı"ya döner. Kod 7 gün içinde kullanılmazsa ya da kaybolursa yeniden üret; eskisi geçersiz olur.

## Kontrol listesi

- [ ] **Admin → Oyuncular**'da 7 kişi de "Bağlı".
- [ ] Her oyuncu kendi şifresiyle giriyor. Yanlış şifrede "Şifre yanlış" yazıyor.
- [ ] Kullanılmış davet kodu ikinci kez denenince "Kod geçersiz ya da süresi dolmuş" yazıyor.
- [ ] **Edge Functions → davet → Logs** bölümünde hata yok.
- [ ] Puan Durumu eski siteyle aynı.
- [ ] Birinin girdiği tahmin, hafta kapanmadan diğerlerine görünmüyor; haftanın ilk maçından 1 saat önce haftanın bütün tahminleri
      herkese açılıyor.
- [ ] Hafta kapandıktan sonra (Pazartesi maçı dahil) hiçbir tahmin ve joker değiştirilemiyor (admin Kilidi aç ile açmadıkça).
- [ ] Birkaç saat içinde Tahmin ekranında maç saatleri görünüyor (ör. "Cmt 19:00").
- [ ] **Admin** sekmesinde otomatik sonuç bölümünde "Son çekme" dolu (5 dakikada bir çalışır). "1015" hatası görünürse bekle;
      kendisi yeniden dener.
- [ ] Supabase'te **Integrations → Cron** (ya da **Database → Cron Jobs**) bölümünde `akd-sonuc` ve `akd-bildirim` işleri var,
      ikisi de 5 dakikada bir (`*/5 * * * *`).
- [ ] Bildirim: fonksiyon kurulduktan en geç 5 dakika sonra **Ben → Bildirimler** bölümünde **Bildirimleri aç** düğmesi çıkıyor.
      Öncesinde "Bildirim sunucuda henüz hazır değil" yazması normaldir. iPhone'da önce **Ben → Telefona kur** ile ana ekrana ekle,
      sonra ana ekrandaki ikondan aç.
- [ ] **Deneme bildirimi gönder** ile telefona bildirim geliyor.
- [ ] **Edge Functions → bildirim → Logs** bölümünde hata yok.
- [ ] GitHub **Actions → Uyku önleme** son çalışması yeşil (haftada 2 kez çalışır).
- [ ] **Admin** sekmesinde sonuç uyarıları, son sonuç kayıtları ve "son yedek" satırı görünüyor.

## Kurulu projeyi güncelleme (14. iş: admin yetkileri)

Sıra önemli: önce veritabanı, sonra fonksiyon, sonra site.
1. **SQL Editor**'de `supabase/update-14.sql` dosyasının tamamını çalıştır (KURULUM + update-13 üstüne; tek işlem, yeniden
   çalıştırmak zararsız). Kapalı maçlar kapalı kalır, tahminler ve puanlar değişmez.
2. `bildirim` fonksiyonunu yeniden yayınla (`index.ts` + `logic.ts`). Veritabanından önce yayınlanırsa yeni sütunu bulamaz ve
   hiçbir bildirim göndermez.
3. Siteyi yayınla (`sw.js` sürümü artmış olmalı).

## Sonra lazım olabilir

- **Şifresini unutan oyuncu.** Posta gitmediği için sıfırlama e-postası çalışmaz. **Admin → Oyuncular** → o kişi için
  **Davet kodu üret** → kopyalayıp gönder. Oyuncu giriş ekranında **Şifremi unuttum → Davet kodum var** ile kodu ve yeni şifresini yazar;
  hesabı ve tahminleri aynen kalır, yalnız şifresi değişir. (Giriş ekranındaki **Şifremi unuttum** da bunu söyler.)
- **Admin şifresini unuttun.** **SQL Editor**'de yeniden `select private.bootstrap_admin_invite();` çalıştır, yeni kodla
  **Şifremi unuttum → Davet kodum var** → yeni şifre (hesabın ve admin yetkin aynen kalır). Bu da olmazsa Supabase panelinde
  **Authentication → Users** → `admin@akd.example.com` → **Reset password / Update user** ile yeni şifre koy; sonra sitede
  **Ben → Şifremi değiştir** ile kendininkini yaz. Supabase paneline giriş şifreni de unutursan panelin kendi
  "şifremi unuttum" bağlantısını kullan (bu senin e-postana gider).
- **Yedek yol (davet çalışmazsa): hesabı elle aç.** **Authentication → Users → Add user → Create new user**, e-posta
  `<giriş adı>@akd.example.com` (batuhan, bora, furkan, ahmet, ridvan, emre, samet; admin için `admin@akd.example.com`),
  **Auto Confirm User** işaretli. Sonra **SQL Editor**'de `select public.link_users();` (beklenen: `missing` boş, `admin` true;
  tekrar çalıştırmak zararsız). Bu yolda şifreyi sen koyarsın; kişi girince **Ben → Şifremi değiştir** ile kendininkini koysun.
- **Haftalık kilit (6. tur).** Haftanın ilk maçından 1 saat önce o haftanın BÜTÜN tahminleri ve jokeri kapanır, herkesin tahmini
  açılır. Ertelenen maç bu hesaba girmez ama haftayla birlikte kilitlenir. Admin haftaya son saat koyarsa kapanış odur, kuraldan
  erken de olur geç de; yalnız başlayan maç kendi saatinde kapanır (Admin → Hafta kontrolü kapanışı gösterir). Tahmin girilmeyen maç 0 puan.
- **Kapanan haftayı ya da maçı yeniden açmak (14. iş).** **Admin → Hafta kontrolü → Kilidi aç**: süreyi (1 sa, 3 sa, bugün 23:59,
  tarih/saat) ve kapsamı (bütün hafta / tek maç) seç. Yalnız yazma açılır; görünen tahminler gizlenmez. Başlayan ya da
  sonucu gelen maç o anda kapanır (saati sonradan değişse de); başlamış ya da sonucu belli maç ancak "Başlamış maçları da aç" ile
  açılır, o zaman hepsi süre dolana kadar açık kalır. Tek maç için maç kartındaki kilit
  simgesine dokun. **Şimdi kapat** hemen kapatır. Tahmini eksik olana bir kez "Tahminler yeniden açıldı" bildirimi gider.
- **Başkasının tahminini ya da jokerini düzeltmek (14. iş).** **Admin → Hafta kontrolü → Tahmin düzelt**: hafta ve oyuncu seç, skorları
  ve jokeri değiştir, **Kaydet**. Kilitli ve oynanmış maçta da olur; herkes o tahminin yanında "admin" işaretini görür.
- **Maç saati yanlış ya da maç ertelendi (14. iş).** Admin'de maç kartındaki kalem: saati yaz ya da **Ertelendi**'yi aç. Elle girilen
  saati otomatik çekme değiştirmez (skor yine gelir); **Otomatiğe dön** ile geri alınır. Kapanmış maçı açmaz.
- **Yapılan işlemler.** **Admin → Son işlemler** son 20 admin işlemini eski ve yeni değeriyle gösterir.
- **Saati kesin olmayan maçlar.** TheSportsDB ileri haftalarda gerçek saat yerine yer tutucu verir (bütün maçlar aynı saatte,
  çoğunlukla Pazar 15:00). Tahmin ekranında "saat belli değil" yazar. Böyle bir haftada tahminler, ilk yer tutucu günün 2 gün
  öncesi saat 19:00'da kapanır (Pazar → Cuma 19:00); kesin saatli bir maç daha erkense ondan 1 saat önce. Gerçek ilk maç daha
  erkense (ör. Perşembe) Admin sekmesinin uyarısıyla haftaya son saat koy: son saat konunca bu tahmin yerine o geçerli.
  Gerçek saatler gelince kapanış kendiliğinden güncellenir (haftaya son saat koyduysan güncellenmez, son saat geçerli kalır:
  saatler kesinleşince **Kaldır** ile sil) ve oyunculara bir kez "programı belli" bildirimi gider.
- **Bildirimler (6. tur).** Hatırlatma haftanın kapanışına göre: 24 saat önce (o hafta hiç tahmini olmayana), 3 saat önce (eksik
  tahmini ya da jokeri olana) ve 1 saat önce "son çağrı" (hâlâ eksiği olana). Her biri haftada bir kez. 23:00–09:00 arası
  sessiz saat: 24 ve 3 saatlik hatırlatma o saate denk gelirse akşam 22:50'de gider; son çağrı gece de gider. Hafta sonucu ve
  "programı belli" bildirimi sabahı bekler. **Admin → Oyuncular**'da kimin bildirimi açık görünür; kapalı olana sen hatırlat.
- **Goller ve geçmiş maçlar (7. tur).** Bitmiş maçın golleri sunucuda otomatik çekilir (TheSportsDB zaman çizelgesi; ücretsiz
  katmanda çoğu maçta liste kısa — tam değilse arayüz "eksik" diye gösterir ya da göstermez). Bu sezonun geçmiş golleri,
  geçmiş sezonların karşılaşmaları, takım bilgisi ve demo programı arşivden üretilir (ağ yok; arşiv `araclar/tsdb-arsiv`):
  `node tools/build-demo-real.mjs`, `node tools/build-history.mjs`, `node tools/build-teams.mjs`, `node tools/build-goals-sql.mjs`,
  sonra `node tools/build-setup.mjs <adres>` (KURULUM.sql'e yeni gol tohumu girer). Kurulu projede yeni gol tohumu için yalnız
  `supabase/85_goals_seed.sql`'i çalıştırmak yeter (var olan gol atlanır).
- **Ücretsiz plan.** Supabase ücretsiz projeyi bir hafta hiç kullanılmazsa durdurur. "Uyku önleme" işi bunu önler; iş
  kapanmışsa (GitHub 60 gün commit almayan depoda zamanlanmış işleri kapatır) **Actions**'ta yeniden aç. Proje yine de
  durursa panelden **Restore** ile yeniden açılır.
- **Yedek.** Ücretsiz planda indirilebilir otomatik yedek yok. **Admin → Veri → Eski biçimde indir** dosyası tahminleri,
  sonuçları, jokerleri, ayarları ve sezon tahminlerini taşır. Admin ekranı son yedeğin kaç gün önce alındığını gösterir ve
  7 günde bir hatırlatır (bu tarayıcıda tutulur). Dosyayı herkese açık depoya koyma; kendi bilgisayarında sakla.
- **Devre şampiyonu ve Kış Kupası kurası.** 18. haftanın ilk maçı başlayınca sunucu ilk yarı sıralamasını bir kez dondurur
  (sonradan gelen geç sonuç ya da ertelenen 1–17 maçı ana tabloya işler ama devre şampiyonunu ve kurayı değiştirmez).
  Dondurma yanlış bir sonuçla olduysa: önce sonucu düzelt, sonra **SQL Editor**'de
  `delete from public.app_settings where key = 'half_freeze';` çalıştır; 5 dakika içinde güncel verilerle yeniden dondurulur.
- **Sezon tahmini.** Kilit tarihi ve düşen takım sayısı **Admin**'deki sezon ayarlarından değişir. Kilit geçtikten sonra
  tarih ileri alınamaz (herkes birbirinin tahminini gördü). Sezon bitince nihai cevabı (şampiyon, ilk 4, düşenler) admin girer.
