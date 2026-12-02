// Restaurant staff: owners manage everyone, managers manage floor/kitchen staff in their outlets.
import { Router } from "express";
import { z } from "zod";
import { MANAGEABLE_ROLES, STAFF_ROLES, TENANT_ROLES, type TenantRole } from "@ros/shared";
import { withContext, type Tx } from "../db.ts";
import { requireAuth, requirePermission, requireTenantUser, type AuthContext } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { checkLimit } from "../lib/entitlements.ts";
import { nextWaiterCode } from "../lib/ids.ts";
import { badRequest, forbidden, notFound } from "../lib/http.ts";
import { hashPassword, pinLookup } from "../lib/security.ts";

export const usersRouter = Router();
usersRouter.use(requireAuth, requireTenantUser);

const USER_COLUMNS = `u.id, u.name, u.email, u.phone, u.role, u.staff_code, u.is_active, u.last_login_at, u.created_at,
  (u.pin_lookup is not null) as has_pin,
  coalesce((select array_agg(uo.outlet_id) from user_outlets uo where uo.user_id = u.id), '{}') as outlet_ids`;

usersRouter.get("/", requirePermission("users.view"), async (req, res) => {
  const auth = req.auth!;
  const users = await withContext(auth.db, async (tx) => {
    if (auth.role === "owner") {
      return (await tx.query(`select ${USER_COLUMNS} from users u where u.counter_outlet_id is null and kitchen_outlet_id is null order by u.role, u.name`)).rows;
    }
    // Managers see themselves and anyone assigned to one of their outlets.
    return (await tx.query(
      `select ${USER_COLUMNS} from users u
        where u.counter_outlet_id is null and kitchen_outlet_id is null and (u.id = $1 or exists (select 1 from user_outlets uo where uo.user_id = u.id and uo.outlet_id = any($2::uuid[])))
        order by u.role, u.name`,
      [auth.id, auth.outletIds],
    )).rows;
  });
  res.json({ users });
});

const pin = z.string().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits");

const createSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    role: z.enum(TENANT_ROLES),
    email: z.string().trim().email().optional(),
    phone: z.string().trim().max(20).optional(),
    password: z.string().min(8).max(200).optional(),
    pin: pin.optional(),
    outletIds: z.array(z.string().uuid()).default([]),
  })
  .superRefine((v, ctx) => {
    const isStaff = (STAFF_ROLES as readonly string[]).includes(v.role);
    if (!isStaff && (!v.email || !v.password)) {
      ctx.addIssue({ code: "custom", message: "Owners and managers need an email and password", path: ["email"] });
    }
    if (isStaff && !v.pin && !(v.email && v.password)) {
      ctx.addIssue({ code: "custom", message: "Staff need a PIN (or an email and password)", path: ["pin"] });
    }
    if (v.role !== "owner" && v.outletIds.length === 0) {
      ctx.addIssue({ code: "custom", message: "Assign at least one outlet", path: ["outletIds"] });
    }
    // A Waiter ID encodes one outlet (881001 = restaurant 88, outlet 1), so a waiter works at exactly one.
    if (v.role === "waiter" && new Set(v.outletIds).size > 1) {
      ctx.addIssue({ code: "custom", message: "A waiter works at one outlet", path: ["outletIds"] });
    }
    if (v.role === "waiter" && !v.pin) {
      ctx.addIssue({ code: "custom", message: "Waiters need a PIN to sign in to the waiter app", path: ["pin"] });
    }
  });

function assertCanManageRole(auth: AuthContext, role: TenantRole) {
  if (!MANAGEABLE_ROLES[auth.role].includes(role)) throw forbidden(`You cannot manage ${role} accounts`);
}

function assertOutletsAllowed(auth: AuthContext, outletIds: string[]) {
  const bad = outletIds.filter((id) => !auth.outletIds.includes(id));
  if (bad.length) throw forbidden("You can only assign outlets you manage");
}

async function setOutlets(tx: Tx, tenantId: string, userId: string, outletIds: string[]) {
  await tx.query("delete from user_outlets where user_id = $1", [userId]);
  if (outletIds.length) {
    await tx.query(
      `insert into user_outlets (tenant_id, user_id, outlet_id) select $1, $2, unnest($3::uuid[])`,
      [tenantId, userId, outletIds],
    );
  }
}

