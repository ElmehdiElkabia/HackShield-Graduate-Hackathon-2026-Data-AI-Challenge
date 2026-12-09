import { Evaluation } from "@/features/workspace/admin/evaluation";
import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
export default function Page() {
  return (
    <Protected permission={pagePermission["/evaluation"]}>
      <Evaluation />
    </Protected>
  );
}
