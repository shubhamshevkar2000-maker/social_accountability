-- CivicPulse pilot seed data (docs/03 §1, DB-002 through DB-004)
-- Idempotent: safe to re-run without duplicating rows or failing on conflicts.
-- NOTE: VASHI-PILOT is an approximate development rectangle, NOT an official NMMC boundary (TASK-034).

set search_path = public, extensions;

-- DB-002: Pilot placeholder ward
insert into wards (code, name, city, boundary, is_placeholder)
values (
  'VASHI-PILOT',
  'Vashi (Pilot Placeholder)',
  'Navi Mumbai',
  ST_Multi(ST_MakeEnvelope(72.985, 19.060, 73.015, 19.095, 4326))::geography,
  true
)
on conflict (code) do nothing;

-- DB-003: Pilot departments (verify official NMMC labels in TASK-034)
insert into departments (code, name, is_active)
values
  ('ROADS', 'Roads & Pavements', true),
  ('SWM', 'Solid Waste Management', true),
  ('ELECTRICAL', 'Electrical & Streetlights', true),
  ('WATER_DRAIN', 'Water Supply & Drainage', true),
  ('GARDEN', 'Gardens & Trees', true),
  ('ENCROACHMENT', 'Encroachment Control', true),
  ('GENERAL', 'General Civic Works', true)
on conflict (code) do nothing;

-- DB-004: Category -> department routing rules for VASHI-PILOT (all 10 issue_category values)
insert into department_routing_rules (ward_id, category, department_id)
select w.id, r.category::issue_category, d.id
from (
  values
    ('pothole', 'ROADS'),
    ('garbage', 'SWM'),
    ('streetlight', 'ELECTRICAL'),
    ('exposed_wire', 'ELECTRICAL'),
    ('water_leak', 'WATER_DRAIN'),
    ('drainage', 'WATER_DRAIN'),
    ('open_manhole', 'WATER_DRAIN'),
    ('fallen_tree', 'GARDEN'),
    ('encroachment', 'ENCROACHMENT'),
    ('other', 'GENERAL')
) as r(category, dept_code)
join wards w on w.code = 'VASHI-PILOT'
join departments d on d.code = r.dept_code
on conflict (ward_id, category) do nothing;
