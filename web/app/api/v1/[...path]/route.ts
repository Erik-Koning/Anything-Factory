// The API's one address (server/api-v1.ts): /api/v1/openapi.json describes it.
import { handleApi } from "../../../../server/api-v1.ts";

export const dynamic = "force-dynamic";

const handle = async (request: Request, { params }: { params: Promise<{ path: string[] }> }): Promise<Response> => handleApi(request, (await params).path);
export { handle as DELETE, handle as GET, handle as PATCH, handle as POST, handle as PUT };
