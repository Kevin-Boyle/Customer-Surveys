-- The table owner runs migrations. The application never connects as the owner.
create extension if not exists citext;

create table app_user (
  id uuid primary key default gen_random_uuid(),
  email citext not null unique,
  name text not null,
  role text not null check (role in ('administrator','campaign_owner','manager','account_lead')),
  manager_id uuid references app_user(id),
  delegate_id uuid references app_user(id),
  can_approve_quotes boolean not null default false,
  can_approve_gifts boolean not null default false,
  active boolean not null default true,
  slack_user_id text,
  created_at timestamptz not null default now()
);

create table session (
  token_hash text primary key,
  user_id uuid not null references app_user(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table setting (key text primary key, value jsonb not null, updated_at timestamptz not null default now());
-- Values in this table are encrypted by the application before they are stored.
create table secret (key text primary key, value bytea not null, updated_at timestamptz not null default now());

create table account (
  id uuid primary key default gen_random_uuid(),
  external_id text not null unique,
  name text not null,
  lead_id uuid references app_user(id),
  status text, product text, region text, timezone text,
  -- Dates stay as source text. Eligibility reads them and reports the ones it cannot use.
  dates jsonb not null default '{}',
  source text not null default 'file',
  source_read_at timestamptz not null default now(),
  removed_at timestamptz,
  created_at timestamptz not null default now()
);
create index on account(lead_id);

create table account_policy (
  account_id uuid primary key references account(id) on delete cascade,
  publicity text not null default 'unknown' check (publicity in ('allowed','needs_approval','prohibited','unknown')),
  publicity_set_by uuid references app_user(id),
  publicity_set_at timestamptz,
  gifts_allowed boolean not null default true
);

create table person (
  id uuid primary key default gen_random_uuid(),
  external_id text,
  email citext unique,
  name text, title text, timezone text,
  source_opted_out boolean not null default false,
  departed boolean not null default false,
  bounced_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

create table account_person (
  account_id uuid not null references account(id) on delete cascade,
  person_id uuid not null references person(id) on delete cascade,
  role text check (role in ('leader','user','neither')),
  marked_by uuid references app_user(id),
  mark_source text check (mark_source in ('source','lead')),
  primary key (account_id, person_id)
);
create index on account_person(person_id);

create table survey (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  audience text not null check (audience in ('leader','user')),
  created_at timestamptz not null default now()
);
create table survey_version (
  id uuid primary key default gen_random_uuid(),
  survey_id uuid not null references survey(id) on delete cascade,
  version int not null,
  definition jsonb not null,
  published_at timestamptz,
  published_by uuid references app_user(id),
  created_at timestamptz not null default now(),
  unique (survey_id, version)
);

create table campaign (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  status text not null default 'draft' check (status in ('draft','active','paused','closed')),
  owner_id uuid not null references app_user(id),
  rule jsonb not null,
  approval_mode text not null default 'per_account' check (approval_mode in ('per_account','whole_list')),
  leader_version_id uuid references survey_version(id),
  user_version_id uuid references survey_version(id),
  policy jsonb not null,
  sender_name text not null,
  reply_to citext not null,
  gift jsonb,
  created_at timestamptz not null default now(),
  started_at timestamptz
);
create table message_step (
  campaign_id uuid not null references campaign(id) on delete cascade,
  position int not null check (position between 1 and 6),
  offset_days int not null check (offset_days >= 0),
  subject text not null,
  body text not null,
  primary key (campaign_id, position)
);

create table eligibility_result (
  id bigint generated always as identity primary key,
  campaign_id uuid not null references campaign(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  evaluated_at timestamptz not null,
  outcome text not null check (outcome in ('in','out','missing')),
  reason text not null,
  used jsonb not null,
  due_on date,
  cohort text
);
create index on eligibility_result(campaign_id, account_id, id desc);

create table enrollment (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references campaign(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  cohort text not null,
  due_on date,
  status text not null default 'awaiting' check (status in ('awaiting','held','approved','launched','declined','cancelled')),
  -- The person who must decide now: the lead, then the delegate, then the manager.
  approver_id uuid references app_user(id),
  escalation int not null default 0,
  decide_by timestamptz,
  hold_count int not null default 0,
  hold_until date,
  coverage_note text,
  approved_at timestamptz,
  headsup_by uuid references app_user(id),
  headsup_channel text check (headsup_channel in ('email','chat','text','call','meeting')),
  headsup_at timestamptz,
  cancel_reason text,
  created_at timestamptz not null default now(),
  unique (campaign_id, account_id)
);
create index on enrollment(account_id);
create index on enrollment(approver_id);

create table enrollment_person (
  enrollment_id uuid not null references enrollment(id) on delete cascade,
  person_id uuid not null references person(id) on delete cascade,
  audience text check (audience in ('leader','user','neither')),
  included boolean not null default true,
  removed_reason text,
  removed_by uuid references app_user(id),
  excluded_reason text,
  primary key (enrollment_id, person_id)
);

create table approval_decision (
  id bigint generated always as identity primary key,
  enrollment_id uuid not null references enrollment(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  decided_by uuid not null references app_user(id),
  decided_at timestamptz not null,
  choice text not null check (choice in ('approve','hold','decline','remove_contact')),
  reason text,
  note text,
  hold_until date,
  person_id uuid references person(id) on delete set null,
  constraint decline_reason check (choice <> 'decline' or reason in ('contract_ending','legal_dispute','asked_not_to_be_surveyed','not_a_customer')),
  constraint hold_reason check (choice <> 'hold' or (reason is not null and hold_until is not null)),
  constraint remove_reason check (choice <> 'remove_contact' or reason is not null)
);
create index on approval_decision(enrollment_id);

create table invitation (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references campaign(id) on delete cascade,
  enrollment_id uuid not null references enrollment(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  person_id uuid not null references person(id) on delete cascade,
  audience text not null check (audience in ('leader','user')),
  survey_version_id uuid not null references survey_version(id),
  token_hash text not null unique,
  unsubscribe_hash text not null unique,
  status text not null default 'active' check (status in ('active','stopped')),
  stop_reason text,
  expires_at timestamptz not null,
  link_requests int not null default 0,
  viewed_at timestamptz,
  created_at timestamptz not null,
  unique (campaign_id, person_id)
);
create index on invitation(account_id);
create index on invitation(person_id);

create table send (
  id uuid primary key default gen_random_uuid(),
  invitation_id uuid not null references invitation(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  step int not null,
  status text not null default 'scheduled'
    check (status in ('scheduled','sending','sent','unknown','failed','cancelled','delivered','bounced')),
  due_at timestamptz not null,
  claimed_at timestamptz,
  sent_at timestamptz,
  provider_id text,
  detail text,
  resolved_by uuid references app_user(id),
  -- One row for each message to each invitation. This stops a second copy.
  unique (invitation_id, step)
);
create index on send(due_at) where status = 'scheduled';
create index on send(provider_id);

create table response (
  id uuid primary key default gen_random_uuid(),
  invitation_id uuid not null unique references invitation(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  browser_hash text not null,
  status text not null default 'open' check (status in ('open','partial','submitted')),
  opened_at timestamptz not null,
  started_at timestamptz,
  last_saved_at timestamptz,
  submitted_at timestamptz,
  flag text,
  flag_cleared_by uuid references app_user(id),
  source text not null default 'web' check (source in ('web','reply'))
);
create index on response(account_id);
create table answer (
  response_id uuid not null references response(id) on delete cascade,
  question_id text not null,
  value jsonb not null,
  on_path boolean not null default true,
  updated_at timestamptz not null,
  primary key (response_id, question_id)
);
create table survey_code (
  invitation_id uuid primary key references invitation(id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  sent_count int not null default 1,
  window_start timestamptz not null
);

create table reply_feedback (
  id uuid primary key default gen_random_uuid(),
  invitation_id uuid not null references invitation(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  logged_by uuid not null references app_user(id),
  logged_at timestamptz not null,
  body text not null
);

create table alert (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references account(id) on delete cascade,
  response_id uuid not null references response(id) on delete cascade,
  question_id text not null,
  kind text not null check (kind in ('low_score','comment')),
  category text not null,
  quoted text,
  owner_id uuid references app_user(id),
  due_at timestamptz not null,
  status text not null default 'open' check (status in ('open','closed')),
  outcome text check (outcome in ('resolved','plan_agreed','no_action_needed','customer_leaving','false_alarm')),
  outcome_note text,
  escalated_at timestamptz,
  created_at timestamptz not null,
  closed_at timestamptz,
  constraint closed_needs_outcome check (status <> 'closed' or outcome is not null),
  unique (response_id, question_id, kind)
);
create index on alert(account_id);

create table comment_reading (
  response_id uuid not null,
  question_id text not null,
  account_id uuid not null references account(id) on delete cascade,
  status text not null default 'waiting' check (status in ('waiting','read','failed')),
  sentiment text check (sentiment in ('positive','mixed','negative','unclear')),
  concern text check (concern in ('none','anger','leaving','urgent')),
  evidence text,
  themes text[] not null default '{}',
  reader text,
  attempts int not null default 0,
  read_at timestamptz,
  primary key (response_id, question_id),
  foreign key (response_id, question_id) references answer(response_id, question_id) on delete cascade
);

create table quote_permission (
  id uuid primary key default gen_random_uuid(),
  response_id uuid not null references response(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  question_id text not null,
  use_words boolean not null,
  use_name boolean not null,
  use_title boolean not null,
  use_company boolean not null,
  decided_at timestamptz not null,
  withdrawn_at timestamptz,
  unique (response_id, question_id)
);
create table quote_exception (
  id uuid primary key default gen_random_uuid(),
  permission_id uuid not null references quote_permission(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  requested_by uuid not null references app_user(id),
  requested_at timestamptz not null,
  reason text not null,
  approved_by uuid references app_user(id),
  approved_at timestamptz,
  expires_on date,
  refused boolean not null default false,
  constraint approver_is_other_person check (approved_by is null or approved_by <> requested_by),
  constraint approval_expires check (approved_at is null or refused or expires_on is not null)
);
create table quote_use (
  id uuid primary key default gen_random_uuid(),
  permission_id uuid not null references quote_permission(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  used_in text not null,
  used_by uuid not null references app_user(id),
  used_at timestamptz not null
);

create table reward (
  invitation_id uuid primary key references invitation(id) on delete cascade,
  account_id uuid not null references account(id) on delete cascade,
  campaign_id uuid not null references campaign(id) on delete cascade,
  person_id uuid not null references person(id) on delete cascade,
  choice text check (choice in ('accept','donate','decline')),
  status text not null check (status in ('offered','review','accepted','sent','delivered','failed','declined')),
  amount_cents int not null check (amount_cents > 0),
  currency text not null,
  -- The provider treats a repeat of this value as the same order.
  order_key text not null unique,
  provider_order_id text,
  detail text,
  attempts int not null default 0,
  updated_at timestamptz not null
);

create table opt_out (
  id uuid primary key default gen_random_uuid(),
  email_hash text not null,
  email citext,
  campaign_id uuid references campaign(id) on delete cascade,
  source text not null check (source in ('recipient','mail_program','staff','complaint')),
  created_by uuid references app_user(id),
  created_at timestamptz not null,
  source_system_updated_at timestamptz
);
create unique index opt_out_once on opt_out(email_hash, coalesce(campaign_id, '00000000-0000-0000-0000-000000000000'));

create table history (
  id bigint generated always as identity primary key,
  at timestamptz not null,
  actor_kind text not null check (actor_kind in ('staff','respondent','system')),
  actor_id uuid,
  action text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  entity_id text,
  -- Codes, numbers and record IDs only. The check refuses spaces and email addresses.
  detail jsonb not null default '{}' check (not jsonb_path_exists(detail, '$.** ? (@.type() == "string" && !(@ like_regex "^[A-Za-z0-9_:.+-]{0,64}$"))'))
);
create index on history(entity_id);
create function refuse_change() returns trigger language plpgsql as $$
begin raise exception 'This table only accepts new rows'; end $$;
create trigger history_append_only before update or delete on history for each row execute function refuse_change();

create function lock_published() returns trigger language plpgsql as $$
begin
  if old.published_at is not null then raise exception 'A published survey version cannot change'; end if;
  return coalesce(new, old);
end $$;
create trigger survey_version_locked before update or delete on survey_version for each row execute function lock_published();

create table job (
  id bigint generated always as identity primary key,
  kind text not null,
  payload jsonb not null default '{}',
  unique_key text unique,
  run_at timestamptz not null default now(),
  attempts int not null default 0,
  locked_until timestamptz,
  done_at timestamptz,
  failed_at timestamptz,
  last_error text
);
create index on job(run_at) where done_at is null and failed_at is null;

create table notice (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_user(id) on delete cascade,
  kind text not null,
  account_id uuid references account(id) on delete cascade,
  path text not null,
  title text not null,
  created_at timestamptz not null,
  seen_at timestamptz,
  unique_key text not null unique
);

-- Demo mode and test runs write mail here. Nothing in this table leaves the installation.
create table captured_mail (
  id bigint generated always as identity primary key,
  send_id uuid,
  recipient text not null,
  subject text not null,
  html text not null,
  body text not null,
  headers jsonb not null,
  created_at timestamptz not null default now()
);
create table import_run (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  started_at timestamptz not null,
  finished_at timestamptz,
  ok boolean,
  counts jsonb not null default '{}',
  problems jsonb not null default '[]'
);
