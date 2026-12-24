import { auth } from "../../../../server/auth.ts";

const handler = (request: Request): Promise<Response> => auth().handler(request);
// PUT, PATCH and DELETE are an organisation's directory's (SCIM).
export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
