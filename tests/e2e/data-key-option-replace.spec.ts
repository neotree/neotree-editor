import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

import { signIn } from './auth';

/**
 * Unlink and Replace of a parent data key's options (NEOAPP-1624): Unlink removes an option
 * without asking for a replacement; Replace offers any same-type key from the whole library.
 * Both apply to the questions of the scripts where the parent lists the option.
 */

test.describe.configure({ mode: 'serial' });

type Scenario = {
    parentId: string;
    parentUniqueKey: string;
    screenId: string;
    replaced: { uniqueKey: string; name: string; };
    unlinked: { uniqueKey: string; name: string; };
    replacement: { uniqueKey: string; name: string; };
};

/** A parent with a screen that lists two of its options, and a library key of their type that is not an option yet. */
async function findScenario(): Promise<Scenario> {
    const sql = postgres(process.env.E2E_DATABASE_URL!, { max: 1 });
    // A key's options as a JSON array, however they are stored (an array, or that array encoded in a
    // string, which is how most saved keys hold them). `alias` is a table alias written in this file.
    const OPTIONS = (alias: 'dk' | 'k') => sql.unsafe(
        `(case jsonb_typeof(${alias}.options) when 'array' then ${alias}.options when 'string' then (${alias}.options #>> '{}')::jsonb else '[]'::jsonb end)`,
    );
    try {
        const [row] = await sql`
            with parents as (
                -- the editor stores options either as a JSON array or as that array encoded in a string
                select dk.uuid, dk.unique_key, ${OPTIONS('dk')} as options
                from nt_data_keys dk
                where dk.deleted_at is null
                  and jsonb_array_length(${OPTIONS('dk')}) >= 3
                  and not exists (select 1 from nt_data_keys_drafts d where d.unique_key = dk.unique_key)
            ),
            owned as (
                select p.uuid, p.unique_key, s.screen_id, i->>'keyId' as option_key
                from parents p
                join nt_screens s on s.key_id = p.unique_key and s.deleted_at is null
                join lateral jsonb_array_elements(case when jsonb_typeof(s.items) = 'array' then s.items else '[]'::jsonb end) i on true
                where p.options ? (i->>'keyId')
                  and not exists (select 1 from nt_screens_drafts d where d.script_id = s.script_id)
            ),
            options as (
                select o.*, k.name, k.data_type
                from owned o join nt_data_keys k on k.unique_key = o.option_key
                where k.deleted_at is null and length(k.name) >= 3
                  and ${OPTIONS('k')} = '[]'::jsonb
                  and (select count(*) from nt_data_keys n where n.name = k.name and n.deleted_at is null) = 1
            )
            select a.uuid as parent_id, a.unique_key as parent_unique_key, a.screen_id,
                   a.option_key as replaced_key, a.name as replaced_name,
                   b.option_key as unlinked_key, b.name as unlinked_name,
                   r.unique_key as replacement_key, r.name as replacement_name
            from options a
            join options b on b.screen_id = a.screen_id and b.option_key <> a.option_key and b.data_type = a.data_type
            join lateral (
                select k.unique_key, k.name from nt_data_keys k
                where k.deleted_at is null and k.data_type = a.data_type and length(k.name) >= 4
                  and not (select p.options from parents p where p.unique_key = a.unique_key) ? k.unique_key
                  and k.unique_key <> a.unique_key
                  and ${OPTIONS('k')} = '[]'::jsonb
                  and (select count(*) from nt_data_keys n where n.name = k.name and n.deleted_at is null) = 1
                order by k.name limit 1
            ) r on true
            order by a.unique_key, a.screen_id
            limit 1
        `;
        if (!row) throw new Error('No parent data key with a screen listing two of its options was found.');
        return {
            parentId: row.parent_id,
            parentUniqueKey: row.parent_unique_key,
            screenId: row.screen_id,
            replaced: { uniqueKey: row.replaced_key, name: row.replaced_name },
            unlinked: { uniqueKey: row.unlinked_key, name: row.unlinked_name },
            replacement: { uniqueKey: row.replacement_key, name: row.replacement_name },
        };
    } finally {
        await sql.end();
    }
}

let scenario: Scenario;

test.beforeAll(async () => {
    scenario = await findScenario();
});

test.beforeEach(async ({ page }) => {
    await signIn(page);
});

function optionRow(page: Page, name: string) {
    return page.getByRole('row').filter({ has: page.getByRole('cell', { name, exact: true }) });
}

