-- Three database roles. The application login holds no table rights. It takes one role for each transaction.
do $$ begin
  if not exists (select from pg_roles where rolname='cs_staff')  then create role cs_staff nologin;  end if;
  if not exists (select from pg_roles where rolname='cs_survey') then create role cs_survey nologin; end if;
  if not exists (select from pg_roles where rolname='cs_system') then create role cs_system nologin; end if;
end $$;
revoke all on schema public from public;
grant usage on schema public to cs_staff, cs_survey, cs_system;

create function app_uid() returns uuid language sql stable as
  $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;
create function app_invitation() returns uuid language sql stable as
  $$ select nullif(current_setting('app.invitation_id', true), '')::uuid $$;
create function app_role() returns text language sql stable security definer set search_path = public as
  $$ select role from app_user where id = app_uid() and active $$;
create function is_wide() returns boolean language sql stable security definer set search_path = public as
  $$ select coalesce(app_role() in ('administrator','campaign_owner'), false) $$;
create function has_permission(p text) returns boolean language sql stable security definer set search_path = public as
  $$ select coalesce((select case p when 'quotes' then can_approve_quotes when 'gifts' then can_approve_gifts end
     from app_user where id = app_uid() and active), false) $$;
create function can_see_account(a uuid) returns boolean language sql stable security definer set search_path = public as $$
  select is_wide() or (app_role() is not null and (
    exists (select 1 from account x left join app_user l on l.id = x.lead_id
            where x.id = a and (x.lead_id = app_uid() or (l.manager_id = app_uid() and app_role() = 'manager')))
    or exists (select 1 from enrollment e where e.account_id = a and e.approver_id = app_uid() and e.status in ('awaiting','approved'))))
$$;
create function can_see_person(p uuid) returns boolean language sql stable security definer set search_path = public as
  $$ select is_wide() or exists (select 1 from account_person where person_id = p and can_see_account(account_id)) $$;
create function enrollment_account(e uuid) returns uuid language sql stable security definer set search_path = public as
  $$ select account_id from enrollment where id = e $$;
create function response_account(r uuid) returns uuid language sql stable security definer set search_path = public as
  $$ select account_id from response where id = r $$;
create function response_invitation(r uuid) returns uuid language sql stable security definer set search_path = public as
  $$ select invitation_id from response where id = r $$;
create function my_invitation_field(f text) returns uuid language sql stable security definer set search_path = public as
  $$ select case f when 'person' then person_id when 'campaign' then campaign_id when 'version' then survey_version_id when 'account' then account_id end
     from invitation where id = app_invitation() $$;
create function invitation_by_token(h text) returns uuid language sql stable security definer set search_path = public as
  $$ select id from invitation where token_hash = h $$;
create function invitation_by_unsubscribe(h text) returns uuid language sql stable security definer set search_path = public as
  $$ select id from invitation where unsubscribe_hash = h $$;
-- A lead can name a new contact. The function returns the person when the address already exists.
create function add_contact(a uuid, p_email citext, p_name text, p_title text, p_role text) returns uuid
language plpgsql security definer set search_path = public as $$
declare pid uuid;
begin
  if not can_see_account(a) then raise exception 'No access to this account' using errcode = '42501'; end if;
  insert into person(email, name, title) values (p_email, p_name, p_title) on conflict (email) do nothing;
  select id into pid from person where email = p_email;
  insert into account_person(account_id, person_id, role, marked_by, mark_source)
    values (a, pid, p_role, app_uid(), 'lead') on conflict do nothing;
  return pid;
end $$;
revoke execute on all functions in schema public from public;
grant execute on all functions in schema public to cs_staff, cs_survey, cs_system;

do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migration' loop
    execute format('alter table %I enable row level security', t);
    if t = 'history' then execute format('grant select, insert on %I to cs_system', t);
    else execute format('grant select, insert, update, delete on %I to cs_system', t); end if;
    execute format('create policy system_all on %I to cs_system using (true) with check (true)', t);
  end loop;
end $$;
grant usage on all sequences in schema public to cs_system, cs_staff, cs_survey;

-- Staff
grant select on app_user, setting, account, account_policy, person, account_person, survey, survey_version, campaign,
  message_step, eligibility_result, enrollment, enrollment_person, approval_decision, invitation, send, response, answer,
  reply_feedback, alert, comment_reading, quote_permission, quote_exception, quote_use, reward, opt_out, history, notice,
  import_run, captured_mail to cs_staff;
grant insert, update on app_user, setting, survey, survey_version, campaign, message_step, account_policy to cs_staff;
grant delete on message_step to cs_staff;
grant update (role, marked_by, mark_source) on account_person to cs_staff;
grant update (departed) on person to cs_staff;
grant update on enrollment, enrollment_person, alert, notice, reward, send to cs_staff;
grant update (flag_cleared_by) on response to cs_staff;
grant insert on enrollment_person, approval_decision, reply_feedback, quote_exception, quote_use, opt_out, history, job to cs_staff;
grant update on quote_exception, quote_permission to cs_staff;

create policy staff_read on app_user for select to cs_staff using (app_role() is not null);
create policy admin_write on app_user for all to cs_staff using (app_role() = 'administrator') with check (app_role() = 'administrator');
create policy staff_read on setting for select to cs_staff using (app_role() is not null);
create policy admin_write on setting for all to cs_staff using (app_role() = 'administrator') with check (app_role() = 'administrator');
create policy staff_read on account for select to cs_staff using (can_see_account(id));
create policy staff_read on account_policy for select to cs_staff using (can_see_account(account_id));
create policy policy_write on account_policy for all to cs_staff
  using (can_see_account(account_id) and (is_wide() or has_permission('quotes') or has_permission('gifts')))
  with check (can_see_account(account_id) and (is_wide() or has_permission('quotes') or has_permission('gifts')));
