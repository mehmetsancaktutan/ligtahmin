-- 30_push.sql — Bildirim (Web Push) için veritabanı tarafı.
-- Tablolar (push_subscriptions, notification_prefs, app_secrets, notifications_sent) 00_schema.sql'de.
-- Gönderimi Edge Function `bildirim` yapar (service_role ile); VAPID anahtarlarını ilk çalışmada kendisi üretip
-- app_secrets'a yazar. İnsan eli değmez, hiçbir sır repoda ya da tarayıcıda durmaz.
-- Yeniden çalıştırılabilir (6. tur güncellemesi bu dosyayı yeniden uygular).

-- Cron belirteci: 40_cron.sql bunu x-cron-token başlığında gönderir, fonksiyon app_secrets ile karşılaştırır.
-- (Supabase'te pgcrypto `extensions` şemasındadır.)
insert into public.app_secrets (name, value)
values ('cron_token', encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (name) do nothing;

-- Tarayıcının pushManager.subscribe için kullandığı açık VAPID anahtarı (base64url). Henüz üretilmediyse null.
create or replace function public.vapid_public_key() returns text
language sql stable security definer set search_path = '' as $$
  select s.value from public.app_secrets s where s.name = 'vapid_public';
$$;

revoke all on function public.vapid_public_key() from public, anon, authenticated;
grant execute on function public.vapid_public_key() to authenticated;

-- Kurulum anı: bundan önce biten haftalar için bildirim gitmez (aşağıdaki tetik).
insert into public.app_secrets (name, value)
values ('kurulum_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
on conflict (name) do nothing;

-- Geçmiş haftalar için "hafta bitti" bildirimi GİTMESİN (seçilen yol, belgelendi):
-- Bir hafta tamamlandığında (9 maçın iki skoru da girili) haftanın son maçı KURULUMDAN ÖNCE oynanmışsa ya da
-- başlama saatleri bilinmiyorsa (eski siteden aktarma, ilk otomatik doldurma) `sonuc:<hafta>` anahtarı
-- notifications_sent'e önceden yazılır; fonksiyon bu anahtarı görünce bildirim göndermez.
-- Kurulumdan sonra oynanan hafta, sonucu ne kadar geç girilirse girilsin işaretlenmez; fonksiyon kendi şartıyla
-- ("haftanın en yeni sonucu son 48 saat içinde ve eski siteden değil") bildirir.
create or replace function private.mark_old_week_notified() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  w  smallint := new.week;
  at timestamptz;
begin
  begin
    at := (select s.value from public.app_secrets s where s.name = 'kurulum_at')::timestamptz;
  exception when others then
    at := null;
  end;
  if (select count(*) from public.results r
       where r.week = w and r.home is not null and r.away is not null) >= 9
     and coalesce((select max(f.kickoff) from public.fixtures f where f.week = w), '-infinity'::timestamptz)
         < coalesce(at, now())
  then
    insert into public.notifications_sent (key) values ('sonuc:' || w) on conflict (key) do nothing;
  end if;
  return null;
end $$;

revoke all on function private.mark_old_week_notified() from public, anon, authenticated;

drop trigger if exists results_mark_old_week on public.results;
create trigger results_mark_old_week after insert or update on public.results
  for each row execute function private.mark_old_week_notified();

-- 6. tur: Admin > Oyuncular'da bildirim durumu. Yalnız admin. Abonelik adresi/anahtarı DÖNMEZ, yalnız var/yok.
--   player_id null + name 'Admin': admin hesap(lar)ı.
--   push: hesabın en az bir aboneliği var · reminders: "hatırlatma" tercihi (satır yoksa açık) · linked: oyuncuya hesap bağlı
create or replace function public.admin_push_status()
returns table (player_id smallint, name text, linked boolean, push boolean, reminders boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return query
    select p.id, p.name, p.user_id is not null,
           p.user_id is not null and exists (select 1 from public.push_subscriptions s where s.user_id = p.user_id),
           coalesce((select n.reminders from public.notification_prefs n where n.user_id = p.user_id), true)
      from public.players p
    union all
    select null::smallint, 'Admin'::text, true,
           exists (select 1 from public.push_subscriptions s join public.admins a on a.user_id = s.user_id),
           coalesce((select bool_or(n.reminders) from public.notification_prefs n join public.admins a on a.user_id = n.user_id), true)
     order by 1 nulls last;
end $$;

revoke all on function public.admin_push_status() from public, anon, authenticated;
grant execute on function public.admin_push_status() to authenticated;
