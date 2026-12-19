import type { ErrorEvent } from "./types";

/** Plain meanings for common AWS and Lambda errors. Anything else gets none. */
const MEANINGS: Record<string, string> = {
  ConditionalCheckFailedException: "DynamoDB refused a write because its condition wasn't met. Often the item already exists, or something else changed it first.",
  TransactionCanceledException: "DynamoDB cancelled a whole transaction because at least one part of it failed. The message usually lists a reason for each part.",
  ProvisionedThroughputExceededException: "The table or stream got more traffic than its capacity allows.",
  ThrottlingException: "AWS turned the call away because too many were made in a short time.",
  AccessDeniedException: "The role or user making the call doesn't have permission for it.",
  ResourceNotFoundException: "The AWS resource doesn't exist in this account and region, or its name is wrong.",
  ValidationException: "AWS rejected the request because something in it is missing or has the wrong format.",
  ExpiredTokenException: "The AWS credentials used for the call have expired.",
  NoSuchKey: "The S3 object doesn't exist. It may have been deleted, or the key is wrong.",
  NoSuchBucket: "The S3 bucket doesn't exist, or its name is wrong.",
  EndpointConnectionError: "The code couldn't connect to the service. A function in a VPC needs a route to it.",
  "Task timed out": "The function was still working when it reached its time limit, so Lambda stopped it.",
  "Runtime.ImportModuleError": "Lambda couldn't load the code. A dependency may be missing from the package.",
  "Runtime.HandlerNotFound": "Lambda couldn't find the handler named in the function's settings.",
  "Runtime.OutOfMemory": "The function ran out of memory, so Lambda stopped it.",
};
const SAME: Record<string, string> = {
  AccessDenied: "AccessDeniedException",
  UnauthorizedOperation: "AccessDeniedException",
  Throttling: "ThrottlingException",
  TooManyRequestsException: "ThrottlingException",
  RequestLimitExceeded: "ThrottlingException",
  ExpiredToken: "ExpiredTokenException",
  ValidationError: "ValidationException",
};

export function meaning({ errorType, raw }: Pick<ErrorEvent, "errorType" | "raw">): string | null {
  // Python's AWS library puts the code in brackets, whatever the exception is called.
  const code = /An error occurred \((\w+)\)/.exec(raw)?.[1];
  if (code) return MEANINGS[SAME[code] ?? code] ?? null;
  if (!errorType) return null;
  // "ValidationError" on its own is usually the app's own, not AWS's.
  return MEANINGS[errorType] ?? MEANINGS[errorType.split(".").at(-1)!] ?? null;
}
