// Applies SQL migrations as the owner role and (re)grants the app role its privileges.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const ownerUrl = process.env.OWNER_DATABASE_URL;
const appPassword = process.env.APP_DB_PASSWORD;
if (!ownerUrl || !appPassword) throw new Error("OWNER_DATABASE_URL and APP_DB_PASSWORD are required");

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/db/migrations");
const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();

try {
  await client.query(`create table if not exists schema_migrations (
    name text primary key, applied_at timestamptz not null default now())`);

  // The API's role: can read/write tables but is not the owner, so RLS is enforced.
  await client.query(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'ros_app') then
      create role ros_app login nosuperuser nobypassrls;
    end if; end $$`);
  await client.query(`alter role ros_app with password ${client.escapeLiteral(appPassword)}`);

  const applied = new Set((await client.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name));
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into schema_migrations (name) values ($1)", [file]);
      await client.query("commit");
      console.log(`applied ${file}`);
    } catch (err) {
      await client.query("rollback");
      throw err;
    }
  }

  const db = (await client.query<{ db: string }>("select current_database() as db")).rows[0].db;
  await client.query(`grant connect on database ${client.escapeIdentifier(db)} to ros_app`);
  await client.query(`grant usage on schema public to ros_app`);
  await client.query(`grant select, insert, update, delete on all tables in schema public to ros_app`);
  await client.query(`revoke all on schema_migrations from ros_app`);
  await client.query(`grant usage, select on all sequences in schema public to ros_app`);
  await client.query(`grant execute on function auth_user_by_email(text), auth_outlet_by_code(text, text),
    auth_user_by_pin(uuid, text), auth_touch_login(uuid), public_table_by_token(text), payment_tenant_by_provider_order(text),
    public_restaurant_by_slug(text), public_branding_by_slug(text), tenant_entitlements(uuid),
    desktop_device_activate(text, text, text), desktop_device_by_token(text),
    auth_user_by_staff_code(text), desktop_device_info(text), public_menu_photo(uuid) to ros_app`);
  await client.query("grant usage, select on sequence tenant_no_seq to ros_app");
  console.log("migrations up to date");
} finally {
  await client.end();
}
