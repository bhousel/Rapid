import * as Validators from '../validators/index.ts';
import { AbstractSystem } from './AbstractSystem.ts';
import { actionAutofix } from '../actions/autofix.ts';
import { Difference } from '../lib/Difference.ts';
import { Extent } from '../geo/Extent.ts';
import { utilArrayChunk, utilArrayGroupBy } from '../util/array.ts';
import { utilExtractValues } from '../util/string.ts';
import { ValidationCache } from '../lib/ValidationCache.ts';

import type { Action } from '../actions/types.ts';
import type { AutofixTarget } from '../actions/autofix.ts';
import type { Context } from '../Context.ts';
import type { OsmEntity } from '../data/OsmEntity.ts';
import type { OsmNode } from '../data/OsmNode.ts';
import type { Graph } from '../lib/Graph.ts';
import type { SessionDifference } from '../lib/SessionDifference.ts';
import type { ValidationIssue, ValidationSeverity } from '../lib/ValidationIssue.ts';
import type { ValidatorFactory, ValidatorFunction, ValidatorResult } from '../validators/types.ts';
import type { Tile } from '../geo/types.ts';

/** Wait 5 sec before revalidating provisional entities */
const RETRY = 5000;

/** How far past newly loaded data to look for the user's edits (validators look a few meters around a feature) */
const MERGE_PADDING_METERS = 10;

/** Override for adjusting issue severity */
interface SeverityOverride {
  type: RegExp;
  subtype: RegExp;
}

/** Options for getIssues and related methods */
export interface GetIssuesOptions {
  /** 'all' to include all issues, 'edited' for only user-edited features */
  what?: 'all' | 'edited';
  /** 'all' for all issues, 'visible' for only issues in the visible extent */
  where?: 'all' | 'visible';
  /** true to include ignored issues, 'only' for only ignored issues */
  includeIgnored?: boolean | 'only';
  /** true to include disabled rule issues, 'only' for only disabled rule issues */
  includeDisabledRules?: boolean | 'only';
}

/** Result from getIssuesBySeverity */
export interface IssuesBySeverity {
  error: ValidationIssue[];
  warning: ValidationIssue[];
  suggestion: ValidationIssue[];
}


/**
 * `ValidationSystem` manages all the validator functions and maintains two caches
 * containing the validation results:
 * - `base` is the results of validating the base graph (before user edits)
 * - `head` is the results of validating the head graph (with user edits applied)
 *
 * We do both because that's the only way to know whether to credit a user with
 * fixing something (or breaking it).  This means that every feature downloaded
 * from OSM gets validated.  This system maintains a work queue so that validation
 * is performed in the background during browser idle times.
 *
 * It would be even better to do this in a worker process, but workers don't
 * have easy access to things like the Graph or Edits/History.
 *
 * See `design/validation-system.md` for what validators can rely on, the October 2026 audit,
 * and where this is heading.
 *
 * Events available:
 * - `validated`    - Fires after some validation has occurred
 * - `focusedIssue` - Fires after an issue has received focus, receives the issue
 */
export class ValidationSystem extends AbstractSystem {

  /** Map of ValidatorID to validator function */
  protected _validators: Map<ValidatorID, ValidatorFunction>;
  /**
   * The threshold that the `unsquare_way` validator was made with: the user's setting
   * (`validator.squareDegrees`), or `undefined` for the validator's default
   */
  protected _squareDegrees: number | undefined;
  /** Validation cache for base graph (before user edits) */
  protected _base: ValidationCache;
  /** Validation cache for head graph (with user edits) */
  protected _head: ValidationCache;
  /** Disabled validator IDs */
  protected _disabledValidatorIDs: Set<ValidatorID>;
  /** Ignored issue IDs */
  protected _ignoredIssueIDs: Set<IssueID>;
  /** Resolved issue IDs */
  protected _resolvedIssueIDs: Set<IssueID>;
  /** What the user changed (base to stable), to tell which issues they're responsible for */
  protected _userEdits: SessionDifference | null;
  /** Deferred `setTimeout` - Set<handles> */
  protected _deferredST: Set<ReturnType<typeof setTimeout>>;
  /** Override rules that force issues to be errors */
  protected _errorOverrides: SeverityOverride[];
  /** Override rules that force issues to be warnings */
  protected _warningOverrides: SeverityOverride[];
  /** Override rules that disable issues */
  protected _disableOverrides: SeverityOverride[];
  /** Promise fulfilled when validation caught up to `stable` snapshot */
  protected _validationPromise: Promise<void> | null;
  /** The stable graph whose changes the head cache has queued (`_head.graph` can be newer) */
  protected _headQueuedGraph: Graph | null;
  /** IDs that changed in `stable` since `_headQueuedGraph`, gathered from `stablechange` events */
  protected _stableChangedIDs: Set<EntityID>;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'validator';
    this.requiredDependencies = new Set<SystemID>(['editor', 'formulas', 'l10n', 'scheduler', 'schema', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['map', 'settings', 'ui', 'urlhash']);

    this._validators = new Map<ValidatorID, ValidatorFunction>();
    this._squareDegrees = undefined;
    this._base = new ValidationCache(context, 'base');
    this._head = new ValidationCache(context, 'head');

    this._disabledValidatorIDs = new Set<ValidatorID>();
    this._ignoredIssueIDs = new Set<IssueID>();
    this._resolvedIssueIDs = new Set<IssueID>();
    this._userEdits = null;
    this._deferredST = new Set();
    this._errorOverrides = [];
    this._warningOverrides = [];
    this._disableOverrides = [];

    this._validationPromise = null;
    this._headQueuedGraph = null;
    this._stableChangedIDs = new Set<EntityID>();

    // Ensure methods used as callbacks always have `this` bound correctly.
    this.validateAsync = this.validateAsync.bind(this);
    this._settingsChanged = this._settingsChanged.bind(this);
  }


