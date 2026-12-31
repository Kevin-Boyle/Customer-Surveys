-- The survey page cannot read other rewards. This function checks the budget and the limits for it.
create function offer_gift(at timestamptz, yearly_limit int) returns void
language plpgsql security definer set search_path = public as $$
declare i invitation; g jsonb; used bigint; person_used bigint; amount int;
begin
  select * into i from invitation where id = app_invitation();
  if i.id is null then return; end if;
  if exists (select 1 from reward where invitation_id = i.id) then return; end if;
  if not exists (select 1 from response where invitation_id = i.id and status = 'submitted' and source = 'web') then return; end if;
  -- The lock makes two offers in one campaign wait for each other, so the budget stays correct.
  select gift into g from campaign where id = i.campaign_id for update;
  if g is null then return; end if;
  if exists (select 1 from account_policy where account_id = i.account_id and not gifts_allowed) then return; end if;
  amount := (g->>'amountCents')::int;
  select coalesce(sum(amount_cents), 0) into used from reward where campaign_id = i.campaign_id and status <> 'declined';
  if used + amount > (g->>'budgetCents')::bigint then return; end if;
  select coalesce(sum(amount_cents), 0) into person_used from reward
    where person_id = i.person_id and status not in ('declined','offered') and updated_at > at - interval '1 year';
  if person_used + amount > yearly_limit then return; end if;
  insert into reward(invitation_id, account_id, campaign_id, person_id, status, amount_cents, currency, order_key, updated_at)
    values (i.id, i.account_id, i.campaign_id, i.person_id, 'offered', amount, g->>'currency', 'cs-' || i.id, at);
end $$;
revoke execute on function offer_gift(timestamptz, int) from public;
grant execute on function offer_gift(timestamptz, int) to cs_survey;
revoke insert, update on reward from cs_survey;
grant update (choice, status, updated_at) on reward to cs_survey;
