-- Narrow anonymous entry point for browser CSP telemetry. Do not grant the
-- anonymous role table access. A direct RPC caller is untrusted just like the
-- browser: independently revalidate the exact normalized projection in SQL.
create or replace function public.spark_submit_csp_reports_v1(p_reports jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  v jsonb;
  k text;
  t text;
  origin_parts text[];
  label text;
  total integer;
  keys constant text[] := array[
    'document_uri','referrer','blocked_uri','violated_directive',
    'effective_directive','original_policy','disposition','status_code',
    'source_file','line_number','column_number'
  ];
begin
  if p_reports is null or jsonb_typeof(p_reports) <> 'array' then return false; end if;
  total := jsonb_array_length(p_reports);
  if total not between 1 and 20 or octet_length(p_reports::text) > 65536 then return false; end if;
  for r in select value from jsonb_array_elements(p_reports) loop
    if jsonb_typeof(r) <> 'object' then return false; end if;
    if not (r ?& keys) or (r - keys) <> '{}'::jsonb then return false; end if;
    if r->'original_policy' <> 'null'::jsonb then return false; end if;
    if r->'violated_directive' = 'null'::jsonb and r->'effective_directive' = 'null'::jsonb
       and r->'blocked_uri' = 'null'::jsonb then return false; end if;
    foreach k in array array['document_uri','referrer','blocked_uri','source_file'] loop
      v := r->k;
      if v = 'null'::jsonb then continue; end if;
      if jsonb_typeof(v) <> 'string' then return false; end if;
      t := r->>k;
      -- Only origin or exact special source tokens survive Edge normalization.
      -- No paths, userinfo, query, fragments, percent-encoded or raw URL data.
      if t in ('inline','eval','wasm-eval','self','none','data','blob','about','data:','blob:','about:') then continue; end if;
      if length(t) > 270 or t ~ '[[:cntrl:][:space:]]' then return false; end if;
      origin_parts := regexp_match(t, '^(https?|wss?)://(\[[0-9a-f:]+\]|[a-z0-9_-]+(\.[a-z0-9_-]+)*\.?)(:([1-9][0-9]{0,4}))?$');
      if origin_parts is null then return false; end if;
      if origin_parts[5] is not null then
        if origin_parts[5]::integer > 65535 then return false; end if;
        -- Default ports are stripped by URL.origin before persistence.
        if (origin_parts[1] in ('http','ws') and origin_parts[5]='80') or
           (origin_parts[1] in ('https','wss') and origin_parts[5]='443') then return false; end if;
      end if;
      if left(origin_parts[2],1)='[' then
        if position(':' in origin_parts[2])=0 then return false; end if;
        begin
          if family(trim(both '[]' from origin_parts[2])::inet)<>6 then return false; end if;
        exception when invalid_text_representation then return false;
        end;
      else
        if length(origin_parts[2]) > 253 then return false; end if;
        foreach label in array string_to_array(rtrim(origin_parts[2],'.'),'.') loop
          if length(label) not between 1 and 63 then return false; end if;
        end loop;
      end if;
    end loop;
    foreach k in array array['violated_directive','effective_directive'] loop
      v := r->k;
      if v = 'null'::jsonb then continue; end if;
      if jsonb_typeof(v) <> 'string' then return false; end if;
      t := r->>k;
      if t ~ '[[:cntrl:][:space:]]' or length(t)>64 or not (
        t ~ '^(default|script|style|img|font|connect|media|object|frame|child|worker|manifest|prefetch|fenced-frame)-(src|src-elem|src-attr)$'
        or t in ('base-uri','form-action','frame-ancestors','sandbox','trusted-types','require-trusted-types-for',
                   'upgrade-insecure-requests','block-all-mixed-content','navigate-to')
      ) then return false; end if;
    end loop;
    v := r->'disposition';
    if v <> 'null'::jsonb and (jsonb_typeof(v) <> 'string' or r->>'disposition' not in ('enforce','report')) then return false; end if;
    foreach k in array array['status_code','line_number','column_number'] loop
      v := r->k;
      if v = 'null'::jsonb then continue; end if;
      if jsonb_typeof(v) <> 'number' then return false; end if;
      t := r->>k;
      if t !~ '^(0|[1-9][0-9]{0,9})$' or length(t)>10 then return false; end if;
      if t::bigint > 2147483647 then return false; end if;
    end loop;
  end loop;

  -- Same shared, globally bounded budget as legacy Edge admission. PostgreSQL
  -- rolls this update back if any row insert fails; there is no separate claim
  -- or raw-write operation available to the anonymous caller.
  if public.spark_claim_csp_report_budget_v1(total) is not true then return false; end if;
  insert into public.csp_violations(
    document_uri,referrer,blocked_uri,violated_directive,effective_directive,
    original_policy,disposition,status_code,source_file,line_number,column_number,raw_report
  )
    select r0->>'document_uri',r0->>'referrer',r0->>'blocked_uri',
      r0->>'violated_directive',r0->>'effective_directive',null,r0->>'disposition',
      (r0->>'status_code')::integer,r0->>'source_file',
      (r0->>'line_number')::integer,(r0->>'column_number')::integer,r0
    from jsonb_array_elements(p_reports) a(r0);
  return true;
end
$$;
revoke all on public.csp_violations from public, anon;
revoke all on function public.spark_submit_csp_reports_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.spark_submit_csp_reports_v1(jsonb) to anon;
-- Keep the existing service-only claim through coordinated Edge rollout.
-- The anonymous caller cannot invoke it directly.
notify pgrst,'reload schema';