  /**
   * Called after all core objects have been constructed.
   * @return Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    // Create the validator functions
    // TODO: Validator functions are instantiated once here at init time.  Any schema-derived
    // data they capture at construction (e.g. hoisted `pathVals`, `variables`, etc.) will be
    // stale if the schema is loaded or updated after this point.  The fix is to convert each
    // validator into a proper class (like the systems and behaviors) so it can subscribe to
    // 'schemachange' events and refresh its cached prerequisites.  Until then, validators
    // that depend on schema data must fetch it lazily (inside the validation function), or
    // use the `if (!pathVals) return []` guard pattern to fail gracefully when schema is not
    // yet loaded.
    //
    // Each is made with its default options here. The ones whose options are the user's settings
    // are made again once the settings are there (see `_makeUnsquareValidator`).
    const context = this.context;
    for (const factory of Object.values(Validators) as ValidatorFactory[]) {
      if (typeof factory !== 'function') continue;
      const validator = factory(context);
      this._validators.set(validator.type, validator);
    };

    const editor = context.systems.editor;
    const schema = context.systems.schema;
    const settings = context.systems.settings;
    const urlhash = context.systems.urlhash;

    // Settings that follow the user to other browsers
    settings?.registerSync(['validator.disabledRules', 'validator.squareDegrees', 'validator.what', 'validator.where']);

    return this._initPromise = super.initAsync()
      .then(() => {
        const prerequisites = [
          editor?.initAsync(),
          schema?.initAsync(),
          settings?.initAsync(),
          urlhash?.initAsync()
        ];
        return Promise.all(prerequisites.filter(Boolean));
      })
      .then(() => {
        // Allow validation severity to be overridden by url queryparams...
        // See: https://github.com/openstreetmap/iD/pull/8243
        //
        // Each param should contain a urlencoded comma separated list of
        //  `type/subtype` rules.  `*` may be used as a wildcard..
        // Examples:
        //  `validationError=disconnected_way/*`
        //  `validationError=disconnected_way/highway`
        //  `validationError=crossing_ways/bridge*`
        //  `validationError=crossing_ways/bridge*,crossing_ways/tunnel*`
        const hash = urlhash?.initialHashParams ?? new Map<string, string>();
        this._errorOverrides = this._parseHashParam(hash.get('validationError'));
        this._warningOverrides = this._parseHashParam(hash.get('validationWarning'));
        this._disableOverrides = this._parseHashParam(hash.get('validationDisable'));

        this._disabledValidatorIDs = this._readDisabledRules();
        this._makeUnsquareValidator();

        // Setup event handlers..
        settings?.on('settingschange', this._settingsChanged);

        // When to run validation:
        editor!
          .on('stablechange', (difference: Difference) => {
            for (const entityID of difference.changes.keys()) {
              this._stableChangedIDs.add(entityID);
            }
            this.validateAsync();
          })
          .on('merge', (entityIDs: Iterable<EntityID>, tile?: Tile) => {
            // A slice of a tile's data waits for the rest of the tile (`tilemerged`): validators
            // that look at what's around an entity ("is the map loaded here?", "what is this end
            // node connected to?") give up where the data isn't merged yet, and nothing would
            // validate an entity of an early slice again.
            if (tile) return;
            this._validateMergedAsync(entityIDs);
          })
          .on('tilemerged', (tile: Tile, entityIDs: Iterable<EntityID>) => {
            this._validateMergedAsync(entityIDs);
          });
      });
  }


  /**
   * Validates what a merge brought into the base graph, and the user's edits near it.
   * In a task of its own: the merge's is long already on a slow machine (on a Surface Pro 4,
   * gathering what's related to a tile's entities took 10 to 15 ms of it).
   * @param entityIDs - The IDs that the merge brought, or whose shape it changed
   */
  protected _validateMergedAsync(entityIDs: Iterable<EntityID>): void {
    const context = this.context;
    const scheduler = context.systems.scheduler!;

    scheduler
      .schedule(() => {
        this._validateBaseEntitiesAsync(entityIDs);
        this._validateEditsNearAsync(entityIDs);
      })
      .catch((e: Error) => {
        if (e.name !== 'AbortError') console.error(e);  // eslint-disable-line no-console
      });
  }


