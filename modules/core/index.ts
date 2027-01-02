/**
 * Core systems module barrel file.
 * Exports all system classes and the systems registry.
 * @module core
 */
import { AbstractSystem } from './AbstractSystem.ts';
import { AssetSystem } from './AssetSystem.ts';
import { ConfigSystem } from './ConfigSystem.ts';
import { ConflationSystem } from './ConflationSystem.ts';
import { DatabaseSystem } from './DatabaseSystem.ts';
import { DragAndDropSystem } from './DragAndDropSystem.ts';
import { EditSystem } from './EditSystem.ts';
import { FilterSystem } from './FilterSystem.ts';
import { FormulaSystem } from './FormulaSystem.ts';
import { GraphicsSystem } from './GraphicsSystem.ts';
import { ImagerySystem } from './ImagerySystem.ts';
import { KeyboardSystem } from './KeyboardSystem.ts';
import { LocalizationSystem } from './LocalizationSystem.ts';
import { LocationSystem } from './LocationSystem.ts';
import { Map3dSystem } from './Map3dSystem.ts';
import { MapSystem } from './MapSystem.ts';
import { NetworkSystem } from './NetworkSystem.ts';
import { PhotoSystem } from './PhotoSystem.ts';
import { RapidSystem } from './RapidSystem.ts';
import { SchedulerSystem } from './SchedulerSystem.ts';
import { SettingsSystem } from './SettingsSystem.ts';
import { SchemaSystem } from './SchemaSystem.ts';
import { SpatialSystem } from './SpatialSystem.ts';
import { StorageSystem } from './StorageSystem.ts';
import { StyleSystem } from './StyleSystem.ts';
import { UiSystem } from './UiSystem.ts';
import { UploaderSystem } from './UploaderSystem.ts';
import { UrlHashSystem } from './UrlHashSystem.ts';
import { ValidationSystem } from './ValidationSystem.ts';
import { WorkerSystem } from './WorkerSystem.ts';

export {
  AbstractSystem,
  AssetSystem,
  ConfigSystem,
  ConflationSystem,
  DatabaseSystem,
  DragAndDropSystem,
  EditSystem,
  FilterSystem,
  FormulaSystem,
  GraphicsSystem,
  ImagerySystem,
  KeyboardSystem,
  LocalizationSystem,
  LocationSystem,
  Map3dSystem,
  MapSystem,
  NetworkSystem,
  PhotoSystem,
  RapidSystem,
  SchedulerSystem,
  SettingsSystem,
  SchemaSystem,
  SpatialSystem,
  StorageSystem,
  StyleSystem,
  UiSystem,
  UploaderSystem,
  UrlHashSystem,
  ValidationSystem,
  WorkerSystem
};

// Re-export types from types.ts for convenience
import type { SystemConstructor } from './types.ts';
export type { Systems, SystemConstructor } from './types.ts';

/**
 * Registry interface for available systems.
 * Contains a Map of system IDs to their constructor functions.
 * Systems in the `available` collection will be instantiated at init time.
 */
interface SystemRegistry {
  /** Map of system IDs to their constructors - systems here will be instantiated at init time */
  available: Map<SystemID, SystemConstructor>;
}

/**
 * Registry of available systems.
 * At init time, Context will instantiate any systems in the 'available' collection.
 */
export const systems: SystemRegistry = {
  available: new Map<SystemID, SystemConstructor>()
};

systems.available.set('assets', AssetSystem);
systems.available.set('config', ConfigSystem);
systems.available.set('conflation', ConflationSystem);
systems.available.set('database', DatabaseSystem);
systems.available.set('dragdrop', DragAndDropSystem);
systems.available.set('editor', EditSystem);
systems.available.set('filters', FilterSystem);
systems.available.set('formulas', FormulaSystem);
systems.available.set('gfx', GraphicsSystem);
systems.available.set('imagery', ImagerySystem);
systems.available.set('keyboard', KeyboardSystem);
systems.available.set('l10n', LocalizationSystem);
systems.available.set('locations', LocationSystem);
systems.available.set('map', MapSystem);
systems.available.set('map3d', Map3dSystem);
systems.available.set('network', NetworkSystem);
systems.available.set('photos', PhotoSystem);
systems.available.set('rapid', RapidSystem);
systems.available.set('scheduler', SchedulerSystem);
systems.available.set('settings', SettingsSystem);
systems.available.set('schema', SchemaSystem);
systems.available.set('spatial', SpatialSystem);
systems.available.set('storage', StorageSystem);
systems.available.set('styles', StyleSystem);
systems.available.set('ui', UiSystem);
systems.available.set('uploader', UploaderSystem);
systems.available.set('urlhash', UrlHashSystem);
systems.available.set('validator', ValidationSystem);
systems.available.set('worker', WorkerSystem);
