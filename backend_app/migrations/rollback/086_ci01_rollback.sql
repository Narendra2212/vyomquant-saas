-- Rollback for 086_ci01_custom_indicators.sql.
-- DESTRUCTIVE: drops every saved custom indicator. Strategies that used one are not
-- affected (they hold their own copy of the blocks).
BEGIN;
DROP TRIGGER IF EXISTS trg_custom_indicators_guard ON public.custom_indicators;
DROP FUNCTION IF EXISTS public.custom_indicators_guard();
DROP TABLE IF EXISTS public.custom_indicators;
COMMIT;
