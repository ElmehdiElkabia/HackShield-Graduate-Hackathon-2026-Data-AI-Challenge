import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
import { Profile } from "@/features/auth/profile";
export default function Page() {
  return (
    <Protected permission={pagePermission["/profile"]}>
      <Profile />
    </Protected>
  );
}