  /**
   * Called after all core objects have been initialized.
   * @return Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    return super.startAsync();
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    // empty queues
    this._base.queue = [];
    this._head.queue = [];

    // cancel deferred work
    const scheduler = this.context.systems.scheduler!;
    scheduler.cancelAllIdleTasks();

    for (const handle of this._deferredST) {
      globalThis.clearTimeout(handle);
    }
    this._deferredST.clear();

    // clear caches
    this._ignoredIssueIDs.clear();
    this._resolvedIssueIDs.clear();
    this._base = new ValidationCache(this.context, 'base');
    this._head = new ValidationCache(this.context, 'head');
    this._headQueuedGraph = null;
    this._stableChangedIDs.clear();
    this._userEdits = null;

    return Promise.resolve();
  }


  /**
   * Converts hash parameters for severity overrides to regex matchers
   * @param val - The value retrieved, e.g. `crossing_ways/bridge*,crossing_ways/tunnel*`
   * @return Array of Objects like { type: RegExp, subtype: RegExp }
   */
  protected _parseHashParam(val: string = ''): SeverityOverride[] {
    const result: SeverityOverride[] = [];

    const vals = utilExtractValues(val, /[,;|]/).filter(Boolean);  // keep slashes
    for (const val of vals) {
      const parts = val.split('/', 2);  // "type/subtype"
      const type = parts[0];
      const subtype = parts[1] ?? '*';
      if (!type || !subtype) continue;
      result.push({ type: makeRegExp(type), subtype: makeRegExp(subtype) });
    }
    return result;

    /**
     * Convert a regexp-like string to a true RegExp.
     * @param str
     */
    function makeRegExp(str: string): RegExp {
      const escaped = str
        .replace(/[-\/\\^$+?.()|[\]{}]/g, '\\$&')   // escape all reserved chars except for the '*'
        .replace(/\*/g, '.*');                      // treat a '*' like '.*'
      return new RegExp(`^${escaped}$`);
    }
  }


  /**
   * Clears out the `_ignoredIssueIDs` Set
   */
  public resetIgnoredIssues(): void {
    this._ignoredIssueIDs.clear();
    this.emit('validated');   // redraw UI
  }


  /**
   * Makes the `unsquare_way` validator with the user's threshold, if that isn't the one it was
   * made with. A validator's options are fixed when it's made, so a new threshold is a new validator.
   * @return `true` if the validator was made again (its issues are for the old threshold then:
   *   see `revalidateUnsquare`)
   */
  protected _makeUnsquareValidator(): boolean {
    const context = this.context;
    const settings = context.systems.settings;   // optional

    const parsed = parseFloat(settings?.get('validator.squareDegrees') ?? '');
    const degrees = isNaN(parsed) ? undefined : parsed;
    if (degrees === this._squareDegrees) return false;

    this._squareDegrees = degrees;
    const validator = Validators.validateUnsquareWay(context, { degreeThreshold: degrees });
    this._validators.set(validator.type, validator);
    return true;
  }


  /**
   * Reruns just the "unsquare_way" validation on all buildings.
   * This happens whenever the user changes the unsquare threshold (see `_settingsChanged`).
   */
  public revalidateUnsquare(): void {
    const checkUnsquareWay = this._validators.get('unsquare_way');
    if (typeof checkUnsquareWay !== 'function') return;

    const revalidate = (cache: ValidationCache): void => {
      const graph = cache.graph;
      if (!graph) return;

      cache.uncacheIssuesOfType('unsquare_way');   // uncache existing

      // rerun for all buildings, as they are in this graph
      const entityIDs = new Set<EntityID>([...graph.base.entities.keys(), ...graph.localEntities().keys()]);
      const buildings = [...entityIDs]
        .map(entityID => graph.hasEntity(entityID))
        .filter((entity): entity is OsmEntity => Boolean(entity?.type === 'way' && entity.tags.building && entity.tags.building !== 'no'));

      for (const entity of buildings) {
        const detected = checkUnsquareWay(entity, graph);
        if (!detected.issues.length) continue;
        for (const issue of detected.issues) {
          issue.foundOnID = entity.id;
        }
        cache.cacheIssues(detected.issues);
      }
    };

    revalidate(this._head);
    revalidate(this._base);
    this.emit('validated');
  }


