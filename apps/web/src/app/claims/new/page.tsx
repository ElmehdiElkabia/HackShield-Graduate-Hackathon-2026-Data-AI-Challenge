import Wizard from "@/features/workspace/wizard";
import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
export default function Page() {
  return (
    <Protected permission={pagePermission["/claims/new"]}>
      <Wizard />
    </Protected>
  );
}
