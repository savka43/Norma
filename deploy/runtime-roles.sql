\set ON_ERROR_STOP on
\getenv api_password NORMA_API_DATABASE_PASSWORD
\getenv worker_password NORMA_WORKER_DATABASE_PASSWORD
\getenv owner_password PGPASSWORD
BEGIN;
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
SELECT length(:'api_password') > 0 AND length(:'worker_password') > 0
    AND :'api_password' <> :'worker_password'
    AND :'api_password' <> :'owner_password' AND :'worker_password' <> :'owner_password' AS distinct_secrets \gset
\if :distinct_secrets
\else
    DO $$ BEGIN RAISE EXCEPTION 'Set three distinct database passwords'; END $$;
\endif

DO $$
DECLARE
    role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['norma_api', 'norma_worker'] LOOP
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('CREATE ROLE %I LOGIN', role_name);
            EXECUTE format('COMMENT ON ROLE %I IS %L', role_name, 'NORMA runtime role');
        ELSIF shobj_description(role_name::regrole, 'pg_authid') IS DISTINCT FROM 'NORMA runtime role' THEN
            RAISE EXCEPTION 'Reserved role % belongs to another installation', role_name;
        ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = role_name
                AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
            OR EXISTS (SELECT FROM pg_auth_members WHERE member = role_name::regrole)
        THEN
            RAISE EXCEPTION 'Reserved role % already has elevated privileges', role_name;
        END IF;
    END LOOP;
END $$;

ALTER ROLE norma_api PASSWORD :'api_password';
ALTER ROLE norma_worker PASSWORD :'worker_password';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM norma_api, norma_worker;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM norma_api, norma_worker;
GRANT USAGE ON SCHEMA public TO norma_api, norma_worker;

GRANT SELECT, INSERT ON users, auth_sessions, supervisor_groups, group_memberships,
    theses, thesis_stages, stage_events, documents, document_edit_leases, document_versions,
    formatting_templates, formatting_template_versions, document_imports, document_assets,
    stage_submissions, comments, comment_events, plagiarism_checks, auth_limits TO norma_api;
GRANT UPDATE (password_hash) ON users TO norma_api;
GRANT UPDATE ON theses, thesis_stages, documents, document_edit_leases,
    formatting_templates, comments, auth_limits TO norma_api;
GRANT DELETE ON document_edit_leases, auth_sessions, auth_limits TO norma_api;

GRANT SELECT ON document_versions TO norma_worker;
GRANT SELECT, UPDATE ON plagiarism_checks TO norma_worker;
COMMIT;
