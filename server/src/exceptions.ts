/**
 * What we were doing when an exception was thrown.
 */
export interface ExceptionContext {
    activity: "parsing" | "validating";
    /** URI of the file being processed. */
    uri: string;
    /** Name of the passage being processed, if there was one. */
    passageName?: string;
}

/**
 * Told about an exception that's been contained to one file or passage.
 *
 * If the reporter throws, the exception isn't contained.
 */
export type ExceptionReporter = (
    error: unknown,
    context: ExceptionContext,
) => void;

/**
 * Reporter that doesn't contain exceptions, so callers who don't ask to be
 * told about exceptions (like most tests) don't miss them.
 */
export const rethrowException: ExceptionReporter = (error) => {
    throw error;
};

/**
 * Get an exception's stack, or its text if it doesn't have one.
 */
export function stackOf(error: unknown): string {
    return error instanceof Error
        ? (error.stack ?? String(error))
        : String(error);
}

/**
 * Describe a contained exception for the log.
 *
 * @param error What was thrown.
 * @param context What we were doing when it was thrown.
 * @returns Description, including the stack if there is one.
 */
export function describeException(
    error: unknown,
    { activity, uri, passageName }: ExceptionContext,
): string {
    const where =
        passageName === undefined ? uri : `passage "${passageName}" in ${uri}`;
    return `Exception while ${activity} ${where}: ${stackOf(error)}`;
}
