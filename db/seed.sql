-- Synthetic seed data only. Fictional people/orgs. Safe to re-run (ON CONFLICT DO NOTHING).
INSERT INTO organizations (id, name, slug) VALUES
 ('11111111-1111-1111-1111-111111111111','Acme Corp','acme-corp'),
 ('22222222-2222-2222-2222-222222222222','Globex Ltd','globex-ltd')
ON CONFLICT (id) DO NOTHING;
-- password_hash values below are placeholders, NOT real logins; use the API register flow.
INSERT INTO users (id, email, password_hash, full_name) VALUES
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','alice@example.test','seed-placeholder-hash','Alice Example'),
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','bob@example.test','seed-placeholder-hash','Bob Example')
ON CONFLICT (id) DO NOTHING;
INSERT INTO memberships (organization_id, user_id, role) VALUES
 ('11111111-1111-1111-1111-111111111111','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','org_owner'),
 ('11111111-1111-1111-1111-111111111111','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','member'),
 ('22222222-2222-2222-2222-222222222222','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','project_manager')
ON CONFLICT (organization_id, user_id) DO NOTHING;
INSERT INTO projects (id, organization_id, name, description, status, owner_id) VALUES
 ('33333333-3333-3333-3333-333333333333','11111111-1111-1111-1111-111111111111','Website Redesign','Redesign the Acme marketing site','active','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
 ('44444444-4444-4444-4444-444444444444','22222222-2222-2222-2222-222222222222','Mobile App','Build the Globex mobile app','active','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')
ON CONFLICT (id) DO NOTHING;
INSERT INTO tasks (id, organization_id, project_id, title, status, priority, assignee_id, due_date) VALUES
 ('55555555-5555-5555-5555-555555555555','11111111-1111-1111-1111-111111111111','33333333-3333-3333-3333-333333333333','Design homepage','in_progress','high','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','2026-12-20'),
 ('66666666-6666-6666-6666-666666666666','11111111-1111-1111-1111-111111111111','33333333-3333-3333-3333-333333333333','Write copy','todo','medium','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','2026-12-25'),
 ('77777777-7777-7777-7777-777777777777','22222222-2222-2222-2222-222222222222','44444444-4444-4444-4444-444444444444','Set up CI','done','medium','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','2026-12-01')
ON CONFLICT (id) DO NOTHING;