create policy staff_read on person for select to cs_staff using (can_see_person(id));
create policy staff_update on person for update to cs_staff using (can_see_person(id));
create policy staff_read on account_person for select to cs_staff using (can_see_account(account_id));
create policy staff_update on account_person for update to cs_staff using (can_see_account(account_id));
do $$ declare t text; begin
  foreach t in array array['survey','survey_version','campaign','message_step'] loop
    execute format('create policy staff_read on %I for select to cs_staff using (app_role() is not null)', t);
    execute format('create policy wide_write on %I for all to cs_staff using (is_wide()) with check (is_wide())', t);
  end loop;
  foreach t in array array['eligibility_result','enrollment','approval_decision','invitation','send','response','reply_feedback',
    'alert','comment_reading','quote_permission','quote_exception','quote_use','reward'] loop
    execute format('create policy staff_read on %I for select to cs_staff using (can_see_account(account_id))', t);
  end loop;
end $$;
create policy staff_update on enrollment for update to cs_staff using (can_see_account(account_id));
create policy staff_read on enrollment_person for select to cs_staff using (can_see_account(enrollment_account(enrollment_id)));
create policy staff_update on enrollment_person for update to cs_staff using (can_see_account(enrollment_account(enrollment_id)));
create policy staff_insert on enrollment_person for insert to cs_staff with check (can_see_account(enrollment_account(enrollment_id)));
create policy staff_insert on approval_decision for insert to cs_staff with check (decided_by = app_uid() and can_see_account(account_id));
create policy wide_update on send for update to cs_staff using (is_wide());
create policy wide_update on response for update to cs_staff using (is_wide() or (has_permission('gifts') and can_see_account(account_id)));
create policy staff_read on answer for select to cs_staff using (can_see_account(response_account(response_id)));
create policy staff_insert on reply_feedback for insert to cs_staff with check (logged_by = app_uid() and can_see_account(account_id));
create policy staff_update on alert for update to cs_staff using (can_see_account(account_id));
create policy quote_update on quote_permission for update to cs_staff using (can_see_account(account_id));
create policy staff_insert on quote_exception for insert to cs_staff
  with check (requested_by = app_uid() and approved_by is null and can_see_account(account_id));
create policy quote_update on quote_exception for update to cs_staff
  using (has_permission('quotes') and can_see_account(account_id)) with check (approved_by = app_uid());
create policy staff_insert on quote_use for insert to cs_staff with check (used_by = app_uid() and can_see_account(account_id));
create policy gift_update on reward for update to cs_staff using (has_permission('gifts') and can_see_account(account_id));
create policy wide_read on opt_out for select to cs_staff using (is_wide());
create policy staff_insert on opt_out for insert to cs_staff with check (source = 'staff' and created_by = app_uid());
create policy wide_read on history for select to cs_staff using (is_wide());
create policy staff_insert on history for insert to cs_staff with check (actor_kind = 'staff' and actor_id = app_uid());
create policy staff_insert on job for insert to cs_staff with check (app_role() is not null and kind in ('evaluate','sync','reward_order','person_export'));
create policy own on notice for all to cs_staff using (user_id = app_uid()) with check (user_id = app_uid());
create policy wide_read on import_run for select to cs_staff using (is_wide());
create policy wide_read on captured_mail for select to cs_staff using (is_wide());

-- Survey pages. One transaction can reach one invitation.
grant select on invitation, response, answer, quote_permission, reward, survey_code, campaign, survey_version, person, account, account_policy, setting to cs_survey;
grant update (viewed_at, link_requests, status, stop_reason) on invitation to cs_survey;
grant insert, update on response, answer, quote_permission, reward, survey_code to cs_survey;
grant insert on opt_out, history, job to cs_survey;
create policy own on invitation to cs_survey using (id = app_invitation());
create policy own on response to cs_survey using (invitation_id = app_invitation())
  with check (invitation_id = app_invitation() and account_id = my_invitation_field('account'));
create policy own on answer to cs_survey using (response_invitation(response_id) = app_invitation());
create policy own on quote_permission to cs_survey using (response_invitation(response_id) = app_invitation())
  with check (response_invitation(response_id) = app_invitation() and account_id = my_invitation_field('account'));
create policy own on reward to cs_survey using (invitation_id = app_invitation())
  with check (invitation_id = app_invitation() and account_id = my_invitation_field('account') and person_id = my_invitation_field('person'));
create policy own on survey_code to cs_survey using (invitation_id = app_invitation());
create policy own on campaign for select to cs_survey using (id = my_invitation_field('campaign'));
create policy own on survey_version for select to cs_survey using (id = my_invitation_field('version'));
create policy own on person for select to cs_survey using (id = my_invitation_field('person'));
create policy own on account for select to cs_survey using (id = my_invitation_field('account'));
create policy own on account_policy for select to cs_survey using (account_id = my_invitation_field('account'));
create policy brand on setting for select to cs_survey using (key in ('brand','demo_clock'));
create policy own on opt_out for insert to cs_survey with check (source in ('recipient','mail_program') and app_invitation() is not null);
create policy own on history for insert to cs_survey with check (actor_kind = 'respondent' and actor_id = app_invitation());
create policy own on job for insert to cs_survey with check (kind in ('response_submitted','response_idle','survey_code_mail')
  and payload->>'invitation' = app_invitation()::text);
