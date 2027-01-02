import { TagFormula } from './TagFormula.ts';

import type { Context } from '../Context.ts';
import type { OsmTags } from '../data/types.ts';


/**
 * A `StyleSelector` describes *when to apply a style*.
 * It has a formula that says which features match, references one or more `styleIDs`,
 * and an optional 'weight' property to control the order in which they apply.
 *
 * @example
 * // Match highway=motorway
 * const hwMotorway = new StyleSelector(context, {
 *   id: 'highway-motorway',
 *   styleIDs: ['motorway'],
 *   formula: 'tags.highway == "motorway"'
 * });
 *
 * // Compose multiple styles: base color + pattern overlay
 * const cemetery = new StyleSelector(context, {
 *   id: 'landuse-cemetery',
 *   styleIDs: ['lightgreen', 'pattern-cemetery'],
 *   formula: 'tags.landuse == "cemetery"'
 * });
 *
 * @module
 */


/**
 * Properties for creating a StyleSelector.
 */
export interface StyleSelectorProps {
  /** Unique identifier for this selector */
  id: StyleSelectorID;
  /** The asset this selector came from */
  assetID?: AssetID;
  /** Version of the asset */
  assetVersion?: string;
  /** The scope that this StyleSelector applies to (e.g. 'osm') */
  scopeID?: ScopeID;
  /** IDs of Styles to apply when this selector matches (merged in order) */
  styleIDs: StyleID[];
  /** The formula, in CEL, that gives `true` for a feature that matches (a long one can be a list of its lines) */
  formula: string | string[];
  /** Weight (default 1) - when applying styles, the selector with weight overrides those with lower weight. */
  weight?: number;
}


/**
 * A `StyleSelector` describes *when to apply a style*.
 * It has a formula that says which features match, references one or more `styleIDs`,
 * and an optional 'weight' property to control the order in which they apply.
 *
 * Properties available:
 * - `id`       - Unique identifier for this selector
 * - `styleIDs` - IDs of Styles to apply (merged in order)
 * - `formula`  - The formula that says which features match, parsed
 * - `weight`   - The weight of this selector (higher weights override lower weights)
 * - `props`    - The full props object
 */
export class StyleSelector {
  /** Global shared application context */
  public context: Context;
  /** Full props object for this selector */
  public props: StyleSelectorProps;

  /** Unique identifier */
  public readonly id: StyleSelectorID;
  /** IDs of Styles to apply (merged in order, later styles override earlier) */
  public readonly styleIDs: StyleID[];
  /** The formula, parsed, once it's asked for (see `formula`) */
  protected _formula: TagFormula | null;


  /**
   * @param context
   * @param props - Properties defining the selector
   * @throws Error if `id` property is missing
   * @throws Error if `styleIDs` property is missing or empty
   */
  public constructor(context: Context, props: Partial<StyleSelectorProps> = {}) {
    this.context = context;

    if (!props.id) {
      throw new Error('StyleSelector: Missing id property');
    }
    if (!Array.isArray(props.styleIDs) || props.styleIDs.length === 0) {
      throw new Error('StyleSelector: styleIDs is required and must not be empty');
    }

    // Deep clone to avoid mutations
    this.props = structuredClone(props) as StyleSelectorProps;
    this.id = props.id;
    this.styleIDs = props.styleIDs;
    this._formula = null;
  }


  /**
   * Forgets the parsed formula, so that it's parsed again the next time it's asked for.
   * Called when variables change (e.g. on style reload).
   */
  public reset(): void {
    this._formula = null;
  }


  /**
   * The formula that says which features match, parsed the first time it's asked for. One that can't be
   * read matches nothing, and says why in the console.
   * @return The formula
   * @readonly
   */
  public get formula(): TagFormula {
    if (!this._formula) {
      const context = this.context;
      const formulas = context.systems.formulas!;

      const text = [this.props.formula ?? ''].flat().join('\n');
      this._formula = new TagFormula(text, formulas.environment('tags'));
      if (this._formula.error) {
        const reason = text ? this._formula.error : 'It has no formula';
        console.error(`Couldn't read the style selector ${this.id}:  ${reason}`);  // eslint-disable-line no-console
      }
    }
    return this._formula;
  }

  /**
   * Return the "weight" of this selector.
   * Higher weight selectors are applied later and override lower weight selectors.
   * @return weight score
   */
  public get weight(): number {
    return this.props.weight ?? 1;
  }


  /**
   * Test if this selector matches a feature.
   * @param tags - The feature's tags
   * @param geometry - The feature's geometry type. Without one, a formula that reads it gets `null`.
   * @return `true` if the selector matches the feature
   */
  public matches(tags: OsmTags, geometry?: GeometryType): boolean {
    return this.formula.matches(tags, geometry);
  }


  /**
   * Compare this selector to another for sorting.
   * Sorts the selectors by weight ascending.
   * @param other - Another StyleSelector
   * @return Negative if this weight is less, positive if greater, zero if equal
   */
  public compare(other: StyleSelector): number {
    return this.weight - other.weight;
  }


  /**
   * Create a copy of this selector with a different ID.
   *
   * @param newID - The new ID for the copy
   * @return A new StyleSelector with the new ID
   */
  public clone(newID?: StyleSelectorID): StyleSelector {
    const cloned = structuredClone(this.props);
    if (newID) {
      cloned.id = newID;
    }
    return new StyleSelector(this.context, cloned);
  }


  /**
   * Convert to a JSON-serializable object.
   * @return  The JSON-serializable representation of this selector
   */
  public toJSON(): StyleSelectorProps {
    return structuredClone(this.props);
  }


  /**
   * Find all matching selectors from a list, sorted by weight.
   *
   * @param selectors - Array or iterable of StyleSelectors
   * @param tags - The feature's tags
   * @param geometry - The feature's geometry type
   * @return Array of matching selectors, sorted by weight ascending (lowest first, highest last)
   */
  public static findAll(selectors: Iterable<StyleSelector>, tags: OsmTags, geometry?: GeometryType): StyleSelector[] {
    const matches: StyleSelector[] = [];

    for (const selector of selectors) {
      if (selector.matches(tags, geometry)) {
        matches.push(selector);
      }
    }

    // Sort by weight ascending
    matches.sort((a, b) => a.compare(b));

    return matches;
  }
}
