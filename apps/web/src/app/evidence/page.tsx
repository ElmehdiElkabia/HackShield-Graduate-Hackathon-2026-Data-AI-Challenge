import { EvidenceLibrary } from "@/features/workspace/claim/library";
import { Protected } from "@/components/auth/protected";
import { pagePermission } from "@/lib/auth/permissions";
export default function Page() {
  return (
    <Protected permission={pagePermission["/evidence"]}>
      <EvidenceLibrary />
    </Protected>
  );
}