  /**
   * Gets all issues that match the given options
   * This is called by many other places
   *
   * @param options - Object containing:
   * ```ts
   *   {
   *     what: 'all',                  // 'all' or 'edited'
   *     where: 'all',                 // 'all' or 'visible'
   *     includeIgnored: false,        // true, false, or 'only'
   *     includeDisabledRules: false   // true, false, or 'only'
   *   }
   * ```
   * @return An Array containing the issues
   */
  public getIssues(options?: GetIssuesOptions): ValidationIssue[] {
    // Note that we use `staging.graph` here, not `cache.graph` or `stable.graph`,
    // because that is the Graph that the calling code will be using.
    const opts: GetIssuesOptions = Object.assign({ what: 'all', where: 'all', includeIgnored: false, includeDisabledRules: false }, options);
    const context = this.context;
    const visibleExtent = context.viewport.visibleExtent();
    const graph: Graph = context.systems.editor!.staging.graph!;
    const seen = new Set<string>();
    const results: ValidationIssue[] = [];

    // Filter the issue set to include only what the calling code wants to see.
    const filter = (issue: ValidationIssue | undefined): boolean => {
      if (!issue) return false;
      if (seen.has(issue.id)) return false;
      if (this._resolvedIssueIDs.has(issue.id)) return false;
      if (opts.includeDisabledRules === 'only' && !this._disabledValidatorIDs.has(issue.type)) return false;
      if (!opts.includeDisabledRules && this._disabledValidatorIDs.has(issue.type)) return false;

      if (opts.includeIgnored === 'only' && !this._ignoredIssueIDs.has(issue.id)) return false;
      if (!opts.includeIgnored && this._ignoredIssueIDs.has(issue.id)) return false;

      // This issue may involve an entity that doesn't exist in `staging.graph`.
      // This can happen because validation is async and rendering the issue lists is async.
      if ((issue.entityIds || []).some(id => !graph.hasEntity(id))) return false;

      if (opts.where === 'visible') {
        const extent = issue.extent(graph);
        if (!extent || !visibleExtent.intersects(extent)) return false;
      }

      return true;
    };


    // Collect head issues - present in the user edits
    if (this._head.issues.size) {
      for (const issue of this._head.issues.values()) {
        // In the head cache, only count features that the user is responsible for - iD#8632
        // For example, a user can undo some work and an issue will still present in the
        // head graph, but we don't want to credit the user for causing that issue.
        const userModified = (issue.entityIds || []).some(entityID => this._userEdits?.affects(entityID));
        if (opts.what === 'edited' && !userModified) continue;   // present in head but user didn't touch it

        if (!filter(issue)) continue;
        seen.add(issue.id);
        results.push(issue);
      }
    }

    // Collect base issues - present before user edits
    if (this._base.issues.size && opts.what === 'all') {
      for (const issue of this._base.issues.values()) {
        if (!filter(issue)) continue;
        seen.add(issue.id);
        results.push(issue);
      }
    }

    return results;
  }


  /**
   * Gets the issues that have been fixed by the user.
   * Resolved issues are tracked in the `_resolvedIssueIDs` Set,
   *  and they should all be issues that exist in the base cache.
   * @return An Array containing the issues
   */
  public getResolvedIssues(): ValidationIssue[] {
    return Array.from(this._resolvedIssueIDs)
      .map(issueID => this._base.issues.get(issueID))
      .filter((issue): issue is ValidationIssue => issue !== undefined);
  }


  /**
   * Adjusts the map to focus on the given issue.
   * (requires the issue to have a reasonable extent defined)
   * @param issue - The Issue to focus on
   */
  public focusIssue(issue: ValidationIssue): void {
    const context = this.context;
    const map = context.systems.map;

    const entityIDs = issue.entityIds ?? [];
    const selectID = entityIDs[0];
    if (!selectID) return;  // no entities?  shouldn't happen.

    // Try to adjust the map view
    if (issue.loc) {
      map?.centerZoomEase(issue.loc, 19);
    } else if (entityIDs.length) {
      map?.fitEntitiesEase(entityIDs);
    }

    // Select the first entity in the issue.
    globalThis.setTimeout(() => {
      context.enter('select', { selection: [selectID] });
      this.emit('focusedIssue', issue);
    }, 250);  // after ease
  }


  /**
   * Gets the issues then groups them by error/warning
   * (This just calls `getIssues`, then puts issues in groups)
   *
   * @param options - see `getIssues`
   * @return result like:
   * ```ts
   *   {
   *     error:       Array<ValidationIssue>,
   *     warning:     Array<ValidationIssue>,
   *     suggestion:  Array<ValidationIssue>
   *   }
   * ```
   */
  public getIssuesBySeverity(options?: GetIssuesOptions): IssuesBySeverity {
    const groups = utilArrayGroupBy(this.getIssues(options), 'severity') as Record<ValidationSeverity, ValidationIssue[] | undefined>;
    return {       // note, we want them in this order
      error:       groups.error ?? [],
      warning:     groups.warning ?? [],
      suggestion:  groups.suggestion ?? []
    };
  }


  /**
   * Returns the icon name to display for a given issue severity.
   * @param severity - one of 'error', 'warning', 'suggestion', or 'resolved'
   * @return The name of the icon to use
   */
  public getSeverityIcon(severity: ValidationSeverity | 'resolved'): string {
    const icons: Record<string, string> = {
      error: '#rapid-icon-error',
      warning: '#fas-triangle-exclamation',
      suggestion: '#fas-circle-arrow-up',
      resolved: '#rapid-icon-apply'
    };
    return icons[severity] || '#fas-triangle-exclamation';
  }


  /**
   * Gets the issues that the given entityIDs have in common, matching the given options
   * (This just calls `getIssues`, then filters for the given entity IDs)
   * The issues are sorted for relevance
   *
   * @param entityIDs - Array or Set of entityIDs to get issues for
   * @param options   - See `getIssues`
   * @return An Array containing the issues
   */
  public getSharedEntityIssues(entityIDs: Iterable<EntityID>, options?: GetIssuesOptions): ValidationIssue[] {
    const orderedIssueTypes = [                 // Show some issue types in a particular order:
      'missing_tag', 'missing_role',            // - missing data first
      'outdated_tags', 'mismatched_geometry',   // - identity issues
      'crossing_ways', 'almost_junction',       // - geometry issues where fixing them might solve connectivity issues
      'disconnected_way', 'impossible_oneway'   // - finally connectivity issues
    ];

    const allIssues = this.getIssues(options);
    const forEntityIDs = new Set<EntityID>(entityIDs);

    return allIssues
      .filter(issue => (issue.entityIds ?? []).some(entityID => forEntityIDs.has(entityID)))
      .sort((issue1, issue2) => {
        if (issue1.type === issue2.type) {             // issues of the same type, sort deterministically
          return issue1.id < issue2.id ? -1 : 1;
        }
        const index1 = orderedIssueTypes.indexOf(issue1.type);
        const index2 = orderedIssueTypes.indexOf(issue2.type);
        if (index1 !== -1 && index2 !== -1) {          // both issue types have explicit sort orders
          return index1 - index2;
        } else if (index1 === -1 && index2 === -1) {   // neither issue type has an explicit sort order, sort by type
          return issue1.type < issue2.type ? -1 : 1;
        } else {                                       // order explicit types before everything else
          return index1 !== -1 ? -1 : 1;
        }
      });
  }


