import axios from "axios";

import logger from "@/lib/logger";
import { REMOTE_EDITOR_TIMEOUT_MS } from "@/lib/remote-timeout";
import { _getSiteApiKey } from "@/databases/queries/sites";
import { currentImportSignal } from "@/lib/server/import-cancellation";

export async function getSiteAxiosClient(siteId: string, site?: {
    link: string;
    baseURL: string;
}) {
    let siteLink = site?.link;
    let apiKey = site?.baseURL;

    if (!siteId) throw new Error('AXIOS init error: missing siteId');

    if (!site) {
        const res = await _getSiteApiKey(siteId);

        if (res.errors?.length) throw new Error('AXIOS init error: ' + res.errors.join(', '));

        if (!res.data) throw new Error('AXIOS init error: site not found');

        siteLink = res.data.link;
        apiKey = res.data.apiKey;
    }

    const axiosClient = axios.create({
        baseURL: siteLink,
        timeout: REMOTE_EDITOR_TIMEOUT_MS,
    });
    
    axiosClient.interceptors.request.use(async config => {
        if (config.headers) {
            config.headers['x-api-key'] = apiKey;
        }
        // A request made by an import is aborted when the import is stopped (lib/import-jobs.ts's watchdog),
        // instead of waiting out the request timeout on a source editor that stopped answering.
        const importSignal = currentImportSignal();
        if (importSignal && !config.signal) config.signal = importSignal;
        logger.log(`AXIOS [${config.method}]`, [`${siteLink}/api`, config.url].join(''));
        return config;
    });
    
    axiosClient.interceptors.response.use(
        res => res, 
        e => new Promise((_, reject) => {
            return reject(e);
        }),
    );

    return axiosClient;
}
