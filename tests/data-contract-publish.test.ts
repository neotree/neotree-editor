import assert from "assert";

import { isDataContractPublishDetails } from "../lib/publish-data";

// The publish dialog only opens for a well-formed data-contract stop.
assert.strictEqual(isDataContractPublishDetails({ dataContract: { breaking: [], rules: [], scriptTitles: {} } }), true);
assert.strictEqual(isDataContractPublishDetails({ dataContract: { breaking: [] } }), false);
assert.strictEqual(isDataContractPublishDetails({ confidentialDowngrades: [] }), false);
assert.strictEqual(isDataContractPublishDetails(null), false);

console.log("data-contract-publish tests passed");
