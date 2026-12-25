/** A problem the caller can fix (bad args, not possible now): HTTP 400 with this message. */
export class UserError extends Error {
  override name = 'UserError';
}

export function isUserError(error: unknown): error is UserError {
  return error instanceof UserError;
}
