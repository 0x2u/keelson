import { handle } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Every method of every path under /api/v1 is answered by the table of lib/api-v1-core.ts: a method it has no route for is a 405 there.
export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