  /**
   * This just calls `getSharedEntityIssues` for the given entityID
   *
   * @param entityID - The entityID to get issues for
   * @param options  - See `getIssues`
   * @return An Array containing the issues
   */
  public getEntityIssues(entityID: EntityID, options?: GetIssuesOptions): ValidationIssue[] {
    return this.getSharedEntityIssues([entityID], options);
  }


  /**
   * Returns the IDs of all registered validators.
   * @return An Array containing all available validator IDs
   */
  public getValidatorIDs(): ValidatorID[] {
    return [...this._validators.keys()];
  }


  /**
   * Reports whether the given validator is currently enabled.
   * @param validatorID - The validatorID (e.g. 'crossing_ways')
   * @return true/false
   */
  public isValidatorEnabled(validatorID: ValidatorID): boolean {
    return !this._disabledValidatorIDs.has(validatorID);
  }


  /**
   * Toggles a single validatorID, then reruns the validation
   * so that the user sees something happen in the UI.
   * @param validatorID - The validator ID to toggle (e.g. 'crossing_ways')
   */
  public toggleValidator(validatorID: ValidatorID): void {
    if (this._disabledValidatorIDs.has(validatorID)) {
      this._disabledValidatorIDs.delete(validatorID);
    } else {
      this._disabledValidatorIDs.add(validatorID);
    }

    const settings = this.context.systems.settings;
    settings?.set('validator.disabledRules', [...this._disabledValidatorIDs].join(','));
    this.validateAsync();
  }


  /**
   * Disables given validatorIDs, then reruns validation
   * so that the user sees something happen in the UI.
   * @param validatorID - Complete set of validatorIDs that should be disabled
   */
  public disableValidators(validatorID: ValidatorID[] = []): void {
    this._disabledValidatorIDs = new Set<ValidatorID>(validatorID);

    const settings = this.context.systems.settings;
    settings?.set('validator.disabledRules', [...this._disabledValidatorIDs].join(','));
    this.validateAsync();
  }


  /**
   * Reads the disabled validatorIDs from settings.
   * @return The set of disabled validatorIDs
   */
  protected _readDisabledRules(): Set<ValidatorID> {
    const settings = this.context.systems.settings;
    const disabledRules = settings?.get('validator.disabledRules') ?? '';
    const validatorIDs = utilExtractValues(disabledRules).filter(Boolean);
    return new Set<ValidatorID>(validatorIDs);
  }


  /**
   * Called when settings change: the user changed one here, or a sync brought some from another
   * browser. Takes the unsquare threshold, and the disabled rules, so that the next toggle doesn't
   * send this browser's old list back.
   */
  protected _settingsChanged(): void {
    // The unsquare threshold, here or in another of the user's browsers
    if (this._makeUnsquareValidator()) {
      this.revalidateUnsquare();
    }

    const disabledIDs = this._readDisabledRules();
    const curr = this._disabledValidatorIDs;
    if (disabledIDs.size === curr.size && [...disabledIDs].every(validatorID => curr.has(validatorID))) return;

    this._disabledValidatorIDs = disabledIDs;
    this.validateAsync();
  }


  /**
   * Don't show the given issue in lists
   * @param issueID - The issueID to ignore
   */
  public ignoreIssue(issueID: IssueID): void {
    this._ignoredIssueIDs.add(issueID);
    this.emit('validated');   // emit an event to redraw various UI things
  }


  /**
   * Returns an action that fixes the given issues, for the issues pane's "Autofix All".
   * The issues were found on an older graph, and each fix changes the graph, so the action finds them
   * again as it goes: it validates the entity each issue was found on, and applies one fix at a time
   * (`actionAutofix`). It fixes only issues of the same kind, on the same entities, as the given ones:
   * the IDs themselves can change (a fix that splits a segment changes the ID of a crossing on it).
   * Ignored issues aren't fixed, unless a fix changed the ID of one that's the same kind of issue, on the
   * same entities, as a given one (two crossings of the same two ways, one of them ignored).
   * @param  issues - The issues to fix (ones without an autofix are skipped)
   * @return An Action that fixes them
   */
  public autofixAction(issues: ValidationIssue[]): Action {
    // An issue's ID without its `hash`: the kind of issue, and the entities it's about
    const keyOf = (issue: ValidationIssue): string => [issue.type, issue.subtype ?? '', ...issue.entityIds.toSorted()].join(',');

    const keys = new Set<string>();
    const targetKeys = new Set<string>();
    const targets: AutofixTarget[] = [];

    for (const issue of issues) {
      const entityID = issue.foundOnID ?? issue.entityIds[0];
      const validator = this._validators.get(issue.type);
      if (!issue.autoArgs || !entityID || !validator) continue;

      keys.add(keyOf(issue));
      const targetKey = `${issue.type},${entityID}`;
      if (targetKeys.has(targetKey)) continue;
      targetKeys.add(targetKey);
      targets.push({ entityID: entityID, validator: validator });
    }

    const canFix = (issue: ValidationIssue): boolean => keys.has(keyOf(issue)) && !this._ignoredIssueIDs.has(issue.id);
    return actionAutofix(targets, canFix);
  }


