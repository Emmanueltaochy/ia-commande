-- =============================================================================
-- Recherche catalogue pour le tool `search_catalog` de l'agent IA.
--
-- Combine :
--   * le plein texte français (n'importe lequel des mots de la demande suffit :
--     « un chasselas bien frais » trouve « Chasselas de Lavaux ») ;
--   * la similarité par trigrammes sur le nom, pour tolérer les fautes de frappe
--     et les transcriptions vocales approximatives (« chaselas », « gruyaire »).
--
-- Les produits en rupture sont renvoyés : l'agent peut ainsi annoncer la rupture
-- et proposer une alternative. Réservée au backend (service_role).
-- =============================================================================
create or replace function public.search_products(
  p_merchant_id uuid,
  p_query       text,
  p_category    text default null,
  p_limit       integer default 8
)
returns table (
  id                 uuid,
  name               text,
  description        text,
  category           text,
  price_cents        integer,
  currency           char(3),
  stock_quantity     integer,
  requires_age_check boolean,
  score              real
)
language sql
stable
set search_path = ''
as $$
  with q as (
    select
      nullif(btrim(p_query), '') as raw,
      (
        select to_tsquery('french'::regconfig, string_agg(quote_literal(lexeme), ' | '))
        from unnest(tsvector_to_array(to_tsvector('french'::regconfig, coalesce(p_query, '')))) as lexeme
      ) as ts
  )
  select
    p.id, p.name, p.description, p.category, p.price_cents, p.currency,
    p.stock_quantity, p.requires_age_check,
    (
      coalesce(ts_rank(p.search_vector, q.ts), 0)
      + coalesce(extensions.word_similarity(q.raw, p.name), 0)
    )::real as score
  from public.products p
  cross join q
  where p.merchant_id = p_merchant_id
    and p.is_available
    and (p_category is null or btrim(p_category) = '' or p.category ilike '%' || btrim(p_category) || '%')
    and (
      q.raw is null
      or p.search_vector @@ q.ts
      or extensions.word_similarity(q.raw, p.name) > 0.35
    )
  order by score desc, p.name
  limit least(greatest(coalesce(p_limit, 8), 1), 20);
$$;

revoke execute on function public.search_products(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.search_products(uuid, text, text, integer) to service_role;
