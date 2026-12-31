-- 030 (hong 12-31 「확정실적을 고치면 다른 추정실적의 확정실적도 똑같이 고쳐지게끔 동기화」 → B안: 공용 확정 원장 + 저장본 열 때 받기)
--  · sk_confirmed       : 달마다 한 줄. data = 그 달의 확정 자료 {사이트:{자료 종류: 값}}, hash = 비교용 지문, rev = 고친 횟수, 마지막 수정자·시각
--  · sk_confirmed_hist  : 고치기 전 값을 달마다 최근 5개까지 남긴다(잘못 올렸을 때 되돌릴 근거)
--  · 읽기 = 구성원 누구나, 쓰기 = 작성자·관리자가 함수 sk_confirmed_put 으로만(그사이 남이 고쳤으면 CONFLICT → 웹이 다시 읽어 얹는다)
--  이 파일을 돌리기 전에는 웹의 원장 기능이 조용히 꺼져 있다(표가 없으면 아무것도 하지 않음).
create table if not exists public.sk_confirmed (
  ym text primary key check (ym ~ '^(19|20)[0-9]{2}-[0-9]{2}$'),
  data jsonb not null,
  hash text not null,
  rev integer not null default 1,
  updated_by text,
  updated_name text,
  updated_at timestamptz not null default now(),
  src_snapshot uuid,
  note text
);
create table if not exists public.sk_confirmed_hist (
  id bigserial primary key,
  ym text not null,
  rev integer not null,
  data jsonb not null,
  hash text not null,
  updated_by text,
  updated_name text,
  updated_at timestamptz,
  src_snapshot uuid,
  note text
);
create index if not exists sk_confirmed_hist_ym on public.sk_confirmed_hist (ym, rev desc);
alter table public.sk_confirmed enable row level security;
alter table public.sk_confirmed_hist enable row level security;
drop policy if exists "members read confirmed" on public.sk_confirmed;
create policy "members read confirmed" on public.sk_confirmed for select to authenticated using (public.sk_my_role() is not null);
drop policy if exists "admin reads confirmed hist" on public.sk_confirmed_hist;
create policy "admin reads confirmed hist" on public.sk_confirmed_hist for select to authenticated using (public.sk_my_role() = 'admin');

create or replace function public.sk_confirmed_put(p_ym text, p_data jsonb, p_hash text, p_expected_rev integer, p_snapshot uuid, p_note text)
 returns json language plpgsql security definer set search_path to 'public'
as $function$
declare c public.sk_confirmed; me text := lower(coalesce(auth.jwt() ->> 'email','')); my_name text; new_rev integer;
begin
  if coalesce(public.sk_my_role(),'') not in ('admin','writer') then raise exception 'NO_WRITE'; end if;
  if p_ym !~ '^(19|20)[0-9]{2}-[0-9]{2}$' or p_data is null or jsonb_typeof(p_data) <> 'object' or coalesce(p_hash,'') = '' then raise exception 'BAD_INPUT'; end if;
  select coalesce(nullif(m.name,''), m.email) into my_name from public.sk_members m where m.email = me;
  select * into c from public.sk_confirmed where ym = p_ym for update;
  if not found then
    if coalesce(p_expected_rev, 0) <> 0 then raise exception 'CONFLICT:0'; end if;
    begin
      insert into public.sk_confirmed (ym, data, hash, rev, updated_by, updated_name, updated_at, src_snapshot, note)
        values (p_ym, p_data, p_hash, 1, me, my_name, now(), p_snapshot, left(coalesce(p_note,''), 500));
    exception when unique_violation then raise exception 'CONFLICT:1';   -- 같은 순간 다른 사람이 먼저 넣음
    end;
    return json_build_object('rev', 1);
  end if;
  if c.rev <> coalesce(p_expected_rev, 0) then raise exception 'CONFLICT:%', c.rev; end if;
  insert into public.sk_confirmed_hist (ym, rev, data, hash, updated_by, updated_name, updated_at, src_snapshot, note)
    values (c.ym, c.rev, c.data, c.hash, c.updated_by, c.updated_name, c.updated_at, c.src_snapshot, c.note);
  new_rev := c.rev + 1;
  update public.sk_confirmed set data = p_data, hash = p_hash, rev = new_rev, updated_by = me, updated_name = my_name, updated_at = now(),
    src_snapshot = p_snapshot, note = left(coalesce(p_note,''), 500) where ym = p_ym;
  delete from public.sk_confirmed_hist h where h.ym = p_ym
    and h.id not in (select x.id from public.sk_confirmed_hist x where x.ym = p_ym order by x.rev desc limit 5);
  return json_build_object('rev', new_rev);
end $function$;
revoke all on function public.sk_confirmed_put(text, jsonb, text, integer, uuid, text) from public, anon;
grant execute on function public.sk_confirmed_put(text, jsonb, text, integer, uuid, text) to authenticated;
