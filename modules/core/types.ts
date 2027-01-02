/**
 * Type definitions for the core module.
 * These types represent the application context and system interfaces.
 * @module
 */

import type { Context } from '../Context.ts';

import type { AbstractSystem } from './AbstractSystem.ts';
import type { AssetSystem } from './AssetSystem.ts';
import type { ConfigSystem } from './ConfigSystem.ts';
import type { ConflationSystem } from './ConflationSystem.ts';
import type { DatabaseSystem } from './DatabaseSystem.ts';
import type { DragAndDropSystem } from './DragAndDropSystem.ts';
import type { EditSystem } from './EditSystem.ts';
import type { FilterSystem } from './FilterSystem.ts';
import type { FormulaSystem } from './FormulaSystem.ts';
import type { GraphicsSystem } from './GraphicsSystem.ts';
import type { ImagerySystem } from './ImagerySystem.ts';
import type { KeyboardSystem } from './KeyboardSystem.ts';
import type { LocalizationSystem } from './LocalizationSystem.ts';
import type { LocationSystem } from './LocationSystem.ts';
import type { MapSystem } from './MapSystem.ts';
import type { Map3dSystem } from './Map3dSystem.ts';
import type { NetworkSystem } from './NetworkSystem.ts';
import type { PhotoSystem } from './PhotoSystem.ts';
import type { RapidSystem } from './RapidSystem.ts';
import type { SchedulerSystem } from './SchedulerSystem.ts';
import type { SettingsSystem } from './SettingsSystem.ts';
import type { SchemaSystem } from './SchemaSystem.ts';
import type { SpatialSystem } from './SpatialSystem.ts';
import type { StorageSystem } from './StorageSystem.ts';
import type { StyleSystem } from './StyleSystem.ts';
import type { UiSystem } from './UiSystem.ts';
import type { UploaderSystem } from './UploaderSystem.ts';
import type { UrlHashSystem } from './UrlHashSystem.ts';
import type { ValidationSystem } from './ValidationSystem.ts';
import type { WorkerSystem } from './WorkerSystem.ts';

/** A System class constructor */
export type SystemConstructor = new (context: Context) => AbstractSystem;


/**
 * Container interface for all system instances.
 * Systems are accessed via `context.systems[systemID]`.
 * The index signature allows flexible access by system ID,
 * while specific properties provide type-safe access to known systems.
 */
export interface Systems {
  /** Index signature for flexible system access by ID */
  [key: SystemID]: AbstractSystem | undefined;

  assets?: AssetSystem;
  config?: ConfigSystem;
  conflation?: ConflationSystem;
  database?: DatabaseSystem;
  dragdrop?: DragAndDropSystem;
  editor?: EditSystem;
  filters?: FilterSystem;
  formulas?: FormulaSystem;
  gfx?: GraphicsSystem;
  imagery?: ImagerySystem;
  keyboard?: KeyboardSystem;
  l10n?: LocalizationSystem;
  locations?: LocationSystem;
  map?: MapSystem;
  map3d?: Map3dSystem;
  network?: NetworkSystem;
  photos?: PhotoSystem;
  rapid?: RapidSystem;
  scheduler?: SchedulerSystem;
  settings?: SettingsSystem;
  schema?: SchemaSystem;
  spatial?: SpatialSystem;
  storage?: StorageSystem;
  styles?: StyleSystem;
  ui?: UiSystem;
  uploader?: UploaderSystem;
  urlhash?: UrlHashSystem;
  validator?: ValidationSystem;
  worker?: WorkerSystem;
}
