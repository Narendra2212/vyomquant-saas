-- Rollback for 089_f5_copy_trading.sql.
-- DESTRUCTIVE: drops every copy follow, the copy signal log and all TEST-MODE profit-share
-- statements. Followers' copy strategies keep running but receive no signals.
BEGIN;
DROP TABLE IF EXISTS public.copy_profit_statements;
DROP TABLE IF EXISTS public.copy_signal_log;
DROP TABLE IF EXISTS public.copy_follows;
DROP TABLE IF EXISTS public.copy_listing_settings;
COMMIT;
