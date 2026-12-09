import { Explorer } from "@/features/workspace/detail";
import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
export default function Page() {
  return (
    <Protected permission={pagePermission["/claims/[id]/evidence"]}>
      <Explorer />
    </Protected>
  );
}
