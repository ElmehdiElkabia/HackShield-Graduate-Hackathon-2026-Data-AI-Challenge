import { ReviewConsole } from "@/features/workspace/claim/review";
import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
export default function Page() {
  return (
    <Protected permission={pagePermission["/review"]}>
      <ReviewConsole mode="human" />
    </Protected>
  );
}
