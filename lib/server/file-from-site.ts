import axios from "axios";
import queryString from "query-string";
import { validate as isUuid } from "uuid";

import logger from "@/lib/logger";
import { REMOTE_EDITOR_TIMEOUT_MS } from "@/lib/remote-timeout";
import { _saveFile } from "@/databases/mutations/files";
import { _getFileByFileId, _getFullFileByFileId } from "@/databases/queries/files";
import { _getSites } from "@/databases/queries/sites";

export type CopyFileFromSiteResult = {
    data: null | {
        fileURL: string;
        fileId: string;
    };
    errors?: string[];
};

/** A site address without its trailing slashes (a loop, not a regex: no backtracking on a long run of '/'). */
export function withoutTrailingSlashes(url: string) {
    let end = url.length;
    while (end > 0 && url[end - 1] === '/') end--;
    return url.slice(0, end);
}

/** A site address as compared: no scheme (http and https are the same site), no trailing slash, any case. */
function comparableSiteLink(url: string) {
    return withoutTrailingSlashes(`${url || ''}`.trim()).replace(/^https?:\/\//i, '').toLowerCase();
}

/** The address a file has on this editor. */
export function localFileURL(fileId: string, metadata?: unknown) {
    let q = queryString.stringify({ ...(metadata as object || {}) });
    q = !q ? '' : `?${q}`;
    return [process.env.NEXT_PUBLIC_APP_URL, `/files/${fileId}${q}`].join('');
}

/**
 * Copy a file from another editor (one of this editor's sites) into this one, unless it is here already.
 * Returns the file's address ON THIS EDITOR.
 *
 * Server-only and unchecked: callers decide who may do this (the uploadFileFromSite action and its route
 * require a signed-in user or an API key; an import has already checked its own permission). It used to be
 * reached only through an unauthenticated route that the import called over HTTP on its own public address.
 */
export async function copyFileFromSite({ fileId, siteURL }: { fileId: string; siteURL: string; }): Promise<CopyFileFromSiteResult> {
    try {
        if (!fileId) throw new Error('Missing fileId');
        if (!siteURL) throw new Error('Missing siteURL');
        // A file id is a uuid. Checked before it goes into the path of a request that carries the site's API
        // key: anything else ('../', '?', '#') could reach another endpoint of that editor.
        if (!isUuid(fileId)) throw new Error(`Invalid fileId (${fileId})`);

        const fileExists = await _getFileByFileId(fileId);
        if (fileExists.errors) throw new Error(fileExists.errors.join(', '));
        if (fileExists?.data) {
            return { data: { fileId, fileURL: localFileURL(fileId, fileExists.data.metadata), }, };
        }

        // Only ever one of this editor's registered sites, at the address stored for it. The list is loaded
        // without the address asked for, and matched here, so the request's host never comes from the caller.
        const sites = await _getSites();
        if (sites.errors) throw new Error(sites.errors.join(', '));
        const wanted = comparableSiteLink(siteURL);
        const site = sites.data.find(s => comparableSiteLink(s.link) === wanted);
        if (!site) throw new Error(`Site (${siteURL}) was not found!`);

        // Its own client, not the shared lib/axios helper: that one is also handed addresses typed by a user (a
        // site being added is checked before it is saved), and this request must only go to a stored site.
        const client = axios.create({
            baseURL: site.link,
            timeout: REMOTE_EDITOR_TIMEOUT_MS,
            headers: { 'x-api-key': site.apiKey },
        });
        const downloadedFileRes = await client.get<Awaited<ReturnType<typeof _getFullFileByFileId>>>(`/api/files/${encodeURIComponent(fileId)}/download`);
        const downloadedFile = downloadedFileRes.data;

        if (downloadedFile.errors) throw new Error(downloadedFile.errors.join(', '));
        if (!downloadedFile.data) return { errors: ['File not found'], data: null, };

        await _saveFile({
            fileId,
            data: downloadedFile.data.data,
            filename: downloadedFile.data.filename,
            size: downloadedFile.data.size,
            contentType: downloadedFile.data.contentType,
            metadata: { ...(downloadedFile.data.metadata as object) },
        });

        // The copy is here now: point at it. This used to return the other editor's address, so a file copied
        // by an import kept being served from (and depending on) the editor it came from.
        return { data: { fileId, fileURL: localFileURL(fileId, downloadedFile.data.metadata), }, };
    } catch (e: any) {
        logger.error('copyFileFromSite ERROR', e.message);
        return { data: null, errors: [e.message], };
    }
}
