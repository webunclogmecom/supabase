-- 2026-12-02_rollback_night_chain_sweep.sql
-- Undoes 2026-12-02_1400_night_chain_sweep.sql. Nothing else calls the function (a person or a migration runs it).
BEGIN;
DROP FUNCTION ops.night_chain_sweep(boolean);
COMMIT;
