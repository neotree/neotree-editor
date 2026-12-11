import assert from "assert";

import { copyFileFromSite, withoutTrailingSlashes } from "../lib/server/file-from-site";

async function main() {
    // trailing slashes go, the rest stays; a long run of '/' is handled in linear time
    assert.equal(withoutTrailingSlashes("https://a.org/"), "https://a.org");
    assert.equal(withoutTrailingSlashes("https://a.org///"), "https://a.org");
    assert.equal(withoutTrailingSlashes("https://a.org"), "https://a.org");
    assert.equal(withoutTrailingSlashes("///"), "");
    const long = "/".repeat(200_000) + "x";
    const started = Date.now();
    assert.equal(withoutTrailingSlashes(long), long);
    assert.equal(withoutTrailingSlashes(long + "/".repeat(200_000)), long);
    assert.ok(Date.now() - started < 200, "linear, not quadratic");

    // a file id that is not a uuid never reaches a request (it would carry the site's API key)
    for (const fileId of ["../../api/users", "x?y=1", "a/b", "abc#", "not-a-uuid"]) {
        const res = await copyFileFromSite({ fileId, siteURL: "https://other.editor" });
        assert.equal(res.data, null);
        assert.match(res.errors?.[0] || "", /Invalid fileId/, fileId);
    }

    console.log("file from site tests passed");
    process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
