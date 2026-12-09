import Overview from "@/features/workspace/overview";
import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
export default function Page() {
  return (
    <Protected permission={pagePermission["/dashboard"]}>
      <Overview />
    </Protected>
  );
}
