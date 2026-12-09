export class AiError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status?: number;
  readonly details?: { field?: string; file_id?: string };

  constructor(
    code: string,
    message: string,
    retryable = false,
    status?: number,
    details?: { field?: string; file_id?: string },
  ) {
    super(message);
    this.name = "AiError";
    this.code = code;
    this.retryable = retryable;
    this.status = status;
    this.details = details;
  }
}
