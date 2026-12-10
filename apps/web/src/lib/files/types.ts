/** Client-safe shapes for claim evidence files. Storage keys and paths are never included. */
export type StoredFileInfo = {
  id: string;
  name: string;
  kind: "FORM" | "IMAGE" | "PDF" | "AUDIO" | "TEXT";
  /** MIME type verified from the content, not the one the browser sent. */
  mime: string;
  extension: string | null;
  size: number | null;
  sha256: string | null;
  width: number | null;
  height: number | null;
  status: "STORED" | "REMOVED" | "METADATA_ONLY";
  origin: "UPLOAD" | "SAMPLE" | null;
  uploadedBy: string | null;
  uploadedAt: string;
  removedAt: string | null;
  /** Used by at least one analysis run: its bytes are kept for traceability. */
  usedInAnalysis: boolean;
  /** Authorized application URL, or null when no content was ever stored. */
  url: string | null;
  removable: boolean;
};

export type DeclaredAttachment = { name: string; status: "uploaded" | "missing" };

export type ClaimFiles = {
  files: StoredFileInfo[];
  declared: DeclaredAttachment[];
  limits: { maxFiles: number; maxBytes: number; maxTotalBytes: number; used: number; usedBytes: number };
  allowed: { upload: boolean; remove: boolean };
};
