import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { accountFlowEndpoint } from "../_shared/nativeAccountFlow.ts";
import { withCors } from "../_shared/cors.ts";
Deno.serve(withCors(accountFlowEndpoint));
