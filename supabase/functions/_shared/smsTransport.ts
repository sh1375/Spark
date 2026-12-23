export function secureEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function smsFetch(url: string, init: RequestInit): Promise<Response> {
  if (!secureEndpoint(url)) throw new Error("SMS_HTTPS_REQUIRED");
  return fetch(url, { ...init, redirect: "error" });
}
