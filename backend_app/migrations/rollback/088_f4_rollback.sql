-- Rollback for 088_f4_tradingview_webhooks.sql.
-- DESTRUCTIVE: drops every TradingView webhook URL and the alert log. Existing alert
-- URLs stop working; TradingView strategies keep running but receive no alerts.
BEGIN;
DROP TABLE IF EXISTS public.tradingview_alerts;
DROP TABLE IF EXISTS public.tradingview_webhooks;
COMMIT;
