export function normalizeDataKeyMatchValue(value: string) {
    return `${value || ''}`
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function normalizeDataKeyType(dataType?: string | null) {
    const normalized = `${dataType || ''}`.trim().toLowerCase();
    if (!normalized) return '';

    if (normalized === 'yes_no') {
        return 'yesno';
    }

    if (normalized === 'date_time') {
        return 'datetime';
    }

    if (
        normalized === 'edliz_table' ||
        normalized === 'edliz_summary_table' ||
        normalized === 'zw_edliz_summary_table' ||
        normalized === 'mwi_edliz_summary_table'
    ) {
        return 'edliz_table';
    }

    if (normalized === 'option' || normalized.endsWith('_option')) {
        return 'option';
    }

    if (normalized === 'single_select' || normalized === 'dropdown') {
        return 'single_select';
    }

    if (normalized === 'number' || normalized === 'timer') {
        return 'number';
    }

    return normalized;
}

/**
 * Which keys count as the same kind of key for duplicates, merging and the key
 * picker: the normalized type (dropdown = single select, yes_no = yesno,
 * timer = number, …), except that EDLIZ summary tables stay per country —
 * a Zimbabwe and a Malawi table are different tables, not duplicates.
 */
export function dataKeyTypeFamily(dataType?: string | null) {
    const normalized = normalizeDataKeyType(dataType);
    if (normalized === 'edliz_table') return `${dataType || ''}`.trim().toLowerCase();
    return normalized;
}

export function normalizeDataKeyCompatibilityType(dataType?: string | null) {
    const normalized = normalizeDataKeyType(dataType);

    if (normalized === 'date' || normalized === 'datetime') {
        return 'date';
    }

    return normalized;
}

export function buildNormalizedDataKeyMatchKey(value: string, dataType?: string | null) {
    return `${normalizeDataKeyType(dataType)}::${normalizeDataKeyMatchValue(value)}`;
}

const OUTCOME_TYPES = new Set(['option', 'diagnosis', 'problem']);
// a diagnosis's or problem's symptom (diagnosis_symptom_sign, diagnosis_symptom_risk, ...)
const isOutcomeType = (type: string) => OUTCOME_TYPES.has(type) || /^(diagnosis|problem)_symptom(_|$)/.test(type);

/**
 * Two types that are kinds of the same thing, so a key can move between them without its questions
 * meaning something else: dropdown and single select, number and timer, date and date-time, and an
 * option, the diagnosis or problem it stands for, and their symptoms.
 */
export function relatedDataKeyTypes(a?: string | null, b?: string | null) {
    const x = normalizeDataKeyCompatibilityType(a);
    const y = normalizeDataKeyCompatibilityType(b);
    if (x === y) return true;
    return isOutcomeType(x) && isOutcomeType(y);
}
