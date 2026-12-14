-- Older rows of the editor's content tables hold JSON lists and objects as a JSON *string*
-- ("[{\"key\":...}]" instead of [{"key":...}]), written by an earlier database driver. Drizzle parses
-- those strings on read, so the app sees the same values either way, but SQL that looks inside the
-- JSON (jsonb_array_elements, ->, @>, jsonb_exists_any) sees a plain string and finds nothing. That
-- broke the NUID Search dropdown rebuild after an option rename and could break any future query of
-- the same kind.
--
-- This stores each such value as the JSON it holds. Only strings that start with "[" or "{" and parse
-- as JSON are changed; any other string is left as it is. The app reads the converted rows exactly as
-- before. Audit, history, change-log and device tables are not touched: they are records of the past,
-- only read through the app, and nothing queries inside them.
--
-- Safe to re-run: a second run finds nothing left to change. Takes a few seconds on a full library.

CREATE OR REPLACE FUNCTION pg_temp.unwrap_jsonb(value jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $fn$
BEGIN
  IF jsonb_typeof(value) = 'string' AND left(value #>> '{}', 1) IN ('[', '{') THEN
    RETURN (value #>> '{}')::jsonb;
  END IF;
  RETURN value;
EXCEPTION WHEN others THEN
  RETURN value; -- not JSON after all: keep the string
END
$fn$;

DO $mig$
DECLARE
  col record;
  changed bigint;
BEGIN
  FOR col IN
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    WHERE c.table_schema = current_schema()
      AND c.data_type = 'jsonb'
      AND c.table_name IN (
        'nt_scripts', 'nt_screens', 'nt_diagnoses', 'nt_problems',
        'nt_data_keys', 'nt_config_keys', 'nt_hospitals', 'nt_drugs_library'
      )
    ORDER BY c.table_name, c.column_name
  LOOP
    EXECUTE format(
      'UPDATE %I SET %I = pg_temp.unwrap_jsonb(%I) WHERE jsonb_typeof(%I) = ''string'' AND left(%I #>> ''{}'', 1) IN (''['', ''{'')',
      col.table_name, col.column_name, col.column_name, col.column_name, col.column_name
    );
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed > 0 THEN
      RAISE NOTICE '%.%: % rows', col.table_name, col.column_name, changed;
    END IF;
  END LOOP;
END
$mig$;
