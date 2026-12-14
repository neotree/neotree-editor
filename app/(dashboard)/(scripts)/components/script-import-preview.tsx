'use client';

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Info, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ErrorCard } from "@/components/error-card";
import { Title } from "./title";
import { CHANGELOG_ACTION_BADGE_CLASSES, CHANGELOG_DEFAULT_ACTION_BADGE_CLASS } from "@/lib/changelog-utils";
import { cn } from "@/lib/utils";
import { unlinkedReferencesWarning, type ScriptImportChange, type ScriptImportEntityCounts, type ScriptImportPreview } from "@/lib/script-import-preview";

const CHANGE_LABELS: Record<ScriptImportChange['kind'], string> = {
    added_from_source: 'Added',
    removed_by_source: 'Removed (the source removed it)',
    kept_target_only: 'Kept (only on this editor)',
    kept_target_removal: 'Stays removed (removed here)',
    conflict_source_wins: 'Changed on both: source version used',
    conflict_kept_target: 'Changed here, removed on source: kept',
    replaced_without_history: 'Differs here: source version used',
    kept_target_value: 'Changed here since the last import: kept',
};

// Same palette as the changelogs: added = create, removed = delete, conflicts/differences = restore (amber).
const KIND_BADGE: Record<ScriptImportChange['kind'], string> = {
    added_from_source: CHANGELOG_ACTION_BADGE_CLASSES.create,
    removed_by_source: CHANGELOG_ACTION_BADGE_CLASSES.delete,
    kept_target_only: CHANGELOG_DEFAULT_ACTION_BADGE_CLASS,
    kept_target_removal: CHANGELOG_DEFAULT_ACTION_BADGE_CLASS,
    conflict_source_wins: CHANGELOG_ACTION_BADGE_CLASSES.restore,
    conflict_kept_target: CHANGELOG_ACTION_BADGE_CLASSES.restore,
    replaced_without_history: CHANGELOG_ACTION_BADGE_CLASSES.restore,
    kept_target_value: CHANGELOG_DEFAULT_ACTION_BADGE_CLASS,
};

type Filter = 'all' | 'added' | 'removed' | 'attention' | 'kept';
const FILTER_KINDS: Record<Exclude<Filter, 'all'>, ScriptImportChange['kind'][]> = {
    added: ['added_from_source'],
    removed: ['removed_by_source'],
    attention: ['conflict_source_wins', 'conflict_kept_target', 'replaced_without_history'],
    kept: ['kept_target_only', 'kept_target_removal', 'kept_target_value'],
};

function Chip({ className, children }: { className?: string; children: React.ReactNode; }) {
    return <Badge variant="outline" className={cn("font-normal", className)}>{children}</Badge>;
}

function CountsRow({ label, counts }: { label: string; counts: ScriptImportEntityCounts; }) {
    const chips = [
        counts.added ? <Chip key="a" className={CHANGELOG_ACTION_BADGE_CLASSES.create}>{counts.added} new</Chip> : null,
        counts.updated ? <Chip key="u" className={CHANGELOG_ACTION_BADGE_CLASSES.update}>{counts.updated} updated</Chip> : null,
        counts.removed ? <Chip key="r" className={CHANGELOG_ACTION_BADGE_CLASSES.delete}>{counts.removed} removed</Chip> : null,
        counts.kept ? <Chip key="k">{counts.kept} kept (only here)</Chip> : null,
        counts.moved ? <Chip key="m" className={CHANGELOG_ACTION_BADGE_CLASSES.merge}>{counts.moved} moved</Chip> : null,
    ].filter(Boolean);
    if (!chips.length && !counts.unchanged) return null;
    return (
        <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
            {chips}
            {!!counts.unchanged && <span className="text-xs text-muted-foreground">{counts.unchanged} unchanged</span>}
        </div>
    );
}

