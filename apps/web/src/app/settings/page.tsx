import { Settings } from "@/features/workspace/admin/settings";
import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
export default function Page() {
  return (
    <Protected permission={pagePermission["/settings"]}>
      <Settings />
    </Protected>
  );
}
