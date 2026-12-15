-- Rollback for 087_f2_portfolio_risk_limits.sql.
-- DESTRUCTIVE: drops every user's portfolio limits. Bots then fall back to their
-- per-strategy checks only, which is the behaviour before 087.
BEGIN;
DROP INDEX IF EXISTS public.idx_signals_portfolio_book;
DROP TABLE IF EXISTS public.portfolio_risk_limits;
COMMIT;
