-- Phase 0 baseline. No tables yet: the roadmap's core tables arrive with the phases
-- that use them. This migration exists so the migrations table and the append-only
-- chain are established before the first real schema change.
SELECT 1;
