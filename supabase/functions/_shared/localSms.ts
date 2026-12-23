// Fixed in-process handler only. Forward the original authorization and body.
// No database gateway, loopback listener or arbitrary destination is involved.
export function dispatchLocalSms(
  handler: (request: Request) => Promise<Response>,
  init: RequestInit,
): Promise<Response> {
  const request = new Request("https://internal.invalid/sms", init);
  request.signal.throwIfAborted();
  return handler(request);
}
