import type { SupabaseClient } from "npm:@supabase/supabase-js@2.112.3";
import { decodeJwtClaims, isUuid } from "./securityPrimitives.ts";

export interface GatewayAuthorizationInput {
  adminClient: SupabaseClient;
  accessToken: string;
  expectedUserId: string;
  loginMethod: "public_registration";
  identifierHash: string;
  ipHash: string;
}

export interface GatewayAuthorizationResult {
  authorized: boolean;
}

/** Session-id parsing only; the signed token must be verified by the caller. */
export function getSessionIdFromAccessToken(accessToken: string): string | null {
  const sessionId = decodeJwtClaims(accessToken)?.session_id;
  return isUuid(sessionId) ? sessionId : null;
}

function hasPasswordAmr(amr: unknown): boolean {
  if (!Array.isArray(amr)) return false;
  return amr.some((item: any) => item?.method === "password");
}

export async function authorizeGatewaySession(
  input: GatewayAuthorizationInput,
): Promise<GatewayAuthorizationResult> {
  const { adminClient, accessToken, expectedUserId, loginMethod, identifierHash, ipHash } = input;

  const jwtPayload = decodeJwtClaims(accessToken);
  if (!jwtPayload || !isUuid(expectedUserId)) return { authorized: false };

  // Validate the signed token with the issuer before using claims for any
  // authorization decision. Bind the resulting caller and claimed session.
  const { data: userData, error: userErr } = await adminClient.auth.getUser(accessToken);
  if (userErr || !userData?.user || userData.user.id !== expectedUserId ||
      jwtPayload.sub !== expectedUserId) {
    return { authorized: false };
  }

  const sessionId = jwtPayload.session_id;
  if (!isUuid(sessionId) || !hasPasswordAmr(jwtPayload.amr)) return { authorized: false };

  const { data: authData, error: authErr } = await adminClient.rpc(
    "authorize_password_gateway_session_v1",
    {
      p_session_id: sessionId,
      p_user_id: expectedUserId,
      p_login_method: loginMethod,
      p_identifier_hash: identifierHash,
      p_ip_hash: ipHash,
    },
  );

  if (authErr || !authData) return { authorized: false };

  const authRow = Array.isArray(authData) ? authData[0] : authData;
  if (!authRow || authRow.authorized !== true) return { authorized: false };

  return { authorized: true };
}

export async function revokeLocalSession(accessToken: string): Promise<void> {
  try {
    const url = `${Deno.env.get("SUPABASE_URL")}/auth/v1/logout?scope=local`;
    await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "apikey": Deno.env.get("SUPABASE_ANON_KEY")!,
        "Content-Type": "application/json",
      },
    });
  } catch {
    // Suppress — session will be unusable once gate is enabled
  }
}
