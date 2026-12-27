-- Short-lived, encrypted, single-use handoff for SMS login on the dedicated Auth origin.
begin;
create table if not exists private.spark_native_sms_codes (
  code_hash text primary key check (length(code_hash)=43),
  state_hash text not null check (length(state_hash)=43),
  code_challenge text not null check (length(code_challenge)=43),
  iv text not null check (length(iv)=16),
  ciphertext text not null check (length(ciphertext) between 32 and 32768),
  expires_at timestamptz not null
);
alter table private.spark_native_sms_codes enable row level security;
revoke all on private.spark_native_sms_codes from public, anon, authenticated, service_role;
create index if not exists spark_native_sms_codes_expiry on private.spark_native_sms_codes(expires_at);
commit;
