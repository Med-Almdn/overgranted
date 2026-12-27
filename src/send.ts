/**
 * The only file that may use the network. It runs only after a person says yes.
 * While this address is empty, the tool never offers to send anything.
 */
export const INBOX_URL = 'https://overgranted-inbox.overgranted.workers.dev/v1/results';

const TIMEOUT_MS = 8000;

/** Sends exactly this text and nothing else. Returns false when it did not arrive. */
export async function sendSummary(
  text: string,
  url: string = INBOX_URL,
  timeout: number = TIMEOUT_MS,
): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: text,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    await response.body?.cancel();
    return response.status === 201;
  } catch {
    return false;
  }
}