  /**
   * Validates anything that has changed in the head graph since the last time it was run.
   * (head graph contains user's edits)
   * Returns a Promise fulfilled when the validation has completed and then emits a `validated` event.
   * This may take time but happen in the background during browser idle time.
   * @return Promise fulfilled when validation is completed.
   */
  public validateAsync(): Promise<void> {
    const context = this.context;
    const editor = context.systems.editor!;
    this._userEdits = editor.difference();

    if (editor.canRestoreBackup) return Promise.resolve();   // Wait to see if the user wants to restore their backup

    const baseGraph = editor.base.graph!;
    const stableGraph = editor.stable.graph!;

    // Validation already in progress.
    // If `stable` changed, the jobs still queued run on the current stable graph: an older one would
    // get the staging spatial index. When this round finishes, what changed since it started is validated.
    if (this._validationPromise) {
      this._head.graph = stableGraph;
      return this._validationPromise;
    }

    const previousGraph = this._headQueuedGraph ?? baseGraph;   // the previously validated graph

    // User has not edited, or undone back to the base state, reset head cache
    if (stableGraph === baseGraph) {
      this._head = new ValidationCache(context, 'head');
      this._head.graph = stableGraph;
      this._headQueuedGraph = stableGraph;
      this._stableChangedIDs.clear();
      this._resolvedIssueIDs.clear();
      this.emit('validated');
      return Promise.resolve();
    }

    let entityIDs: Set<EntityID>;
    if (stableGraph === previousGraph) {
      // We are caught up to the stable graph, unless it changed in place: an iD#2085 restore puts
      // deleted nodes back in graphs that were validated already, and `stablechange` named them.
      // Comparing the graph with itself would find nothing, so validate what it named.
      entityIDs = this._head.withAllRelatedEntities(this._stableChangedIDs);  // expand set
      this._stableChangedIDs.clear();

    } else {
      // If we get here, stable !== previous, so it's time to validate the stable graph..
      // Only the IDs that changed since the previously validated graph need comparing.
      // Before any graph was validated, compare them all.
      const candidates = this._headQueuedGraph ? new Set<EntityID>(this._stableChangedIDs) : undefined;
      this._head.graph = stableGraph;   // take snapshot
      this._headQueuedGraph = stableGraph;
      this._stableChangedIDs.clear();
      const incrementalDiff = new Difference(previousGraph, stableGraph, candidates);
      const diffKeys = [ ...incrementalDiff.complete().keys() ];
      entityIDs = this._head.withAllRelatedEntities(diffKeys);  // expand set
    }

    if (!entityIDs.size) {    // nothing to do - committed a no-op edit, or caught up
      this.emit('validated');
      return Promise.resolve();
    }

    this._validationPromise = this._validateEntitiesAsync(this._head, entityIDs)
      .then(() => this._updateResolvedIssues(entityIDs))
      .then(() => this.emit('validated'))
      .catch(e => console.error(e))  // eslint-disable-line
      .then(() => {
        this._validationPromise = null;

        // Check if `stable` has changed while we were validating (or in place), and run it again to catch up if needed...
        const stableGraph = editor.stable.graph;
        const previousGraph = this._headQueuedGraph;
        if (stableGraph !== previousGraph || this._stableChangedIDs.size) {
          this.validateAsync();  // recurse
        }
      });

    return this._validationPromise;
  }


  /**
   * Validates new entities being merged into the base graph.
   * (base graph contains original map state, before user's edits)
   * This may take time but happen in the background during browser idle time.
   * @param entityIDs - The entityIDs to validate
   * @return Promise fulfilled when validation is completed.
   */
  protected _validateBaseEntitiesAsync(entityIDs: Iterable<EntityID>): Promise<void> {
    const context = this.context;
    const editor = context.systems.editor!;
    if (!entityIDs) return Promise.resolve();

    // Make sure base cache has a graph assigned to it.
    // (We don't do this in `reset` because EditSystem is still resetting things and `base`/`stable` may be wrong)
    if (!this._base.graph) {
      this._base.graph = editor.base.graph!;
    }

    const expandedEntityIDs = this._base.withAllRelatedEntities(entityIDs);  // expand set

    return this._validateEntitiesAsync(this._base, expandedEntityIDs)
      .then(() => this._updateResolvedIssues(expandedEntityIDs))
      .then(() => { this.emit('validated'); })
      .catch((e: Error) => console.error(e));  // eslint-disable-line
  }


