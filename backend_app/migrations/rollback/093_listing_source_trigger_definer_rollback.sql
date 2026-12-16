-- Rollback for 093: the trigger function runs as the caller again (the 092
-- definition). Re-introduces the permission error 093 fixes; use only to
-- step back to 092 exactly.
BEGIN;
ALTER FUNCTION public.library_strategies_check_listing_source() SECURITY INVOKER;
ALTER FUNCTION public.library_strategies_check_listing_source() SET search_path = public;
COMMIT;
