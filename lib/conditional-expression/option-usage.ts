import { walkScriptConditions, type ScriptWithItems } from "./collect";
import { renameConditionReferences } from "./rename-references";

export type OptionUsageQuery = {
  /** Caller's id for the option. */
  id: string;
  /** The question's key: conditions compare it to the option (`$Parent = 'value'`). */
  parent: string;
  value: string;
  /** A checklist item that is its own variable (`$ItemKey`), when it has one. */
  ownKey?: string;
};

// Stands in for the option in a trial rename: a rewrite means the expression refers to the option.
const PROBE = "zzNeotreeOptionProbe";
const lower = (value: unknown) => `${value ?? ""}`.trim().toLowerCase();

/**
 * Where a script's conditions use each option: `$Parent = 'value'`, `$Parent includes ('value')`, or the
 * item's own variable. Matching is the parser's (renameConditionReferences), so it agrees with how a
 * rename or a removal is applied. Returns the locations (as the condition report words them) per id,
 * only for options that are used.
 */
export function findOptionUsageInConditions(
  script: ScriptWithItems,
  options: OptionUsageQuery[],
): Map<string, string[]> {
  const usage = new Map<string, string[]>();
  const wanted = options.filter((option) => lower(option.parent) && lower(option.value));
  if (!wanted.length) return usage;

  walkScriptConditions(script, ({ expression, location }) => {
    const text = `${expression ?? ""}`;
    if (!text.trim() || !text.includes("$")) return;
    const haystack = text.toLowerCase();
    for (const option of wanted) {
      const own = lower(option.ownKey);
      const mentionsParent = haystack.includes(`$${lower(option.parent)}`);
      const mentionsOwn = !!own && own !== lower(option.parent) && haystack.includes(`$${own}`);
      if (!mentionsParent && !mentionsOwn) continue;
      const { changed } = renameConditionReferences(text, {
        ...(mentionsParent ? { values: [{ from: option.value, to: PROBE, parents: [option.parent] }] } : {}),
        ...(mentionsOwn ? { vars: [{ from: option.ownKey!, to: PROBE }] } : {}),
      });
      if (!changed) continue;
      const list = usage.get(option.id) || [];
      if (!list.includes(location)) list.push(location);
      usage.set(option.id, list);
    }
  });
  return usage;
}