/** What an import would do (or did), from the server's dry run. Used by the import and export dialogs. */
export function ScriptImportPreviewSummary({ preview, removedOptionIds = [] }: {
    preview: ScriptImportPreview;
    /** Options only this editor has that are ticked for removal (ScriptImportTargetOnlyOption ids). */
    removedOptionIds?: string[];
}) {
    const { dataKeys } = preview;
    // the items this import unlinks, as the options ticked for removal leave them
    const unlinkedWarning = useMemo(
        () => unlinkedReferencesWarning(preview.unlinkedReferences || [], removedOptionIds),
        [preview.unlinkedReferences, removedOptionIds],
    );
    const warnings = useMemo(() => (unlinkedWarning ? [unlinkedWarning, ...preview.warnings] : preview.warnings), [unlinkedWarning, preview.warnings]);
    // the imported script first, then the other scripts the import drafts
    const publishBlockers = [...(preview.publishBlockers || []), ...(dataKeys.otherScripts?.publishBlockers || [])];
    const [filter, setFilter] = useState<Filter>('all');
    const [search, setSearch] = useState('');

    const counts = useMemo(() => {
        const of = (kinds: ScriptImportChange['kind'][]) => preview.changes.filter(c => kinds.includes(c.kind)).length;
        return {
            all: preview.changes.length,
            added: of(FILTER_KINDS.added),
            removed: of(FILTER_KINDS.removed),
            attention: of(FILTER_KINDS.attention),
            kept: of(FILTER_KINDS.kept),
        };
    }, [preview.changes]);

    const changes = useMemo(() => {
        const q = search.trim().toLowerCase();
        return preview.changes
            .filter(c => filter === 'all' || FILTER_KINDS[filter].includes(c.kind))
            .filter(c => !q || `${c.label || ''} ${c.path}`.toLowerCase().includes(q));
    }, [preview.changes, filter, search]);

    const optionChips = preview.mode === 'merge' ? [
        preview.options.added ? <Chip key="a" className={CHANGELOG_ACTION_BADGE_CLASSES.create}>{preview.options.added} added</Chip> : null,
        preview.options.removedBySource ? <Chip key="r" className={CHANGELOG_ACTION_BADGE_CLASSES.delete}>{preview.options.removedBySource} removed</Chip> : null,
        preview.options.keptTargetOnly ? <Chip key="k">{preview.options.keptTargetOnly} {preview.targetOnlyOptions?.length ? 'only here' : 'kept (only here)'}</Chip> : null,
        preview.options.conflicts ? <Chip key="c" className={CHANGELOG_ACTION_BADGE_CLASSES.restore}>{preview.options.conflicts} changed on both</Chip> : null,
    ].filter(Boolean) : [];

    return (
        <div className="flex flex-col gap-y-3">
            <Title>Summary</Title>
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>{preview.sourceScript.title || preview.sourceScript.scriptId}</span>
                <ArrowRight className="h-4 w-4 text-muted-foreground" />
                <span>{preview.targetScript ? (preview.targetScript.title || 'this script') : 'new script on this editor'}</span>
                <Chip className={preview.mode === 'merge' ? CHANGELOG_ACTION_BADGE_CLASSES.merge : CHANGELOG_ACTION_BADGE_CLASSES.create}>
                    {preview.mode === 'merge' ? (preview.firstImport ? 'First import (merge)' : 'Merge') : 'New copy'}
                </Chip>
            </div>

            {preview.upToDate ? (
                <div className="flex items-center gap-x-2 text-sm">
                    <CheckCircle2 className="h-4 w-4 text-primary" />
                    Already up to date with the source. Importing would not change anything.
                </div>
            ) : (
                <div className="flex flex-col gap-y-2">
                    {!!preview.scriptChanges?.length && (
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="w-24 shrink-0 text-muted-foreground">Settings</span>
                            <span className="text-muted-foreground">{preview.scriptChanges.join(', ')}</span>
                        </div>
                    )}
                    <CountsRow label="Screens" counts={preview.screens} />
                    <CountsRow label="Diagnoses" counts={preview.diagnoses} />
                    <CountsRow label="Problems" counts={preview.problems} />
                    {!!optionChips.length && (
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="w-24 shrink-0 text-muted-foreground">Options</span>
                            {optionChips}
                        </div>
                    )}
                    {(!!dataKeys.created || !!dataKeys.updated) && (
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="w-24 shrink-0 text-muted-foreground">Data keys</span>
                            {!!dataKeys.created && <Chip className={CHANGELOG_ACTION_BADGE_CLASSES.create}>{dataKeys.created} new</Chip>}
                            {!!dataKeys.updated && <Chip className={CHANGELOG_ACTION_BADGE_CLASSES.update}>{dataKeys.updated} updated</Chip>}
                            <span className="text-xs text-muted-foreground">
                                {dataKeys.optionsAdded} option{dataKeys.optionsAdded === 1 ? '' : 's'} added
                                {!!dataKeys.optionsRemoved && `, ${dataKeys.optionsRemoved} removed`}
                            </span>
                        </div>
                    )}
                </div>
            )}

            {!!preview.removedEntities.length && (
                <ErrorCard>
                    <div className="p-2 text-sm">
                        <div className="mb-1 font-medium">
                            {preview.removedEntities.length} {preview.removedEntities.length === 1 ? 'item' : 'items'} will be removed from this script
                        </div>
                        {preview.removedEntities.slice(0, 30).map((e, i) => (
                            <div key={`${e.kind}-${e.title}-${i}`}>
                                <span className="capitalize">{e.kind}</span>: {e.title || '(untitled)'} <span className="opacity-80">&mdash; {e.reason}</span>
                            </div>
                        ))}
                        {preview.removedEntities.length > 30 && <div>&hellip;and {preview.removedEntities.length - 30} more</div>}
                    </div>
                </ErrorCard>
            )}

            {preview.mode === 'merge' && preview.firstImport && !preview.upToDate && (
                <div className="flex gap-x-2 text-xs text-muted-foreground">
                    <Info className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                        {!preview.removedEntities.length && !preview.targetOnlyOptions?.length
                            ? 'First import into this script: nothing that only exists here is removed.'
                            : `First import into this script: screens, diagnoses and problems that only exist here are ${preview.removedEntities.length ? 'removed (listed above)' : 'kept'}; options that only exist here are ${preview.targetOnlyOptions?.length ? 'removed only if ticked below' : 'kept'}.`}
                        {' '}Later imports also apply what the source removes.
                        {!!preview.replacedWithoutHistory && (
                            <> {preview.replacedWithoutHistory === 1 ? '1 screen, field or option here differs' : `${preview.replacedWithoutHistory} screens, fields or options here differ`} from the source and will take the source&apos;s wording or settings &mdash; see &ldquo;Needs a look&rdquo; below.</>
                        )}
                    </span>
                </div>
            )}

            {preview.mode === 'merge' && !preview.firstImport && preview.targetHistoryUnknown && !preview.upToDate && (
                <div className="flex gap-x-2 text-xs text-muted-foreground">
                    <Info className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                        This script was imported before, but that import&apos;s record does not show what this editor had once it was published,
                        so a difference can&apos;t be told apart from a change made here: wherever this script differs from the source, the
                        source&apos;s version is used.
                        {!!preview.replacedWithoutHistory && (
                            <> {preview.replacedWithoutHistory === 1 ? '1 screen, field or option here differs' : `${preview.replacedWithoutHistory} screens, fields or options here differ`} &mdash; see &ldquo;Needs a look&rdquo; below.</>
                        )}
                        {' '}From this import on, changes made here are recognised and kept.
                    </span>
                </div>
            )}

            {!!dataKeys.otherScripts && (
                <ErrorCard color="warning">
                    <div className="p-2 text-sm">
                        <div className="mb-1 font-medium">
                            {dataKeys.otherScripts.totalScripts === 1 ? '1 other script uses' : `${dataKeys.otherScripts.totalScripts} other scripts use`} the updated data keys and will be updated too
                        </div>
                        <div className="mb-1">
                            {[
                                dataKeys.otherScripts.screens && `${dataKeys.otherScripts.screens} screen${dataKeys.otherScripts.screens === 1 ? '' : 's'}`,
                                dataKeys.otherScripts.diagnoses && `${dataKeys.otherScripts.diagnoses} diagnos${dataKeys.otherScripts.diagnoses === 1 ? 'is' : 'es'}`,
                                dataKeys.otherScripts.problems && `${dataKeys.otherScripts.problems} problem${dataKeys.otherScripts.problems === 1 ? '' : 's'}`,
                            ].filter(Boolean).join(', ') || 'Script settings'} will take the new labels and options and become drafts to review and publish, as when a key is edited in the data keys library.
                            {!!dataKeys.otherScripts.othersDrafts && ` ${dataKeys.otherScripts.othersDrafts} of them have another user's unpublished changes, which the update is added to.`}
                        </div>
                        <details>
                            <summary className="cursor-pointer">Scripts</summary>
                            <div className="mt-1 flex flex-col gap-y-0.5 text-xs">
                                {dataKeys.otherScripts.scripts.map(sc => (
                                    <div key={sc.scriptId}>
                                        <span className="font-medium">{sc.title}</span>
                                        <span className="opacity-80">
                                            {' '}&mdash;{' '}
                                            {[
                                                sc.screens && `${sc.screens} screen${sc.screens === 1 ? '' : 's'}`,
                                                sc.diagnoses && `${sc.diagnoses} diagnos${sc.diagnoses === 1 ? 'is' : 'es'}`,
                                                sc.problems && `${sc.problems} problem${sc.problems === 1 ? '' : 's'}`,
                                                sc.settings && 'NUID search fields',
                                            ].filter(Boolean).join(', ')}
                                        </span>
                                    </div>
                                ))}
                                {dataKeys.otherScripts.totalScripts > dataKeys.otherScripts.scripts.length && (
                                    <div>&hellip;and {dataKeys.otherScripts.totalScripts - dataKeys.otherScripts.scripts.length} more</div>
                                )}
                            </div>
                        </details>
                    </div>
                </ErrorCard>
            )}

            {!!preview.conditionImpact && (
                preview.conditionImpact.added ? (
                    <ErrorCard color="warning">
                        <div className="p-2 text-sm">
                            <div className="mb-1 font-medium">
                                {preview.conditionImpact.added === 1 ? '1 condition' : `${preview.conditionImpact.added} conditions`} in this script would become invalid
                                {!!preview.conditionImpact.fixed && ` (and ${preview.conditionImpact.fixed} would be fixed)`}
                            </div>
                            <div className="mb-1">
                                They refer to keys or options that this script won&apos;t have after the import. You can still import; fix them in the script before publishing.
                            </div>
                            <details>
                                <summary className="cursor-pointer">Conditions</summary>
                                <ul className="mt-1 list-disc pl-5 text-xs opacity-90">
                                    {preview.conditionImpact.findings.map((f, i) => (
                                        <li key={`${f.location}-${i}`}>
                                            <span className="font-medium">{f.location}</span>: {f.message}
                                        </li>
                                    ))}
                                    {preview.conditionImpact.added > preview.conditionImpact.findings.length && (
                                        <li>&hellip;and {preview.conditionImpact.added - preview.conditionImpact.findings.length} more</li>
                                    )}
                                </ul>
                            </details>
                        </div>
                    </ErrorCard>
                ) : (
                    <div className="flex items-center gap-x-2 text-sm text-muted-foreground">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        The import fixes {preview.conditionImpact.fixed === 1 ? '1 invalid condition' : `${preview.conditionImpact.fixed} invalid conditions`} in this script.
                    </div>
                )
            )}

            {!!dataKeys.typeChanges?.length && (() => {
                const unrelated = dataKeys.typeChanges.filter(c => !c.related);
                const related = dataKeys.typeChanges.filter(c => c.related);
                const row = (c: NonNullable<typeof dataKeys.typeChanges>[number]) => (
                    <div key={c.uniqueKey}>
                        <span className="font-medium">{c.label}</span>
                        {c.name && c.name !== c.label && <span className="ml-1 font-mono opacity-80">{c.name}</span>}
                        {': '}{c.from} <ArrowRight className="inline h-3 w-3" /> {c.to}
                        {!!c.usedIn?.length && (
                            <span className="opacity-80">
                                {' '}(used in {c.usedIn.slice(0, 3).map(sc => sc.title).join(', ')}
                                {c.usedIn.length > 3 && ` and ${c.usedIn.length - 3} more`})
                            </span>
                        )}
                    </div>
                );
                return (
                    <ErrorCard color={unrelated.length ? undefined : 'warning'}>
                        <div className="p-2 text-sm">
                            <div className="mb-1 font-medium">
                                {dataKeys.typeChanges.length === 1 ? '1 data key changes type' : `${dataKeys.typeChanges.length} data keys change type`}
                                {!!unrelated.length && ` (${unrelated.length} to an unrelated type)`}
                            </div>
                            <div className="mb-1">
                                The source has these keys under the same id with another type, and the import gives them the source&apos;s type here.
                                {!!unrelated.length && ' A key that becomes an unrelated type can change how questions in other scripts that use it behave: check those before publishing, or undo the change on the key in the Data Keys library.'}
                            </div>
                            {!!unrelated.length && (
                                <div className="mt-1 flex flex-col gap-y-1 text-xs">{unrelated.map(row)}</div>
                            )}
                            {!!related.length && (
                                <details className="mt-1">
                                    <summary className="cursor-pointer">
                                        {related.length === 1 ? '1 change' : `${related.length} changes`} between related types (dropdown and single select, option and diagnosis, number and timer...)
                                    </summary>
                                    <div className="mt-1 flex flex-col gap-y-1 text-xs">{related.map(row)}</div>
                                </details>
                            )}
                        </div>
                    </ErrorCard>
                );
            })()}

            {!!dataKeys.renames?.length && (() => {
                const renames = dataKeys.renames;
                const total = dataKeys.totalRenames || renames.length;
                const elsewhere = renames.filter(r => r.usedIn?.length);
                const here = renames.filter(r => !r.usedIn?.length);
                const row = (r: NonNullable<typeof dataKeys.renames>[number]) => (
                    <div key={r.uniqueKey}>
                        <span className="font-medium">{r.label}</span>
                        <span className="opacity-80">{r.dataType === 'option' ? ' (option)' : ''}</span>
                        {': '}<span className="font-mono">{r.from}</span> <ArrowRight className="inline h-3 w-3" /> <span className="font-mono">{r.to}</span>
                        {!!r.usedIn?.length && (
                            <span className="opacity-80">
                                {' '}(used in {r.usedIn.slice(0, 3).map(sc => sc.title).join(', ')}
                                {r.usedIn.length > 3 && ` and ${r.usedIn.length - 3} more`})
                            </span>
                        )}
                    </div>
                );
                return (
                    <ErrorCard color="warning">
                        <div className="p-2 text-sm">
                            <div className="mb-1 font-medium">
                                {total === 1 ? '1 data key or option is renamed' : `${total} data keys and options are renamed`}
                                {!!elsewhere.length && ` (${elsewhere.length}${total > renames.length ? '+' : ''} also used by other scripts)`}
                            </div>
                            <div className="mb-1">
                                The name is what devices record: the question&apos;s field, or the value saved when an option is picked.
                                Data collected after publishing is stored under the new name in every script that uses it; data already collected keeps the old one.
                                {!!elsewhere.length && ' Check the other scripts listed, and the reports that read these values, before publishing.'}
                            </div>
                            {!!elsewhere.length && (
                                <div className="mt-1 flex max-h-48 flex-col gap-y-1 overflow-y-auto text-xs">{elsewhere.map(row)}</div>
                            )}
                            {!!here.length && (
                                <details className="mt-1">
                                    <summary className="cursor-pointer">
                                        {here.length === 1 ? '1 rename' : `${here.length} renames`} only in this script
                                    </summary>
                                    <div className="mt-1 flex max-h-48 flex-col gap-y-1 overflow-y-auto text-xs">{here.map(row)}</div>
                                </details>
                            )}
                            {total > renames.length && (
                                <div className="mt-1 text-xs opacity-80">&hellip;and {total - renames.length} more.</div>
                            )}
                        </div>
                    </ErrorCard>
                );
            })()}

            {!!publishBlockers.length && (
                <ErrorCard>
                    <div className="p-2 text-sm">
                        <div className="mb-1 font-medium">
                            Publishing will be blocked until {publishBlockers.length === 1 ? 'this script is' : `these ${publishBlockers.length} scripts are`} fixed
                        </div>
                        <div className="mb-1">
                            The import drafts {publishBlockers.length === 1 ? 'its' : 'their'} NUID Search fields, and some of them would still stop a publish:
                            {' '}they can&apos;t be linked to a library key automatically, or they are already out of date with the library.
                            {' '}You can still import; on the NUID Search page, use &ldquo;Update from library&rdquo; or fix the link before publishing.
                        </div>
                        <details>
                            <summary className="cursor-pointer">Fields to fix</summary>
                            <div className="mt-1 flex flex-col gap-y-1 text-xs">
                                {publishBlockers.map(sc => (
                                    <div key={sc.scriptId}>
                                        <Link href={`/script/${sc.scriptId}?nuidSearchField=0`} target="_blank" className="font-medium underline-offset-2 hover:underline">{sc.title}</Link>
                                        <ul className="list-disc pl-5 opacity-90">
                                            {sc.errors.slice(0, 10).map((e, i) => <li key={`${sc.scriptId}-${i}`}>{e}</li>)}
                                            {sc.errors.length > 10 && <li>&hellip;and {sc.errors.length - 10} more</li>}
                                        </ul>
                                    </div>
                                ))}
                            </div>
                        </details>
                    </div>
                </ErrorCard>
            )}

            {!!warnings.length && (
                <ErrorCard color="warning">
                    <ul className="list-disc space-y-1 py-2 pl-5 text-sm">
                        {warnings.slice(0, 20).map((w, i) => <li key={`${w}-${i}`}>{w}</li>)}
                        {warnings.length > 20 && <li>&hellip;and {warnings.length - 20} more</li>}
                    </ul>
                </ErrorCard>
            )}

            {!!dataKeys.details.length && (
                <details className="text-sm">
                    <summary className="cursor-pointer text-primary">Data key changes ({dataKeys.details.length})</summary>
                    <div className="mt-2 flex flex-col gap-y-1">
                        {dataKeys.details.slice(0, 100).map((k, i) => (
                            <div key={`${k.label}-${i}`} className="flex flex-wrap items-center gap-x-2 text-xs">
                                <span className="font-medium">{k.label}</span>
                                {k.isNew ? <Chip className={CHANGELOG_ACTION_BADGE_CLASSES.create}>new key</Chip> : (
                                    <span className="text-muted-foreground">
                                        {[
                                            k.added && `${k.added} option${k.added === 1 ? '' : 's'} added`,
                                            k.removed && `${k.removed} option${k.removed === 1 ? '' : 's'} removed`,
                                            k.changed?.length && `${k.changed.join(', ')} changed`,
                                            k.kept?.length && `${k.kept.join(', ')} kept (changed here)`,
                                        ].filter(Boolean).join(', ')}
                                    </span>
                                )}
                            </div>
                        ))}
                        {dataKeys.details.length > 100 && <div className="text-xs text-muted-foreground">&hellip;and {dataKeys.details.length - 100} more</div>}
                    </div>
                </details>
            )}

            {!!preview.changes.length && (
                <div className="flex flex-col gap-y-2">
                    <Title>Changes</Title>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
                            <TabsList className="h-8">
                                <TabsTrigger value="all" className="text-xs">All ({counts.all})</TabsTrigger>
                                {!!counts.added && <TabsTrigger value="added" className="text-xs">Added ({counts.added})</TabsTrigger>}
                                {!!counts.removed && <TabsTrigger value="removed" className="text-xs">Removed ({counts.removed})</TabsTrigger>}
                                {!!counts.attention && <TabsTrigger value="attention" className="text-xs">Needs a look ({counts.attention})</TabsTrigger>}
                                {!!counts.kept && <TabsTrigger value="kept" className="text-xs">Kept ({counts.kept})</TabsTrigger>}
                            </TabsList>
                        </Tabs>
                        <div className="relative w-full sm:w-56">
                            <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search changes" className="h-8 pl-7 text-xs" />
                        </div>
                    </div>
                    <ScrollArea className={cn(changes.length > 8 ? "h-60" : "max-h-60")}>
                        <div className="flex flex-col divide-y">
                            {changes.map((c, i) => (
                                <div key={`${c.path}-${i}`} className="flex flex-col gap-y-0.5 py-1.5 pr-3 text-xs">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Chip className={cn("text-[10px]", KIND_BADGE[c.kind])}>{CHANGE_LABELS[c.kind]}</Chip>
                                        <span className="font-medium">{c.label || '(no label)'}</span>
                                        {!!c.props?.length && <span className="text-muted-foreground">({c.props.join(', ')})</span>}
                                    </div>
                                    <span className="text-muted-foreground">{c.path}</span>
                                </div>
                            ))}
                            {!changes.length && <div className="py-4 text-center text-xs text-muted-foreground">No changes match.</div>}
                        </div>
                    </ScrollArea>
                    {!!preview.changesTruncated && (
                        <div className="text-xs text-muted-foreground">&hellip;and {preview.changesTruncated} more changes not listed</div>
                    )}
                </div>
            )}
        </div>
    );
}
