import { FileReference } from "@/types";
import { isValidUrl, getUploadUrl } from "@/lib/urls";
import { copyFileFromSite, withoutTrailingSlashes } from "@/lib/server/file-from-site";
import type { DiagnosisType, ProblemType, ScreenType, ScriptType, } from "@/databases/queries/scripts";

export function parseFileReferences({
    siteUrl,
    screens = [],
    diagnoses = [],
    problems = [],
    scripts = [],
}: {
    siteUrl?: string;
    screens?: ScreenType[];
    diagnoses?: DiagnosisType[];
    problems?: ProblemType[];
    scripts?: (ScriptType & {
        screens?: ScreenType[];
        diagnoses?: DiagnosisType[];
        problems?: ProblemType[];
    })[];
}) {
    let scriptItems = [
        ...screens,
        ...diagnoses,
        ...problems,
    ];

    scriptItems = [
        ...scriptItems,
        ...scripts.reduce((acc, s) => [
            ...acc,
            ...(s.screens || []),
            ...(s.diagnoses || []),
            ...(s.problems || []),
        ], [] as typeof scriptItems),
    ];

    const fileRefs: Record<string, FileReference> = {};  
    
    const parseFileReference = (f: null | FileReference) => {
        if (f?.fileId && !isValidUrl(f.data)) {
            let data = f.data;
            if (siteUrl) {
                let host = siteUrl || '';
                if (host.substring(host.length - 1, host.length) === '/') host = host.substring(0, host.length - 1);
                if (data[0] === '/') data = data.substring(1, data.length);
                data = [host, data].filter(s => s).join('/');
            }
            data = getUploadUrl(f.data);
            return { ...f, data, };
        }
        return f;
    };

    scriptItems.forEach(s => {
        const file1 = parseFileReference(s.image1);
        const file2 = parseFileReference(s.image2);
        const file3 = parseFileReference(s.image3);
        const file4 = parseFileReference((s as ScreenType).contentTextImage || null)

        if (file1) fileRefs[file1.fileId || file1.data] = file1;
        if (file2) fileRefs[file2.fileId || file2.data] = file2;
        if (file3) fileRefs[file3.fileId || file3.data] = file3;
        if (file4) fileRefs[file4.fileId || file4.data] = file4;
    });

    const files = Object.values(fileRefs);

    return {
        files,

        screens: screens.map(s => ({
            ...s,
            image1: parseFileReference(s.image1),
            image2: parseFileReference(s.image2),
            image3: parseFileReference(s.image3),
            contentTextImage: parseFileReference(s.contentTextImage),
        })),

        diagnoses: diagnoses.map(s => ({
            ...s,
            image1: parseFileReference(s.image1),
            image2: parseFileReference(s.image2),
            image3: parseFileReference(s.image3),
        })),

        problems: problems.map(s => ({
            ...s,
            image1: parseFileReference(s.image1),
            image2: parseFileReference(s.image2),
            image3: parseFileReference(s.image3),
        })),

        scripts: scripts.map(s => {
            const { 
                screens: _screens, 
                diagnoses: _diagnoses, 
                problems: _problems, 
            } = s as typeof s & {
                screens: typeof screens;
                diagnoses: typeof diagnoses;
                problems: typeof diagnoses;
            };

            return {
                ...s,

                screens: _screens.map(s => ({
                    ...s,
                    image1: parseFileReference(s.image1),
                    image2: parseFileReference(s.image2),
                    image3: parseFileReference(s.image3),
                    contentTextImage: parseFileReference(s.contentTextImage),
                })),

                diagnoses: _diagnoses.map(s => ({
                    ...s,
                    image1: parseFileReference(s.image1),
                    image2: parseFileReference(s.image2),
                    image3: parseFileReference(s.image3),
                })),

                problems: _problems.map(s => ({
                    ...s,
                    image1: parseFileReference(s.image1),
                    image2: parseFileReference(s.image2),
                    image3: parseFileReference(s.image3),
                })),
            };
        }),
    };
}

export async function uploadReferencedFileIfMissing(file: FileReference) {
    const ownSiteUrl = withoutTrailingSlashes(`${process.env.NEXT_PUBLIC_APP_URL || ''}`);
    const fileSiteURL = file.data.split('/').filter((_, i) => i < 3).join('/');

    let _errors: string[] = [];
    let uploaded = false;

    if ((fileSiteURL !== ownSiteUrl) && isValidUrl(fileSiteURL) && file.fileId) {
        // Copied into this editor, here. This used to be an unauthenticated HTTP call to this editor's own public
        // address (one round trip through the proxy per image, and broken whenever that address was not reachable
        // from the server itself). Only from one of this editor's registered sites (see copyFileFromSite).
        const res = await copyFileFromSite({ siteURL: fileSiteURL, fileId: file.fileId, });

        if (res.errors?.length) _errors = res.errors;

        if (res.data) {
            file.data = res.data.fileURL;
            uploaded = true;
        }
    }
    return { file, uploaded, errors: _errors };
};