async function openRowAction(page: Page, name: string, action: 'Replace' | 'Unlink') {
    const row = optionRow(page, name);
    await expect(row).toHaveCount(1);
    await row.getByRole('button').last().click();
    await page.getByRole('menuitem', { name: new RegExp(`^${action}`) }).click();
}

async function replaceOption(page: Page, from: string, to: string) {
    await openRowAction(page, from, 'Replace');
    const dialog = page.getByRole('dialog', { name: `Replace “${from}”` });
    await expect(dialog).toBeVisible();
    // where the option is used through this parent
    await expect(dialog.getByText(/script(s)?$/).first()).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Replace', exact: true })).toBeDisabled();

    await dialog.getByRole('button', { name: 'Select the replacement data key' }).click();
    await page.getByPlaceholder('Search data keys').fill(to);
    // each option shows its type, key and label; pick the one whose key is exactly `to`
    await page.getByRole('button').filter({ has: page.getByText(to, { exact: true }) }).first().click();

    await expect(dialog.getByText(`replaced by ${to} in`).first()).toBeVisible();
    await dialog.getByRole('button', { name: 'Replace', exact: true }).click();
    await expect(dialog).toBeHidden();
}

test('replace an option with a library key and unlink another, then save', async ({ page }) => {
    const { parentId, replaced, unlinked, replacement } = scenario;
    await page.goto(`/data-keys/edit/${parentId}`);
    await expect(optionRow(page, replaced.name)).toHaveCount(1);

    // Replace offers keys that are not options yet; the replacement takes the option's row.
    await replaceOption(page, replaced.name, replacement.name);
    const pending = page.getByText(/^Pending option changes \(\d+\)$/);
    await expect(pending).toHaveText('Pending option changes (1)');
    await expect(page.getByText(`replaced by ${replacement.name}`, { exact: false }).first()).toBeVisible();
    await expect(optionRow(page, replacement.name)).toHaveCount(1);
    await expect(optionRow(page, replaced.name)).toHaveCount(0);

    // Undo puts the option back and takes the library key out again.
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(pending).toBeHidden();
    await expect(optionRow(page, replaced.name)).toHaveCount(1);
    await expect(optionRow(page, replacement.name)).toHaveCount(0);

    await replaceOption(page, replaced.name, replacement.name);

    // Unlink no longer asks for a replacement.
    await openRowAction(page, unlinked.name, 'Unlink');
    const unlinkDialog = page.getByRole('dialog', { name: `Unlink “${unlinked.name}”` });
    await expect(unlinkDialog).toBeVisible();
    await expect(unlinkDialog.getByRole('button', { name: 'Select the replacement data key' })).toHaveCount(0);
    await unlinkDialog.getByRole('button', { name: 'Unlink', exact: true }).click();
    await expect(pending).toHaveText('Pending option changes (2)');
    await expect(page.getByText('unlinked and removed from linked questions', { exact: false })).toBeVisible();

    // Saving shows the exact script changes first.
    await page.getByRole('button', { name: 'Save', exact: true }).last().click();
    const review = page.getByRole('dialog', { name: 'Review changes before saving' });
    await expect(review).toBeVisible();
    await expect(review.getByText(/Unlinking an option and replacing an option/)).toBeVisible();
    const confirm = review.getByRole('button', { name: 'Save', exact: true });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByText('Option changes saved as drafts', { exact: false })).toBeVisible();
    await expect(page.getByText('Data key saved!')).toBeVisible();
    await page.getByRole('button', { name: 'Ok', exact: true }).click();

    await expect(optionRow(page, replacement.name)).toHaveCount(1);
    await expect(optionRow(page, replaced.name)).toHaveCount(0);
    await expect(optionRow(page, unlinked.name)).toHaveCount(0);
});

test('the screen the parent owns follows: replaced in place, unlinked option removed', async () => {
    const { screenId, replaced, unlinked, replacement } = scenario;
    const sql = postgres(process.env.E2E_DATABASE_URL!, { max: 1 });
    try {
        const [published] = await sql`select items from nt_screens where screen_id = ${screenId}`;
        const [draft] = await sql`select data from nt_screens_drafts where screen_id = ${screenId}`;
        expect(draft, 'the screen has a draft').toBeTruthy();
        const before: string[] = published.items.map((item: any) => item.keyId);
        const after: string[] = draft.data.items.map((item: any) => item.keyId);
        const expected = before
            .filter((key) => key !== unlinked.uniqueKey)
            .map((key) => (key === replaced.uniqueKey ? replacement.uniqueKey : key));
        expect(after).toEqual(expected);
    } finally {
        await sql.end();
    }
});
