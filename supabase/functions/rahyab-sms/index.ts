import { withCors } from "../_shared/cors.ts";
import { handleRahyab } from "./handler.ts";

Deno.serve(withCors(handleRahyab));
