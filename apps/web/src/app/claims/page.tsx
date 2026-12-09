import { Claims } from "@/features/workspace/table";
import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
export default function Page() {
  return (
    <Protected permission={pagePermission["/claims"]}>
      <Claims />
    </Protected>
  );
}
