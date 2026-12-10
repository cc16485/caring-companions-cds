-- Hours texts to consumers (2026-12-10, Samantha "Yes, build it"): Monday hours update + 75/90/100% warnings.
-- Switch starts OFF (practice): texts are written into agency_data unitsTexts, nobody gets one.
-- The schedule: hourly at 25 past; the function itself only acts 9am to 6pm Central (Monday update from 10am).
insert into public.cds_match_settings (key, value, updated_by)
values ('units_texts', jsonb_build_object('live', false), 'setup 2026-12-10')
on conflict (key) do nothing;

-- Cron uses the same CDS_JOB_SECRET as cds-open-shifts (copy the header from its existing job, never print it).
-- select cron.schedule('cds-units-texts', '25 * * * *', $$ select net.http_post(
--   url := 'https://siivpekcaryeyttszwav.supabase.co/functions/v1/cds-units-texts',
--   headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','<CDS_JOB_SECRET>'),
--   body := '{}'::jsonb, timeout_milliseconds := 60000) $$);
-- Undo: select cron.unschedule('cds-units-texts'); delete from public.cds_match_settings where key = 'units_texts';
