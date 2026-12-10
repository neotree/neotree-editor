'use server';

import { v4 as uuidv4 } from "uuid";
import { createHash } from "crypto";

import { _saveFile, SaveFileOptions } from "@/databases/mutations/files";
import { _getFiles, _getReferencedFiles } from "@/databases/queries/files";
import logger from "@/lib/logger";
import { parseJSON } from "@/lib/parse-json";
import { parseNumber } from "@/lib/parseNumber";
import { isAllowed } from "./is-allowed";
import { copyFileFromSite, type CopyFileFromSiteResult } from "@/lib/server/file-from-site";
import { extractApkMetadataFromBuffer } from "@/lib/app-updates/apk-metadata";
import { apkSignatureSha256FromBuffer } from "@/lib/app-updates/apk-signature";

export const getFiles: typeof _getFiles = _getFiles;

export const getReferencedFiles: typeof _getReferencedFiles = _getReferencedFiles;

export async function uploadFile(
    formData: FormData,
    opts?: SaveFileOptions,
): Promise<Awaited<ReturnType<typeof _saveFile>>> {
    let response: Awaited<ReturnType<typeof _saveFile>> = { success: false, data: null, };

    try {
        await isAllowed(['upload_files']);

        for (const entry of Array.from(formData.entries())) {
            const [_, value] = entry;
    
            const isFile = typeof value === 'object';
    
            if (isFile) {
                const file = value as File;
                const buffer = Buffer.from(await file.arrayBuffer());

                const fileId = formData.get('fileId')?.toString() || uuidv4();
                const metadata = { ...parseJSON(formData.get('metadata')?.toString() || '{}') };

                const _size = formData.get('size') ? parseNumber(parseJSON(formData.get('size')?.toString()!)) : 0;
                const size = _size || file.size;

                const _filename = formData.get('filename')?.toString() ||  file.name;
                let filename = [fileId, _filename].filter(s => s).join('__');
                const submittedContentType = formData.get('contentType')?.toString() || file.type;

                if (metadata.width || metadata.height) {
                    filename = `${filename}?w=${metadata.width}&h=${metadata.height}`;
                }

                const isApk = submittedContentType === 'application/vnd.android.package-archive'
                    || _filename.toLowerCase().endsWith('.apk');
                const contentType = isApk ? 'application/vnd.android.package-archive' : submittedContentType;

                if (isApk) {
                    try {
                        const checksumSha256 = createHash("sha256").update(buffer).digest("hex");
                        metadata.apkChecksumSha256 = checksumSha256;

                        // Extract package/version metadata straight from the APK, like
                        // Headwind does on direct upload (works without Android build-tools).
                        try {
                            const apkMeta = await extractApkMetadataFromBuffer(buffer);
                            if (apkMeta.packageName) metadata.apkPackageName = apkMeta.packageName;
                            if (apkMeta.versionName) metadata.apkVersionName = apkMeta.versionName;
                            if (apkMeta.versionCode != null) metadata.apkVersionCode = apkMeta.versionCode;
                            if (apkMeta.minSdkVersion != null) metadata.apkMinSdkVersion = apkMeta.minSdkVersion;
                            if (apkMeta.targetSdkVersion != null) metadata.apkTargetSdkVersion = apkMeta.targetSdkVersion;
                            if (apkMeta.compileSdkVersion != null) metadata.apkCompileSdkVersion = apkMeta.compileSdkVersion;
                        } catch {
                            // metadata extraction is best-effort
                        }

                        const signatureSha256 = apkSignatureSha256FromBuffer(buffer);
                        if (signatureSha256) {
                            metadata.apkSignatureSha256 = signatureSha256;
                            metadata.apkSignatureVerifiedAt = new Date().toISOString();
                        }
                    } catch (e) {
                        // ignore checksum/signature errors; upload should still succeed
                    }
                }

                response = await _saveFile(
                    {
                        fileId,
                        data: buffer,
                        filename,
                        size,
                        contentType,
                        metadata,
                    }, 
                    opts
                );
            }
        }
    } catch(e: any) {
        response.success = false;
        response.errors = [e.message];
        logger.error('uploadFile ERROR', e.message);
    } finally {
        return response;
    }
}

export type UploadFileFromSiteResponse = CopyFileFromSiteResult;

export type UploadloadFileFromSiteParams = { 
    siteURL: string; 
    siteApiKey?: string;
    fileId: string; 
};

/** Copy a file from one of this editor's sites. A server action, so it is reachable from outside: checked. */
export async function uploadFileFromSite({
    fileId,
    siteURL,
}: UploadloadFileFromSiteParams): Promise<UploadFileFromSiteResponse> {
    try {
        await isAllowed(['upload_files']);
    } catch (e: any) {
        return { data: null, errors: [e.message], };
    }
    return copyFileFromSite({ fileId, siteURL, });
}
