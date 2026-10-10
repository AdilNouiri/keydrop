export const REQUEST_TIMEOUT_MS = 30_000;

/** The body parsed as JSON, or undefined when it is not JSON. */
export async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // The parser's message quotes the body, and a body can echo the key that was sent.
    return undefined;
  }
}
