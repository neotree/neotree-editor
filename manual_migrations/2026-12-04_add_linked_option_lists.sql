-- NEOAPP-1606: linked option lists.
-- Option lists that must stay identical although they sit under different data keys or places
-- (e.g. Cadre / CadreDis, a script's CDS-suggested diagnoses and its HCW-selected diagnosis screen).
-- Adding or removing an option in one member is applied to the others as drafts.
--
-- nt_linked_option_lists
--   group_id  stable id of the group
--   name      shown on the Linked option lists page
--   members   jsonb array of { kind, ... }:
--               { "kind": "data_key", "dataKeyId": <parent data key unique_key> }
--               { "kind": "screen_items", "screenId": <screen_id> }
--               { "kind": "field_items", "screenId": <screen_id>, "fieldKeyId": <field data key unique_key> }
--               { "kind": "cds_diagnoses", "scriptId": <script_id> }
--               { "kind": "cds_problems", "scriptId": <script_id> }
--
-- Editor configuration only: never published or sent to the app. Safe to re-run.

CREATE TABLE IF NOT EXISTS "nt_linked_option_lists" (
  "id" serial PRIMARY KEY NOT NULL,
  "group_id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "members" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_by_user_id" uuid,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "nt_linked_option_lists_group_id_unique" UNIQUE ("group_id"),
  CONSTRAINT "nt_linked_option_lists_created_by_user_id_fk"
    FOREIGN KEY ("created_by_user_id") REFERENCES "nt_users"("user_id") ON DELETE SET NULL
);
