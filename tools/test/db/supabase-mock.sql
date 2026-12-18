-- Supabase taklidi (yalnız testler için, PGlite'ta): roller, auth şeması, auth.uid(), extensions.gen_random_bytes/digest,
-- Supabase'in public şemadaki varsayılan yetkileri ve supabase_realtime yayını.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema auth;
create table auth.users (
  id         uuid primary key default gen_random_uuid(),
  email      text unique,
  created_at timestamptz not null default now()
);
-- Supabase'teki gibi: önce request.jwt.claim.sub, yoksa request.jwt.claims->>'sub'.
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

-- PGlite'ta pgcrypto yok: Supabase'teki extensions.gen_random_bytes yerine taklit.
create schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;
create function extensions.gen_random_bytes(n int) returns bytea language sql volatile as $$
  select decode(string_agg(lpad(to_hex(floor(random() * 256)::int), 2, '0'), ''), 'hex') from generate_series(1, n)
$$;
-- pgcrypto digest taklidi (yalnız sha256; PostgreSQL'in yerleşik sha256'sı ile).
create function extensions.digest(data bytea, type text) returns bytea language plpgsql immutable as $$
begin
  if lower(type) <> 'sha256' then
    raise exception 'taklit digest yalnız sha256 destekler: %', type;
  end if;
  return sha256(data);
end $$;
create function extensions.digest(data text, type text) returns bytea language sql immutable as $$
  select extensions.digest(convert_to(data, 'UTF8'), type)
$$;

-- Supabase yeni public nesnelerinde bu rollere her yetkiyi varsayılan olarak verir.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

create publication supabase_realtime;
