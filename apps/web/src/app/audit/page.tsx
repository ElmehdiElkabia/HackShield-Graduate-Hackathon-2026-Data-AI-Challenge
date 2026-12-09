import { Audit } from "@/features/workspace/admin/audit";
import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
export default function Page() {
  return (
    <Protected permission={pagePermission["/audit"]}>
      <Audit />
    </Protected>
  );
}
