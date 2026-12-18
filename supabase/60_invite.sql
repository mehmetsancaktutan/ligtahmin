-- 60_invite.sql — Davet koduyla giriş.
-- Admin her oyuncu için tek kullanımlık, 7 gün geçerli bir kod üretir (AKD-XXXX-XXXX). Oyuncu kodu ve kendi seçtiği
-- şifreyi "davet" Edge Function'ına verir; fonksiyon hesabı açar (ya da var olan hesabın şifresini değiştirir) ve
-- oyuncuya bağlar. Kimse başkasının şifresini bilmez; şifre unutulursa admin yeni kod üretir.
--
--   * Kod düz metin SAKLANMAZ: invites.code_hash = encode(extensions.digest(upper(kod), 'sha256'), 'hex').
--   * Aynı hedefe yeni kod üretilince kullanılmamış eski kodlar silinir (geçersiz olur).
--   * Tek kullanım: invite_claim "update ... where used_at is null returning" ile; iki eşzamanlı istekten biri kazanır.
--   * Kaba kuvvet freni: aynı IP'den 10 dakikada 10 başarısız deneme → bekle (IP de özetlenerek saklanır). IP'den bağımsız
--     genel tavan: 10 dakikada toplam 100 başarısız deneme → herkes bekler (IP uydurmak freni atlatmaz). IP gelmezse
--     yalnız genel tavan uygulanır (boş IP'liler tek kovada birbirini kilitlemesin). Sayma ve yazma kilit altında.
--   * invites ve invite_attempts tarayıcıya kapalı (RLS açık, politika yok). invite_* fonksiyonları yalnız
--     service_role (Edge Function) çağırır; admin_* fonksiyonları içeride is_admin() denetler.
--
-- Kurulumda ilk admin kodu SQL Editor'den:  select private.bootstrap_admin_invite();

-- ---------- TABLOLAR ----------

create table public.invites (
  code_hash  text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  player_id  smallint references public.players(id) on delete cascade,   -- admin davetinde boş
  is_admin   boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_at    timestamptz,
  check ((player_id is not null) <> is_admin)                            -- hedef ya oyuncu ya admin
);

create index invites_player_idx on public.invites (player_id);

-- Başarısız davet denemeleri (yalnız IP özeti ve zaman).
create table public.invite_attempts (
  id      bigint generated always as identity primary key,
  ip_hash text not null,
  at      timestamptz not null default now()
);

create index invite_attempts_ip_idx on public.invite_attempts (ip_hash, at desc);

alter table public.invites         enable row level security;
alter table public.invite_attempts enable row level security;
revoke all on public.invites, public.invite_attempts from public, anon, authenticated;

-- ---------- YARDIMCILAR (private) ----------

-- Okunur kod: AKD-XXXX-XXXX; karışan harfler yok (0/O, 1/I/L). 31 harfli alfabeden 8 karakter (~40 bit).
-- Bayt % 31 eğilimini önlemek için 248 ve üstü baytlar atılır.
create or replace function private.invite_code() returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  b   bytea;
  v   int;
  i   int;
  out text := '';
begin
  while length(out) < 8 loop
    b := extensions.gen_random_bytes(16);
    for i in 0 .. length(b) - 1 loop
      v := get_byte(b, i);
      if v < 248 then
        out := out || substr(alphabet, v % 31 + 1, 1);
        exit when length(out) = 8;
      end if;
    end loop;
  end loop;
  return 'AKD-' || substr(out, 1, 4) || '-' || substr(out, 5, 4);
end $$;

create or replace function private.invite_hash(code text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(upper(code), 'sha256'), 'hex');
$$;

-- Hedefin kullanılmamış eski davetlerini siler, yenisini yazar, düz kodu döndürür (yalnız bu sefer görünür).
create or replace function private.new_invite(p_player smallint, p_admin boolean) returns text
language plpgsql volatile set search_path = '' as $$
declare
  c text;
begin
  if coalesce(p_admin, false) then
    if p_player is not null then
      raise exception 'admin daveti oyuncuya bağlanmaz' using errcode = '22023';
    end if;
  elsif p_player is null or not exists (select 1 from public.players p where p.id = p_player) then
    raise exception 'oyuncu yok' using errcode = '22023';
  end if;

  delete from public.invites i
   where i.used_at is null
     and (case when coalesce(p_admin, false) then i.is_admin else i.player_id = p_player end);

  loop
    c := private.invite_code();
    insert into public.invites (code_hash, player_id, is_admin, expires_at)
    values (private.invite_hash(c), case when coalesce(p_admin, false) then null else p_player end,
            coalesce(p_admin, false), now() + interval '7 days')
    on conflict (code_hash) do nothing;
    exit when found;
  end loop;
  return c;
end $$;

-- Kurulum yardımcısı (yalnız postgres, SQL Editor'den): ilk admin davet kodunu üretir. Admin şifresini unutursa da çalışır.
create or replace function private.bootstrap_admin_invite() returns text
language sql volatile set search_path = '' as $$
  select private.new_invite(null, true);
$$;

revoke all on function private.invite_code(), private.invite_hash(text), private.new_invite(smallint, boolean),
                       private.bootstrap_admin_invite()
  from public, anon, authenticated, service_role;

-- ---------- ADMIN ----------

-- Yeni davet kodu (yalnız admin). Oyuncu için: admin_create_invite(3); admin için: admin_create_invite(null, true).
create or replace function public.admin_create_invite(p_player smallint, p_admin boolean default false) returns text
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return private.new_invite(p_player, coalesce(p_admin, false));
end $$;

-- Oyuncuların hesap ve davet durumu (yalnız admin). Son satır admin hesabı (player_id boş, name 'Admin').
--   linked:  hesap bağlı · pending: kullanılmamış ve süresi dolmamış davet var · expires_at: o davetin bitişi
create or replace function public.admin_invite_status()
returns table (player_id smallint, name text, linked boolean, pending boolean, expires_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'yalnız admin' using errcode = '42501';
  end if;
  return query
    with open_inv as (
      select i.player_id as pid, i.is_admin as adm, max(i.expires_at) as exp
        from public.invites i
       where i.used_at is null and i.expires_at > now()
       group by i.player_id, i.is_admin
    )
    select s.pid, s.nm, s.lk, s.pd, s.ex
      from (
        select p.id as pid, p.name as nm, p.user_id is not null as lk, o.exp is not null as pd, o.exp as ex, 0 as ord
          from public.players p
          left join open_inv o on o.pid = p.id and not o.adm
        union all
        select null::smallint, 'Admin'::text, exists (select 1 from public.admins a), o.exp is not null, o.exp, 1
          from (select 1) one
          left join open_inv o on o.adm
      ) s
     order by s.ord, s.pid;
end $$;

revoke all on function public.admin_create_invite(smallint, boolean), public.admin_invite_status()
  from public, anon, authenticated;
grant execute on function public.admin_create_invite(smallint, boolean), public.admin_invite_status()
  to authenticated;

-- ---------- EDGE FUNCTION (yalnız service_role) ----------

-- Daveti kullanıldı işaretler (tek kullanım) ve hedefi döndürür. Kaba kuvvet frenini de burada uygular.
--   p_hash: kodun özeti (biçimi bozuk kodda null) · p_ip: istemci IP'si (yalnız özeti saklanır)
-- Dönüş: {"error":"rate"} | {"error":"invalid"} |
--        {"login": "furkan"|"admin", "user_id": uuid|null, "is_admin": bool, "player_id": n|null}
create or replace function public.invite_claim(p_hash text, p_ip text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  has_ip boolean := nullif(p_ip, '') is not null;
  iph text := encode(extensions.digest(coalesce(nullif(p_ip, ''), '?'), 'sha256'), 'hex');
  inv public.invites%rowtype;
  lg  text;
  uid uuid;
begin
  -- eşzamanlı istekler sırayla sayılıp yazılır: bir istek yığını sınırı aşamaz
  perform pg_advisory_xact_lock(hashtext('public.invite_claim'));
  if (select count(*) from public.invite_attempts a where a.at > now() - interval '10 minutes') >= 100
     or (has_ip and (select count(*) from public.invite_attempts a
                      where a.ip_hash = iph and a.at > now() - interval '10 minutes') >= 10) then
    return jsonb_build_object('error', 'rate');
  end if;

  update public.invites i set used_at = now()
   where i.code_hash = p_hash and i.used_at is null and i.expires_at > now()
  returning * into inv;

  if not found then
    delete from public.invite_attempts a where a.at < now() - interval '1 day';
    insert into public.invite_attempts (ip_hash) values (iph);
    return jsonb_build_object('error', 'invalid');
  end if;

  if inv.is_admin then
    lg := 'admin';
  else
    select p.login, p.user_id into lg, uid from public.players p where p.id = inv.player_id;
  end if;
  -- hesap elle açılmış ama bağlanmamışsa onu kullan (yeniden açmaya çalışma)
  uid := coalesce(uid, (select u.id from auth.users u where lower(u.email) = lg || '@akd.example.com' limit 1));

  return jsonb_build_object('login', lg, 'user_id', uid, 'is_admin', inv.is_admin, 'player_id', inv.player_id);
end $$;

-- Hesap açıldıktan / şifre değiştikten sonra: hesabı oyuncuya bağlar ya da admin yapar.
create or replace function public.invite_link(p_hash text, p_user uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  inv public.invites%rowtype;
begin
  select * into inv from public.invites i where i.code_hash = p_hash and i.used_at is not null;
  if not found or p_user is null then
    raise exception 'davet yok' using errcode = '22023';
  end if;
  if inv.is_admin then
    insert into public.admins (user_id) values (p_user) on conflict (user_id) do nothing;
  else
    update public.players p set user_id = p_user where p.id = inv.player_id and p.user_id is distinct from p_user;
  end if;
end $$;

-- Hesap işlemi başarısız olursa daveti geri açar (kod yeniden denenebilir). Admin bu arada aynı hedefe yeni kod
-- ürettiyse eski kod açılmaz (aynı kişi için iki geçerli kod olmasın).
create or replace function public.invite_release(p_hash text) returns void
language sql volatile security definer set search_path = '' as $$
  update public.invites i set used_at = null
   where i.code_hash = p_hash and i.used_at is not null
     and not exists (select 1 from public.invites j
                      where j.is_admin = i.is_admin and j.player_id is not distinct from i.player_id
                        and j.created_at > i.created_at);
$$;

revoke all on function public.invite_claim(text, text), public.invite_link(text, uuid), public.invite_release(text)
  from public, anon, authenticated;
grant execute on function public.invite_claim(text, text), public.invite_link(text, uuid), public.invite_release(text)
  to service_role;