  /**
   * Validates the user's edits near entities being merged into the base graph.
   * Validators skip what they can't judge where the map isn't loaded yet (e.g. `almost_junction` at
   * the end of a road), and a road the user drew or accepted can reach past the loaded map.
   * Merging doesn't change the user's edits, so `validateAsync` wouldn't check them again.
   * @param entityIDs - The entityIDs on the merged tile (including previously seen ones)
   * @return Promise fulfilled when validation is completed.
   */
  protected _validateEditsNearAsync(entityIDs: Iterable<EntityID>): Promise<void> {
    const context = this.context;
    const editor = context.systems.editor!;

    const graph = this._head.graph;
    if (!graph || graph === editor.base.graph) return Promise.resolve();   // no edits validated yet
    if (editor.canRestoreBackup) return Promise.resolve();   // Wait to see if the user wants to restore their backup

    // Where the merged data is
    const merged = new Extent();
    for (const entityID of entityIDs) {
      const entity = graph.hasEntity(entityID);
      if (entity?.type === 'node') {
        merged.extendSelf((entity as OsmNode).loc!);
      }
    }
    if (!isFinite(merged.min[0])) return Promise.resolve();   // no nodes merged
    const nearby = merged.padByMeters(MERGE_PADDING_METERS);

    // The user's edits there, from stable's local index. It holds the ways of the edited nodes too:
    // a moved vertex gives its way a shape of its own. Each is checked as it is in the graph validated.
    const editedIDs = new Set<EntityID>();
    for (const entityID of editor.stableEditsIn(nearby)) {
      const entity = graph.hasEntity(entityID);
      const extent = entity && graph.extent(entity);
      if (extent && nearby.intersects(extent)) {
        editedIDs.add(entityID);
      }
    }
    if (!editedIDs.size) return Promise.resolve();

    const expandedEntityIDs = this._head.withAllRelatedEntities(editedIDs);  // expand set

    return this._validateEntitiesAsync(this._head, expandedEntityIDs)
      .then(() => this._updateResolvedIssues(expandedEntityIDs))
      .then(() => { this.emit('validated'); })
      .catch((e: Error) => console.error(e));  // eslint-disable-line
  }


  /**
   * If there are any override rules that match the issue type/subtype,
   * adjust severity (or disable it) and keep/discard as quickly as possible.
   * @param issue - The issue
   * @return `true` to keep the issue, `false` to discard it
   */
  protected _applySeverityOverrides(issue: ValidationIssue): boolean {
    const type = issue.type;
    const subtype = issue.subtype ?? '';

    for (const error of this._errorOverrides) {
      if (error.type.test(type) && error.subtype.test(subtype)) {
        issue.severity = 'error';
        return true;
      }
    }
    for (const warning of this._warningOverrides) {
      if (warning.type.test(type) && warning.subtype.test(subtype)) {
        issue.severity = 'warning';
        return true;
      }
    }
    for (const disable of this._disableOverrides) {
      if (disable.type.test(type) && disable.subtype.test(subtype)) {
        return false;
      }
    }
    return true;
  }


  /**
   * Runs all active validators against a single entity.
   * Some things to note:
   *  - Graph is passed in from whenever the validation was started.  Validators shouldn't use
   *    the staging/stable graphs because this all happens async, and the graph might have changed
   *   (for example, nodes getting deleted before the validation can run)
   *  - Validator functions may still be waiting on something and return a "provisional" result.
   *    In this situation, we will schedule to revalidate the entity sometime later.
   *
   * @param entity - The entity to validate
   * @param graph  - The Graph containing the Entity
   * @return Result like:
   *   {
   *     issues:       Array of detected issues
   *     provisional:  `true` if provisional result, `false` if final result
   *   }
   */
  protected _validateEntity(entity: OsmEntity, graph: Graph): ValidatorResult {

    const result: ValidatorResult = { issues: [], provisional: false };
    // (`forEach`, not `for…of`: that can leave an array for each validator to collect, for every entity)
    this._validators.forEach((validator, validatorID) => {   // run all validators
      if (typeof validator !== 'function') {
        console.error(`ValidationSystem: no such validatorID = ${validatorID}`);  // eslint-disable-line no-console
        return;
      }
      // One validator failing shouldn't lose the issues the others find.
      // (Not provisional: a validator that always fails on this entity would be retried forever.)
      let detected: ValidatorResult;
      try {
        detected = validator(entity, graph);
      } catch (err) {
        console.error(`ValidationSystem: validator '${validatorID}' failed on ${entity.id}`, err);  // eslint-disable-line no-console
        return;
      }
      if (detected.provisional) {   // this validation should be run again later
        result.provisional = true;
      }

      if (!detected.issues.length) return;   // (as for most validators, of most entities)

      for (const issue of detected.issues) {
        if (!this._applySeverityOverrides(issue)) continue;
        issue.foundOnID = entity.id;
        result.issues.push(issue);
      }
    });

    return result;
  }


