-- Business revision conflicts are permanent for a stale request, not
-- serialization failures. PostgREST must return HTTP 409, not retry SQLSTATE 40001.
-- Production already has the desired first two bodies; accept both verified
-- predecessors and leave historical migration files and real data unchanged.
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL search_path=pg_catalog;
DO $patch$
DECLARE
  spec record;
  fn oid;
  before_body text;
  before_meta jsonb;
  after_meta jsonb;
  after_body text;
  definition text;
  old_code constant text:='ERRCODE=''40001''';
  new_code constant text:='ERRCODE=''PT409''';
BEGIN
  FOR spec IN SELECT * FROM (VALUES
    ('public.budget_mutate(uuid,uuid,text,jsonb)','7310172ee46a299b6f1067be28e2d886','7fe0660ec8f89010b9f8d84845bfcdb3',7),
    ('budget_private.require_current_category()','86d56f963432b47d1c2632e024313bc5','d1d6dc286a11bdb69f53e8722ab933bc',1),
    ('public.budget_close_sprint(uuid,uuid,jsonb)','16b070ce73e86b21dd95ca8a6a0d7fbc','e4e7ddeb46b2d2ace82a483825b0f96a',5)
  ) AS s(signature,previous_hash,target_hash,expected_replacements)
  LOOP
    fn:=to_regprocedure(spec.signature);
    SELECT p.prosrc,to_jsonb(p)-'prosrc',pg_get_functiondef(p.oid)
      INTO before_body,before_meta,definition FROM pg_proc p WHERE p.oid=fn;
    -- Historical SQL editor used CRLF in two function bodies. Normalize only
    -- line endings for hash comparison, never rewrite an already-correct body.
    IF NOT FOUND OR md5(replace(before_body,E'\r\n',E'\n')) NOT IN (spec.previous_hash,spec.target_hash) THEN
      RAISE EXCEPTION 'Unexpected Budget conflict function: %',spec.signature;
    END IF;
    IF md5(replace(before_body,E'\r\n',E'\n'))=spec.target_hash THEN CONTINUE; END IF;
    IF (length(before_body)-length(replace(before_body,old_code,''))) / length(old_code)
       <>spec.expected_replacements OR md5(replace(replace(before_body,old_code,new_code),E'\r\n',E'\n'))<>spec.target_hash THEN
      RAISE EXCEPTION 'Unexpected Budget conflict replacement: %',spec.signature;
    END IF;
    EXECUTE replace(definition,old_code,new_code);
    SELECT p.prosrc,to_jsonb(p)-'prosrc'
      INTO after_body,after_meta FROM pg_proc p WHERE p.oid=fn;
    IF NOT FOUND OR md5(replace(after_body,E'\r\n',E'\n')) IS DISTINCT FROM spec.target_hash
      OR after_meta IS DISTINCT FROM before_meta THEN
      RAISE EXCEPTION 'Unexpected Budget conflict result or privileges: %',spec.signature;
    END IF;
  END LOOP;
END $patch$;
COMMIT;
