-- Day close: an allowed cash difference per outlet. A count further off than this needs a note.
-- The value in force at close is kept on the day, so changing the setting later never rewrites history.
alter table outlets
  add column cash_tolerance numeric(10,2) not null default 50 check (cash_tolerance >= 0 and cash_tolerance <= 100000);

alter table business_days
  add column cash_tolerance numeric(10,2);