  /**
   * Determine if any issues were resolved for the given entities.
   * This is called by `validateAsync()` after validation of the head graph
   *
   * Give the user credit for fixing an issue if:
   * - the issue is in the base cache
   * - the issue is not in the head cache
   * - the user did something to one of the entities involved in the issue
   *
   * @param entityIDs - Array or Set containing entity IDs.
   */
  protected _updateResolvedIssues(entityIDs: Iterable<EntityID> = []): void {
    for (const entityID of entityIDs) {
      const issues = this._base.entityIssueIDs.get(entityID) ?? [];
      for (const issueID of issues) {
        // Check if the user did something to one of the entities involved in this issue.
        // (This issue could involve multiple entities, e.g. disconnected routable features)
        const issue = this._base.issues.get(issueID);
        const userModified = (issue?.entityIds || []).some(id => this._userEdits?.affects(id));

        if (userModified && !this._head.issues.has(issueID)) {  // issue seems fixed
          this._resolvedIssueIDs.add(issueID);
        } else {                                   // issue still not resolved
          this._resolvedIssueIDs.delete(issueID);  // (did undo, or possibly fixed and then re-caused the issue)
        }
      }
    }
  }


  /**
   * Schedule validation for many entities.
   * This may take time but happen in the background during browser idle time.
   * @param cache     - The cache to store results in (`_head` or `_base`)
   * @param entityIDs - The entityIDs to validate
   * @return Promise fulfilled when the validation has completed.
   */
  protected _validateEntitiesAsync(cache: ValidationCache, entityIDs: Iterable<EntityID>): Promise<void> {
    // Enqueue the work
    const jobs = Array.from(entityIDs).map(entityID => {
      if (cache.queuedEntityIDs.has(entityID)) return null;  // queued already
      cache.queuedEntityIDs.add(entityID);

      // Clear caches for existing issues related to this entity
      cache.uncacheEntityID(entityID);

      return () => {
        cache.queuedEntityIDs.delete(entityID);

        const graph = cache.graph;
        if (!graph) return;  // was reset?

        const entity = graph.hasEntity(entityID);   // Sanity check: don't validate deleted entities
        if (!entity) return;

        // detect new issues and update caches
        const result = this._validateEntity(entity, graph);
        if (result.provisional) {                       // provisional result
          cache.provisionalEntityIDs.add(entityID);     // we'll need to revalidate this entity again later
        }

        cache.cacheIssues(result.issues);   // update cache
      };

    }).filter(Boolean) as (() => void)[];

    // Perform the work in chunks.
    // Because this will happen during idle callbacks, we want to choose a chunk size
    // that won't make the browser stutter too badly.
    cache.queue = cache.queue.concat(utilArrayChunk(jobs, 50));

    // Enqueue the work
    if (!cache.queuePromise) {
      cache.queuePromise = this._processQueue(cache)
        .then(() => this._revalidateProvisionalEntities(cache))
        .catch((e: Error) => {
          if (e?.name === 'AbortError') return;   // a reset cancelled it, and dropped this cache
          console.error(e);  // eslint-disable-line no-console
        })
        .finally(() => cache.queuePromise = null);
    }

    return cache.queuePromise;
  }


  /**
   * Sometimes a validator will return a "provisional" result.
   * In this situation, we'll need to revalidate the entity later.
   * This function waits a delay, then places them back into the validation queue.
   * @param cache - The cache to revalidate (`_head` or `_base`)
   */
  protected _revalidateProvisionalEntities(cache: ValidationCache): void {
    if (!cache.provisionalEntityIDs.size) return;  // nothing to do

    const handle = globalThis.setTimeout(() => {
      this._deferredST.delete(handle);
      if (!cache.provisionalEntityIDs.size) return;  // nothing to do
      this._validateEntitiesAsync(cache, cache.provisionalEntityIDs);
    }, RETRY);

    this._deferredST.add(handle);
  }


  /**
   * Process the next chunk of deferred validation work
   * This may take time but happen in the background during browser idle time.
   * @param cache - The cache to process (`_head` or `_base`)
   * @return Promise fulfilled when the validation has completed.
   */
  protected _processQueue(cache: ValidationCache): Promise<void> {
    // console.log(`${cache.which} queue length ${cache.queue.length}`);

    if (!cache.queue.length) return Promise.resolve();  // we're done
    const chunk = cache.queue.pop()!;
    const scheduler = this.context.systems.scheduler!;

    const chunksBefore = cache.queue.length + 1;

    return scheduler.scheduleIdleTask(() => {
        // const t0 = performance.now();
        // Validate for what's left of the tick (at least one job), and put the rest back for the next
        // task. A whole chunk of 50 took up to 130 ms on a Surface Pro 4 while new data loaded.
        let next: (() => void)[] | undefined = chunk;
        while (next) {
          for (let i = 0; i < next.length; i++) {
            // A job that throws mustn't stop the rest: their issues were uncached when they were queued.
            try {
              next[i]();
            } catch (err) {
              console.error(err);  // eslint-disable-line no-console
            }
            if (i + 1 < next.length && scheduler.timeRemaining() <= 0) {
              cache.queue.push(next.slice(i + 1));
              return;
            }
          }
          next = (scheduler.timeRemaining() > 0) ? cache.queue.pop() : undefined;
        }
        // const t1 = performance.now();
        // console.log('chunk processed in ' + (t1 - t0) + ' ms');
      })
      .then(() => { // dispatch an event every 100 chunks or so, to redraw various UI things
        if (Math.floor(chunksBefore / 100) !== Math.floor(cache.queue.length / 100)) {
          this.emit('validated');
        }
      })
      .then(() => this._processQueue(cache));
  }
}

