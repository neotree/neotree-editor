import assert from "assert";

import { buildDataContract, diffDataContracts, screensAfterPublish } from "../lib/data-contract";
import { isDataContractPublishDetails } from "../lib/publish-data";

// The publish dialog only opens for a well-formed data-contract stop.
assert.strictEqual(isDataContractPublishDetails({ dataContract: { breaking: [], rules: [], scriptTitles: {} } }), true);
assert.strictEqual(isDataContractPublishDetails({ dataContract: { breaking: [] } }), false);
assert.strictEqual(isDataContractPublishDetails({ confidentialDowngrades: [] }), false);
assert.strictEqual(isDataContractPublishDetails(null), false);

console.log("data-contract-publish tests passed");

// What a publish sends: the published screens, less the deletions, with the publisher's drafts in their place.
const screen = (screenId: string, scriptId: string, key: string, items = ["Y", "N"]) => ({
    screenId,
    scriptId,
    type: "single_select",
    key,
    items: items.map((id) => ({ id })),
});
const published = [screen("a", "s1", "FetalHeart"), screen("b", "s1", "Referred"), screen("c", "s2", "Outcome")];
const none = { scriptIds: [], screenIds: [] };

// A deleted screen is a removed key.
const afterDelete = screensAfterPublish(published, [], { scriptIds: [], screenIds: ["a"] });
assert.deepStrictEqual(
    afterDelete.map((s) => s.screenId),
    ["b", "c"],
);
assert.deepStrictEqual(diffDataContracts(buildDataContract(published), buildDataContract(afterDelete)).breaking, [
    { scriptId: "s1", key: "FetalHeart", kind: "key_removed" },
]);

// A deleted script is a removed script.
assert.deepStrictEqual(
    screensAfterPublish(published, [], { scriptIds: ["s1"], screenIds: [] }).map((s) => s.screenId),
    ["c"],
);

// A draft replaces its published screen; drafts left out (another user's) change nothing.
const draft = screen("b", "s1", "Referred", ["Y"]);
assert.deepStrictEqual(
    screensAfterPublish(published, [draft], none).map((s) => [s.screenId, s.items.length]),
    [
        ["a", 2],
        ["c", 2],
        ["b", 1],
    ],
);
assert.deepStrictEqual(screensAfterPublish(published, [], none), published);
console.log("data-contract-publish scope tests passed");
