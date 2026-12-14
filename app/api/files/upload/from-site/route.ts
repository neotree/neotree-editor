import { NextRequest, NextResponse } from "next/server";

import logger from "@/lib/logger";
import { isAuthenticated } from "@/app/actions/is-authenticated";
import { uploadFileFromSite } from "@/app/actions/files";

export async function POST(req: NextRequest) {
	try {
        // Copies a file from another editor into this one: a signed-in user or an API key only.
        const isAuthorised = await isAuthenticated();

        if (!isAuthorised.yes) return NextResponse.json({ data: null, errors: ['Unauthorised'], }, { status: 401, });

        const params: Parameters<typeof uploadFileFromSite>[0] = await req.json();

        const res = await uploadFileFromSite(params);

		return NextResponse.json(res);
	} catch(e: any) {
		logger.error('[POST] /api/files/upload/from-site', e.message);
		return NextResponse.json({ data: null, errors: ['Internal Error'] });
	}
}
