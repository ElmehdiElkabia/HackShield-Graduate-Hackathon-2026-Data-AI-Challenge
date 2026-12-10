-- Single application role (ADMIN). Non-destructive: every user row, and every claim, review,
-- annotation and audit record that references it, is kept. Accounts with a retired role keep
-- their identity, lose sign-in access and have their sessions revoked. Nobody is promoted.

ALTER TABLE "User" ADD COLUMN "retiredRole" TEXT;

UPDATE "User"
SET "retiredRole" = "role"::text,
    "active" = false,
    "sessionVersion" = "sessionVersion" + 1
WHERE "role" <> 'ADMIN';

INSERT INTO "AuditLog" ("id", "actorId", "action", "metadata", "createdAt")
SELECT gen_random_uuid(), NULL, 'user.role_retired',
       jsonb_build_object('target_user_id', "id", 'from_role', "retiredRole", 'source', 'migration', 'outcome', 'success'),
       CURRENT_TIMESTAMP
FROM "User" WHERE "retiredRole" IS NOT NULL;

ALTER TABLE "User" ALTER COLUMN "role" DROP NOT NULL;
UPDATE "User" SET "role" = NULL WHERE "retiredRole" IS NOT NULL;

-- Shrink the enum only now that no row references the removed values.
CREATE TYPE "UserRole_new" AS ENUM ('ADMIN');
ALTER TABLE "User" ALTER COLUMN "role" TYPE "UserRole_new" USING ("role"::text::"UserRole_new");
DROP TYPE "UserRole";
ALTER TYPE "UserRole_new" RENAME TO "UserRole";

-- An account without a role can never be active (and therefore never sign in).
ALTER TABLE "User" ADD CONSTRAINT "User_role_active_check" CHECK ("role" IS NOT NULL OR "active" = false);
