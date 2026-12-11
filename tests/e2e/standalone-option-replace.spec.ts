import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

import { signIn } from './auth';

/**
 * Replace and Delete of a standalone option key (NEOAPP-1625): an option key no parent links.
 * Both list every script and occurrence first. Replace swaps the key everywhere and keeps it
 * in the library; Delete warns that it is removed from every occurrence.
 */

test.describe.configure({ mode: 'serial' });

type Scenario = {
    target: { uuid: string; uniqueKey: string; name: string; label: string; };
    replacement: { uuid: string; uniqueKey: string; name: string; };
    scriptIds: string[];
};

async function findScenario(): Promise<Scenario> {
    const sql = postgres(process.env.E2E_DATABASE_URL!, { max: 1 });
    const OPTIONS = sql.unsafe(
        `(case jsonb_typeof(dk.options) when 'array' then dk.options when 'string' then (dk.options #>> '{}')::jsonb else '[]'::jsonb end)`,
    );
    try {
        const rows = await sql`
            with linked as (
                select jsonb_array_elements_text(${OPTIONS}) as unique_key from nt_data_keys dk where dk.deleted_at is null
            ),
            standalone as (
                select k.uuid, k.unique_key, k.name, coalesce(k.label, '') as label from nt_data_keys k
                where k.deleted_at is null and k.data_type = 'option' and length(k.name) >= 2
                  and k.unique_key not in (select unique_key from linked)
                  and not exists (select 1 from nt_data_keys_drafts d where d.unique_key = k.unique_key)
            ),
            -- option names repeat across the library: the row is found by its name and label together
            unique_rows as (
                select s.* from standalone s
                where (select count(*) from nt_data_keys n where n.deleted_at is null
                       and n.name = s.name and coalesce(n.label, '') = s.label) = 1
            ),
            usage as (
                select s.uuid, s.unique_key, s.name, s.label, array_agg(distinct sc.script_id) as script_ids
                from unique_rows s
                join nt_screens sc on sc.deleted_at is null
                  and (sc.items::text like '%"' || s.unique_key || '"%' or sc.fields::text like '%"' || s.unique_key || '"%')
                group by 1, 2, 3, 4
                having count(distinct sc.script_id) between 2 and 4
                   and not exists (select 1 from nt_screens_drafts d where d.script_id = any(array_agg(sc.script_id)))
            )
            select u.uuid, u.unique_key, u.name, u.label, u.script_ids,
                   r.uuid as r_uuid, r.unique_key as r_unique_key, r.name as r_name
            from usage u
            join lateral (
                select s.* from standalone s
                where s.unique_key <> u.unique_key and length(s.name) >= 4
                  and (select count(*) from nt_data_keys n where n.deleted_at is null and lower(n.name) = lower(s.name)) = 1
                  and not exists (select 1 from nt_screens sc where sc.deleted_at is null
                      and (sc.items::text like '%"' || s.unique_key || '"%' or sc.fields::text like '%"' || s.unique_key || '"%'))
                order by s.name limit 1
            ) r on true
            order by u.name
            limit 1
        `;
        const row = rows[0];
        if (!row) throw new Error('No standalone option used in two to four scripts was found.');
        return {
            target: { uuid: row.uuid, uniqueKey: row.unique_key, name: row.name, label: row.label },
            replacement: { uuid: row.r_uuid, uniqueKey: row.r_unique_key, name: row.r_name },
            scriptIds: row.script_ids,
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

function targetRow(page: Page) {
    const { name, label } = scenario.target;
    return page.getByRole('row')
        .filter({ has: page.getByRole('cell', { name, exact: true }) })
        .filter({ has: page.getByRole('cell', { name: label, exact: true }) });
}

async function findRow(page: Page) {
    await page.goto('/data-keys');
    await page.getByPlaceholder('Search data keys').fill(scenario.target.label);
    await page.getByPlaceholder('Search data keys').press('Enter');
    const row = targetRow(page);
    await expect(row).toHaveCount(1, { timeout: 90_000 });
    return row;
}

test('the library can list standalone options only', async ({ page }) => {
    await findRow(page);
    await page.getByRole('combobox').filter({ hasText: 'All keys' }).click();
    await page.getByRole('option', { name: 'Standalone options' }).click();
    await expect(targetRow(page)).toHaveCount(1);
    await expect(page.getByRole('row').filter({ hasText: /dropdown|multi_select/ })).toHaveCount(0);
});

test('delete warns that every occurrence is removed', async ({ page }) => {
    const row = await findRow(page);
    await row.getByRole('button').last().click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/Deleting it removes it from every occurrence listed/)).toBeVisible({ timeout: 60_000 });
    await expect(dialog.getByRole('link').first()).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
});

test('replace lists every occurrence, previews, and swaps the key in every script', async ({ page }) => {
    test.setTimeout(420_000);
    const { target, replacement, scriptIds } = scenario;
    const row = await findRow(page);
    await row.getByRole('button').last().click();
    await page.getByRole('menuitem', { name: 'Replace' }).click();

    const dialog = page.getByRole('dialog', { name: `Replace “${target.name}”` });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/^Used \d+ times? in \d+ scripts?\./)).toBeVisible({ timeout: 60_000 });
    await expect(dialog.getByRole('link').first()).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Continue' })).toBeDisabled();

    await dialog.getByRole('button', { name: /replacement$/ }).click();
    await page.getByPlaceholder('Search data keys').last().fill(replacement.name);
    await page.getByRole('dialog').last().getByRole('button').filter({ has: page.getByText(replacement.name, { exact: true }) }).first().click();
    await dialog.getByRole('button', { name: 'Continue' }).click();

    const confirmDialog = page.getByRole('dialog', { name: 'Confirm replacement' });
    await expect(confirmDialog.getByText('Exact changes')).toBeVisible();
    const confirm = confirmDialog.getByRole('button', { name: /^Replace in \d+ scripts?$/ });
    await expect(confirm).toBeEnabled({ timeout: 180_000 });
    await confirm.click();

    await expect(page).toHaveURL(/\/data-keys\/merge\/history\/[0-9a-f-]+\?merged=1/, { timeout: 120_000 });
    await expect(page.getByText(`Replace “${target.name}” in every script`).first()).toBeVisible();

    const sql = postgres(process.env.E2E_DATABASE_URL!, { max: 1 });
    try {
        const drafts = await sql`select data from nt_screens_drafts where script_id = any(${scriptIds})`;
        const text = drafts.map((draft) => JSON.stringify(draft.data)).join('\n');
        expect(text, 'the replacement is in the drafts').toContain(`"${replacement.uniqueKey}"`);
        expect(text, 'no draft still uses the replaced key').not.toContain(`"${target.uniqueKey}"`);
        const [kept] = await sql`select deleted_at from nt_data_keys where uuid = ${target.uuid}`;
        expect(kept.deleted_at, 'the replaced key stays in the library').toBeNull();
        const queued = await sql`select 1 from nt_pending_deletion where data_key_id = ${target.uuid}`;
        expect(queued.length, 'and is not queued for deletion').toBe(0);
    } finally {
        await sql.end();
    }
});
