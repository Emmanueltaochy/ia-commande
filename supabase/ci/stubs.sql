-- Reproduit, sur un PostgreSQL nu, ce que Supabase fournit d'office : schémas, rôles,
-- auth.users, auth.uid() et la publication temps réel. Sert uniquement à vérifier en
-- intégration continue que les migrations s'appliquent ; jamais exécuté sur Supabase.
create schema if not exists auth;
create schema if not exists extensions;
create table auth.users (id uuid primary key);
create role anon;
create role authenticated;
create role service_role bypassrls;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema public, auth, extensions to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
create publication supabase_realtime;