usersRouter.post("/", requirePermission("users.manage"), async (req, res) => {
  const input = createSchema.parse(req.body);
  const auth = req.auth!;
  assertCanManageRole(auth, input.role);
  const outletIds = input.role === "owner" ? [] : [...new Set(input.outletIds)];
  assertOutletsAllowed(auth, outletIds);
  const passwordHash = input.password ? await hashPassword(input.password) : null;

  const user = await withContext(auth.db, async (tx) => {
    await checkLimit(tx, auth.entitlements, "max_staff", auth.tenantId!, "select count(*) as n from users where is_active and counter_outlet_id is null and kitchen_outlet_id is null", []);
    // Waiters get a Waiter ID for the phone app: restaurant no + outlet no + 3-digit serial.
    const staffCode = input.role === "waiter" ? await nextWaiterCode(tx, outletIds[0]) : null;
    const created = (await tx.query(
      `insert into users (tenant_id, name, email, phone, password_hash, pin_lookup, role, staff_code)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [auth.tenantId, input.name, input.email ?? null, input.phone ?? null, passwordHash,
        input.pin ? pinLookup(auth.tenantId!, input.pin) : null, input.role, staffCode],
    )).rows[0];
    await setOutlets(tx, auth.tenantId!, created.id, outletIds);
    await audit(tx, req, { action: "user.create", entity: "user", entityId: created.id, meta: { role: input.role, outletIds } });
    return (await tx.query(`select ${USER_COLUMNS} from users u where u.id = $1`, [created.id])).rows[0];
  });
  res.status(201).json({ user });
});

const updateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(20).optional(),
  role: z.enum(TENANT_ROLES).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(8).max(200).optional(),
  pin: pin.optional(),
  outletIds: z.array(z.string().uuid()).optional(),
});

usersRouter.patch("/:id", requirePermission("users.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = updateSchema.parse(req.body);
  const auth = req.auth!;
  if (id === auth.id && (input.isActive === false || input.role)) {
    throw badRequest("You cannot deactivate yourself or change your own role");
  }
  const passwordHash = input.password ? await hashPassword(input.password) : null;

  const user = await withContext(auth.db, async (tx) => {
    const target = (await tx.query(`select ${USER_COLUMNS} from users u where u.id = $1`, [id])).rows[0];
    if (!target) throw notFound("User not found");
    assertCanManageRole(auth, target.role);
    if (input.role) assertCanManageRole(auth, input.role);
    if (auth.role !== "owner" && !target.outlet_ids.some((o: string) => auth.outletIds.includes(o))) {
      throw forbidden("This person does not work at your outlets");
    }
    if (input.isActive === true && !target.is_active) {
      await checkLimit(tx, auth.entitlements, "max_staff", auth.tenantId!, "select count(*) as n from users where is_active and counter_outlet_id is null and kitchen_outlet_id is null", []);
    }

    await tx.query(
      `update users set name = coalesce($2, name), phone = coalesce($3, phone), role = coalesce($4, role),
              is_active = coalesce($5, is_active), password_hash = coalesce($6, password_hash),
              pin_lookup = coalesce($7, pin_lookup)
        where id = $1`,
      [id, input.name ?? null, input.phone ?? null, input.role ?? null, input.isActive ?? null, passwordHash,
        input.pin ? pinLookup(auth.tenantId!, input.pin) : null],
    );
    if (input.outletIds) {
      const next = [...new Set(input.outletIds)];
      assertOutletsAllowed(auth, next);
      // A manager may only change assignments inside their own outlets; keep the rest untouched.
      const kept = auth.role === "owner" ? [] : target.outlet_ids.filter((o: string) => !auth.outletIds.includes(o));
      await setOutlets(tx, auth.tenantId!, id, [...new Set([...kept, ...next])]);
    }
    // Keep the Waiter ID in step with the role and outlet: a waiter who moves outlet gets that outlet's next ID.
    const now = (await tx.query(`select ${USER_COLUMNS} from users u where u.id = $1`, [id])).rows[0];
    if (now.role === "waiter") {
      if (now.outlet_ids.length !== 1) throw badRequest("A waiter works at one outlet");
      const prefix = (await tx.query(
        "select t.tenant_no::text || o.outlet_no::text as p from outlets o join tenants t on t.id = o.tenant_id where o.id = $1",
        [now.outlet_ids[0]],
      )).rows[0].p;
      if (!now.staff_code || !now.staff_code.startsWith(prefix) || now.staff_code.length !== prefix.length + 3) {
        await tx.query("update users set staff_code = $2 where id = $1", [id, await nextWaiterCode(tx, now.outlet_ids[0])]);
      }
    } else if (now.staff_code) {
      await tx.query("update users set staff_code = null where id = $1 and counter_outlet_id is null and kitchen_outlet_id is null", [id]);
    }
    const { password: _p, pin: _pin, ...logged } = input;
    await audit(tx, req, {
      action: "user.update", entity: "user", entityId: id,
      meta: { ...logged, passwordChanged: !!input.password, pinChanged: !!input.pin },
    });
    return (await tx.query(`select ${USER_COLUMNS} from users u where u.id = $1`, [id])).rows[0];
  });
  res.json({ user });
});
