import { NextResponse } from "next/server";

import logger from "@/lib/logger";
import { isAuthenticated } from "@/app/actions/is-authenticated";
import { _getScreens } from "@/databases/queries/scripts";
import { _getEditorInfo } from "@/databases/queries/editor-info";
import { buildDataContract } from "@/lib/data-contract";

/** The published data contract, for the mobile app and data pipeline tests. */
export async function GET() {
    try {
        const auth = await isAuthenticated();
        if (!auth.yes) return NextResponse.json({ errors: ["Unauthorised"] }, { status: 401 });

        const [screens, info] = await Promise.all([_getScreens({ returnDraftsIfExist: false }), _getEditorInfo()]);
        if (screens.errors?.length) throw new Error(screens.errors.join(", "));

        return NextResponse.json({
            dataVersion: info.data?.dataVersion ?? null,
            contract: buildDataContract(screens.data),
        });
    } catch (e: any) {
        logger.error("[GET] /api/data-contract", e.message);
        return NextResponse.json({ errors: ["Internal Error"] }, { status: 500 });
    }
}
