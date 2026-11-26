const testProductionErrorHandling = false;

// Server errors are logged to stdout/stderr, which ECS ships to CloudWatch Logs.
export function logError(error: Error, safeErrorMessage?: string) {
  console.error("Error from logError", safeErrorMessage, error);
}

// Logs the full error and returns a safe error message for the client
export function getSafeError(untypedError: any, safeErrorMessage: string) {
  const errorInstance = untypedError instanceof Error
    ? untypedError
    : new Error(String(untypedError) ?? 'Unknown error');

  const safeError = testProductionErrorHandling || process.env.NODE_ENV === 'production'
    ? new Error(safeErrorMessage)
    : errorInstance

  logError(errorInstance, safeErrorMessage);

  return safeError
}
