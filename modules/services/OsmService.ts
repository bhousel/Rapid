import { AbstractSystem } from '../core/AbstractSystem.ts';
import { JXON } from '../util/jxon.ts';
import { OsmEntity, MarkerData } from '../data/index.ts';
import { osmAuth } from 'osm-auth';
import { osmServiceListeners } from './OsmService.worker.ts';
import { unpackElements } from '../data/parsers/packElements.ts';
import { Extent } from '../geo/Extent.ts';
import { numClamp } from '../geo/number.ts';
import { projWgs84ToWorld, projWorldToWgs84 } from '../geo/proj.ts';
import { Tiler } from '../geo/Tiler.ts';
import { WORLD_SIZE } from '../geo/constants.ts';
import { utilArrayChunk, utilArrayUniq } from '../util/array.ts';
import { utilQsString } from '../util/string.ts';

import type { Context } from '../Context.ts';
import type { EntityType } from '../data/types.ts';
import type { FetchEnvelope } from '../util/fetch_response.ts';
import type { MarkerProps } from '../data/MarkerData.ts';
import type { OsmChangeset, OsmChanges } from '../data/OsmChangeset.ts';
import type { ParserDataType, ParserOptions, ParserResult, ParsedApi, ParsedChangeset, ParsedData, ParsedPolicy } from '../data/parsers/types.ts';
import type { Tile, Vec2, Vec3 } from '../geo/types.ts';


/**
 * The OSM single-key preference routes (`PUT|DELETE /api/0.6/user/preferences/:preference_key`)
 * expose the key as a Rails route param constrained to `[^/.?]+`, so a key containing `.` (or
 * `/`, `?`) can't be addressed — the route stops at the first dot and the request 404s.
 * Percent-encoding the dot doesn't help, because the OSM front-end normalizes `%2E` back to `.`
 * before routing.  As a workaround we substitute `.` with `~` for the stored/URL key: `~` is a
 * URL-safe unreserved character (never percent-encoded by `encodeURIComponent`, never
 * path-normalized) that no known preference key uses, so the mapping is reversible.
 *
 * Callers always pass and receive normal dotted keys — this substitution is transparent
 * (applied on single-key write, reversed when reading preferences back).
 * @param key - the caller-facing (dotted) key
 * @return  the on-the-wire / stored key
 */
function encodePreferenceKey(key: string): string {
  return key.startsWith('rapid.settings') ? key.replace(/\./g, '~') : key;
}

/**
 * Inverse of `encodePreferenceKey`: maps a stored `~` back to `.`.
 * Only Rapid's own keys are decoded; other applications' keys may contain a `~` of their own.
 * @param key - the stored key
 * @return  the caller-facing (dotted) key
 */
function decodePreferenceKey(key: string): string {
  return key.startsWith('rapid~settings') ? key.replace(/~/g, '.') : key;
}

/**
 * How long (ms) to wait for a changeset upload. A large upload can take the server longer than
 * NetworkSystem's default 30 s, and giving up early leaves us not knowing whether it went through.
 */
const UPLOAD_TIMEOUT = 5 * 60 * 1000;

/**
 * The most tiles on the wanted list (see `loadTileAtLoc`). When it's full, the ones furthest from the
 * view give way. It's also the most that one thing should want at once (see `maxWantedTiles`).
 */
const MAX_WANTED_TILES = 50;
/** How many wanted tiles are requested at a time, while the view's own tiles aren't loading. */
const MAX_WANTED_INFLIGHT = 4;
/** A wanted tile that nothing has asked for again in this long (ms) is dropped from the list. */
const WANTED_EXPIRE_MS = 30 * 1000;
/** After a wanted tile's request fails, it waits this long (ms) before it's tried again, doubling each time. */
const WANTED_RETRY_MS = 2 * 1000;
/**
 * The deepest zoom that a tile with too many nodes for one call is split down to (see `_denseTiles`).
 * A zoom-20 tile is about 40 m across at the equator.
 */
const MAX_SPLIT_ZOOM = 20;


/** Properties specific to OSM note markers */
export interface OsmNoteProps extends MarkerProps {
  /** API URL for the note */
  url?: string;
  /** API URL for commenting on the note */
  comment_url?: string;
  /** API URL for closing the note */
  close_url?: string;
  /** ISO date string when the note was created */
  date_created?: string;
  /** Current status of the note (e.g. 'open', 'closed') */
  status?: string;
  /** Array of comment objects on the note */
  comments?: any[];
  /** Unsaved comment text being composed */
  newComment?: string;
}

/** An OSM note MarkerData with typed props */
export type OsmNote = MarkerData<OsmNoteProps>;

/** Rate limit information */
interface RateLimitInfo {
  /** Timestamp (ms) when the rate limit was imposed */
  start: number;
  /** Duration of the rate limit in seconds */
  duration: number;
  /** Remaining seconds until the rate limit expires */
  remaining: number;
  /** Elapsed seconds since the rate limit started */
  elapsed: number;
}

/** A tile that something needs, wherever the view is (see `OsmService.loadTileAtLoc`) */
interface WantedTile {
  /** The tile */
  tile: Tile;
  /** Called with the tile's data, as `loadTile` does (the latest caller's) */
  callback: Errback | null;
  /** When it was last asked for (ms since the epoch) */
  askedAt: number;
  /** How many times in a row its request failed */
  failures: number;
  /** Not requested again before this time (ms since the epoch), after a failure */
  retryAt: number;
}

/** Cache for tile loading state */
interface TileCache {
  /** Last viewport version number used for tile loading */
  lastv: number | null;
}

/** Cache for note loading state */
interface NoteCache {
  /** Last viewport version number used for note loading */
  lastv: number | null;
  /** Set of tile IDs pending note loading */
  toLoad: Set<string>;
  /** Map of note IDs to their closed status */
  closed: Record<string, boolean>;
}

/** Cache for user data */
interface UserCache {
  /** Set of user IDs pending loading */
  toLoad: Set<string>;
  /** Map of user IDs to cached user data */
  user: Record<string, any>;
}

/** Changeset tracking state */
interface ChangesetState {
  /** The ID of the currently open changeset */
  openChangesetID?: string | null;
}

/** Options for note queries */
interface NoteOptions {
  /** Maximum number of notes to return */
  limit?: number;
  /** Number of days since closure to include (0 = only open notes) */
  closed?: number;
}

/** Options passed to `switchAsync()` */
interface SwitchOptions {
  /** OSM website URL to switch to */
  url: string;
  /** OSM API URL to switch to */
  apiUrl: string;
  [key: string]: any;
}

/** Capabilities result */
interface CapabilitiesResult {
  /** Raw OSM capabilities response data */
  osm: Record<string, unknown>;
  /** Parsed API capability details (e.g. max way nodes, bounding box limits) */
  api: ParsedApi | undefined;
  /** Parsed imagery policy details (e.g. blocklists) */
  policy: ParsedPolicy | undefined;
}

/** Caches object for get/set */
interface CachesObject {
  /** Tile loading cache */
  tile?: TileCache;
  /** Note loading cache */
  note?: NoteCache;
  /** User data cache */
  user?: UserCache;
}

/**
 * `OsmService` connects to the OpenStreetMap editing API to perform queries,
 *  fetch data, upload changesets, and more.
 * @see https://wiki.openstreetmap.org/wiki/API
 *
 * Events available:
 * - 'apistatuschange'
 * - 'authLoading'
 * - 'authDone'
 * - 'authchange'
 */
export class OsmService extends AbstractSystem {

  /** Whether to prefer JSON over XML when communicating with the OSM API */
  public preferJSON: boolean;

  /** Maximum number of nodes allowed in a single way (from API capabilities) */
  protected _maxWayNodes: number;
  /** Regex patterns for imagery sources blocked by OSM policy */
  protected _imageryBlocklists: RegExp[];
  /** Base URL of the OSM website (e.g. 'https://www.openstreetmap.org') */
  protected _wwwroot: string;
  /** Base URL of the OSM API (e.g. 'https://api.openstreetmap.org') */
  protected _apiroot: string;
  /** Cache for tile loading state */
  protected _tileCache: TileCache;
  /**
   * The tiles that something needs, wherever the view is, by request ID: they're loaded after the
   * view's own tiles, nearest the view first (see `loadTileAtLoc`).
   */
  protected _wanted: Map<RequestID, WantedTile>;
  /** The requests for wanted tiles that are in flight: a change of view doesn't abort these */
  protected _wantedInflight: Set<RequestID>;
  /**
   * The tiles that hold more nodes than the API returns in one call (it answers 400, "You requested
   * too many nodes"). Each is loaded as its four children instead, and so on down to `MAX_SPLIT_ZOOM`.
   */
  protected _denseTiles: Set<TileID>;
  /** Cache for note loading state */
  protected _noteCache: NoteCache;
  /** Cache for user data */
  protected _userCache: UserCache;
  /** Changeset tracking state */
  protected _changeset: ChangesetState;
  /** Tiler used to compute which tiles to load for the current viewport */
  protected _tiler: Tiler;
  /** Incrementing ID that changes on connection reset (invalidates in-flight requests) */
  protected _connectionID: number;
  /** Zoom level at which map data tiles are loaded */
  protected _tileZoom: number;
  /** Zoom level at which note tiles are loaded */
  protected _noteZoom: number;
  /** Current API status string ('online', 'readonly', 'offline', 'error'), or null */
  protected _apiStatus: string | null;
  /** Current rate limiting info, or null if not rate-limited */
  protected _rateLimit: RateLimitInfo | null;
  /** The timer that ends the rate limit when there's no scheduler to do it (see `setRateLimit`) */
  protected _rateLimitTimeout: ReturnType<typeof setTimeout> | null;
  /** Cached list of the authenticated user's changesets, or null */
  protected _userChangesets: any[] | null;
  /** Cached details of the authenticated user, or null */
  protected _userDetails: any | null;
  /** Cached preferences of the authenticated user, or null */
  protected _userPreferences: Record<string, string> | null;
  /** The `osm-auth` instance used for OAuth2 authentication */
  protected _oauth: osmAuth;


  /**
   * @param context - Global shared application context
   */
  public constructor(context: Context) {
    super(context);
    this.id = 'osm';
    this.requiredDependencies = new Set<SystemID>(['network', 'spatial']);
    this.optionalDependencies = new Set<SystemID>(['editor', 'gfx', 'l10n', 'locations', 'scheduler', 'worker']);

    // Some defaults that we will replace with whatever we fetch from the OSM API capabilities result.
    this._maxWayNodes = 2000;
    this._imageryBlocklists = [/.*\.google(apis)?\..*\/(vt|kh)[\?\/].*([xyz]=.*){3}.*/];
    this._wwwroot = 'https://www.openstreetmap.org';
    this._apiroot = 'https://api.openstreetmap.org';

    // Rapid supports both XML and JSON when talking to the OSM API.
    // @see https://wiki.openstreetmap.org/wiki/OSM_JSON
    // @see https://wiki.openstreetmap.org/wiki/OSM_XML
    // Using JSON can be much more efficient because it avoids the overhead
    // of parsing and creating a Document and DOM objects.
    this.preferJSON = true;

    this._tileCache = {} as TileCache;
    this._wanted = new Map<RequestID, WantedTile>();
    this._wantedInflight = new Set<RequestID>();
    this._denseTiles = new Set<TileID>();
    this._noteCache = {} as NoteCache;
    this._userCache = {} as UserCache;
    this._changeset = {};

    this._tiler = new Tiler();
    this._connectionID = 0;
    this._tileZoom = 16;
    this._noteZoom = 12;
    this._apiStatus = null;
    this._rateLimit = null;
    this._rateLimitTimeout = null;

    this._userChangesets = null;
    this._userDetails = null;
    this._userPreferences = null;

    // Ensure methods used as callbacks always have `this` bound correctly.
    this._authLoading = this._authLoading.bind(this);
    this._authDone = this._authDone.bind(this);
    this._authInterceptor = this._authInterceptor.bind(this);
    this.reloadApiStatus = this.reloadApiStatus.bind(this);
    this.deferredReloadApiStatus = this.deferredReloadApiStatus.bind(this);

    // Calculate the deafult OAuth2 `redirect_uri`.
    // - `redirect_uri` should be a page that the authorizing server (e.g. `openstreetmap.org`)
    //   can redirect the user back to as the final step in the OAuth2 handshake.
    // - By convention we redirect back to a file `land.html` on the same server that Rapid is served from.
    // - The `redirect_uri` value can be overridden by an option to `switchAsync()`.
    // - Because OAuth2 requires applications to register their allowable `redirect_uri` values,
    //   there is a short list of `redirect_uris` that will work. Redirecting anywhere else will
    //   result in "The requested redirect uri is malformed or doesn't match client redirect URI".
    // This means:
    // - If you have a custom Rapid installed somewhere, you will need to register your own
    //   OAuth2 application on `openstreetmap.org` for it.
    // - If your custom Rapid installation wants to use OSM's dev server 'api06.dev.openstreetmap.org',
    //   you will need to register a custom application on their dev server too.
    // - For more info see:  https://github.com/osmlab/osm-auth?tab=readme-ov-file#registering-an-application
    let redirect_uri: string, origin: string, pathname: string;
    try {
      origin = globalThis.location.origin;
      pathname = globalThis.location.pathname;
    } catch (e) {  // test environment, no window?
      origin = 'https://127.0.0.1';
      pathname = '/';
    }

    // Anything served from `https://mapwith.ai` or `https://rapideditor.org`,
    // redirect to the common `/rapid/land.html` on that same origin
    if (/^https:\/\/(mapwith\.ai|rapideditor\.org)/i.test(origin)) {
      redirect_uri = `${origin}/rapid/land.html`;

    // Local testing, redirect to `dist/land.html`
    } else if (/^https?:\/\/127\.0\.0\.1:?\d*?/i.test(origin)) {
      redirect_uri = `${origin}/dist/land.html`;

    // Pick a reasonable default, expect a `land.html` file to exist in the same folder as `index.html`.
    // You'll need to register your own OAuth2 application, our OAuth2 application won't redirect to your origin.
    } else {
      const path = pathname.split('/');
      if (path.at(-1)?.includes('.')) {   // looks like a filename, like `index.html`
        path.pop();                      // we want the path without that file
        pathname = path.join('/') || '/';
      }
      if (pathname.charAt(pathname.length - 1) !== '/') {
        pathname += '/';   // make sure it ends with '/'
      }
      redirect_uri = `${origin}${pathname}land.html`;
    }

    this._oauth = new osmAuth({
      url: this._wwwroot,
      apiUrl: this._apiroot,
      client_id: 'O3g0mOUuA2WY5Fs826j5tP260qR3DDX7cIIE2R2WWSc',
      scope: 'read_prefs write_prefs write_api read_gpx write_notes',
      redirect_uri: redirect_uri,
      loading: this._authLoading,
      done: this._authDone
    });
  }


  /**
   * Called after all core objects have been constructed.
   * @return  Promise resolved when this component has completed initialization
   */
  public initAsync(): Promise<void> {
    if (this._initPromise) return this._initPromise;

    const context = this.context;
    const network = context.systems.network!;
    const worker = context.systems.worker;

    return this._initPromise = super.initAsync()
      .then(() => {
        network.addRequestInterceptor(this._authInterceptor);

        // Register listeners for worker dispatch (and main-thread fallback)
        for (const [listenerID, listener] of Object.entries(osmServiceListeners)) {
          worker?.registerListener(listenerID, listener);
        }
      })
      .then(() => this.resetAsync());
  }


  /**
   * Called after all core objects have been initialized.
   * @return  Promise resolved when this component has completed startup
   */
  public startAsync(): Promise<void> {
    if (this._startPromise) return this._startPromise;

    return this._startPromise = super.startAsync()
      .then(() => this.reloadApiStatus());  /* good time to check on the API */
  }


  /**
   * Called after completing an edit session to reset any internal state
   * @return  Promise resolved when this component has completed resetting
   */
  public resetAsync(): Promise<void> {
    this._connectionID++;
    this._apiStatus = null;
    this._rateLimit = null;

    const context = this.context;
    const network = context.systems.network!;
    const scheduler = context.systems.scheduler;   // optional
    const spatial = context.systems.spatial!;

    // No rate limit, so nothing to do when its time is up
    scheduler?.cancel('osm-rate-limit-ended');
    if (this._rateLimitTimeout) {
      globalThis.clearTimeout(this._rateLimitTimeout);
      this._rateLimitTimeout = null;
    }

    this._tileCache = { lastv: null };
    this._wanted.clear();
    this._wantedInflight.clear();
    this._denseTiles.clear();
    this._noteCache = { lastv: null, toLoad: new Set<string>(), closed: {} };
    this._userCache = { toLoad: new Set<string>(), user: {} };
    this._changeset = {};

    network.clearMatching(id => id.startsWith('osm-'));
    spatial.clearMatching(id => id.startsWith('osm-'));

    return Promise.resolve();
  }


  /**
   * Switch connection and credentials, and reset.
   * If the `newOptions` contains an 'access_token', the user is considered preauthenticated.
   * @param newOptions
   * @return  Promise resolved when this component has completed resetting
   */
  public switchAsync(newOptions: SwitchOptions): Promise<void> {
    const context = this.context;
    const gfx = context.systems.gfx;

    this._wwwroot = newOptions.url;
    this._apiroot = newOptions.apiUrl;

    // These must be reloaded after we switch servers.
    this._userChangesets = null;
    this._userDetails = null;
    this._userPreferences = null;
    // apistatus, ratelimit, connectionID are all reset by `resetAsync` below.

    // Copy the existing options, which don't include 'access_token'.
    // (if we did preauth, access_token won't work on a different server)
    this._oauth.options({ ...this._oauth.options(), ...newOptions });

    return this.resetAsync()
      .then(() => {
        this.reloadApiStatus();
        if (this.authenticated()) {  // if `newOptions` has preauthenticated the user,
          this.loadCurrentUserDataAsync();  // eagerly load the details and preferences
        }

        gfx?.immediateRedraw();
        this.emit('authchange');
      });
  }


  /** The current connection ID (incremented on each reset to invalidate in-flight requests)
   * @return  The current connection ID
   */
  public get connectionID(): number {
    return this._connectionID;
  }

  /** The base URL of the OSM API
   * @return  Base URL string (e.g. `'https://api.openstreetmap.org'`)
   */
  public get apiroot(): string {
    return this._apiroot;
  }

  /** The base URL of the OSM website
   * @return  Base URL string (e.g. `'https://www.openstreetmap.org'`)
   */
  public get wwwroot(): string {
    return this._wwwroot;
  }

  /** Regex patterns for imagery sources blocked by OSM policy
   * @return  Array of blocklist regex patterns
   */
  public get imageryBlocklists(): RegExp[] {
    return this._imageryBlocklists;
  }

  /** The maximum number of nodes a single way can have
   * @return  Maximum node count per way
   */
  public get maxWayNodes(): number {
    return this._maxWayNodes;
  }


  /**
   * Returns the OSM website URL for a given changeset
   * @param changesetID - The changeset ID
   * @return  The changeset page URL
   */
  public changesetURL(changesetID: string | number): string {
    return `${this._wwwroot}/changeset/${changesetID}`;
  }


  /**
   * Returns the OSM website URL for the changeset history view at a given location
   * @param center - Map center as `[lon, lat]`
   * @param zoom - Map zoom level
   * @return  The changeset history URL
   */
  public changesetsURL(center: Vec2, zoom: number): string {
    const precision = Math.max(0, Math.ceil(Math.log(zoom) / Math.LN2));
    return this._wwwroot + '/history#map=' +
      Math.floor(zoom) + '/' +
      center[1].toFixed(precision) + '/' +
      center[0].toFixed(precision);
  }


  /**
   * Returns the OSM website URL for a given entity
   * @param entity - The OSM entity
   * @return  The entity page URL
   */
  public entityURL(entity: OsmEntity): string {
    const entityID = entity.osmId();
    return `${this._wwwroot}/${entity.type}/${entityID}`;
  }


  /**
   * Returns the OSM website URL for the history of a given entity
   * @param entity - The OSM entity
   * @return  The entity history page URL
   */
  public historyURL(entity: OsmEntity): string {
    const entityID = entity.osmId();
    return `${this._wwwroot}/${entity.type}/${entityID}/history`;
  }


  /**
   * Returns the OSM website URL for a given user's profile
   * @param username - The OSM username
   * @return  The user profile page URL
   */
  public userURL(username: string): string {
    return `${this._wwwroot}/user/${username}`;
  }


  /**
   * Returns the OSM website URL for a given note
   * @param note - The note marker data
   * @return  The note page URL
   */
  public noteURL(note: MarkerData): string {
    return `${this._wwwroot}/note/${note.id}`;
  }


  /**
   * Returns the OSM website URL for reporting a given note
   * @param note - The note marker data
   * @return  The note report URL
   */
  public noteReportURL(note: MarkerData): string {
    return `${this._wwwroot}/reports/new?reportable_type=Note&reportable_id=${note.id}`;
  }


  /**
   * Generic method to load data from the OSM API.
   * Can handle either auth or unauth calls.
   *
   * Fetching and parsing are dispatched to a web worker via the
   * `osmService:fetchAndParse` listener.  The listener returns a
   * discriminated result type (`OsmFetchResult`) so that HTTP error
   * details (status, body text) survive the worker boundary.
   *
   * @param   path - the url path to load data from
   * @param   callback - errback-style callback function to call with results
   * @param   options - parsing options
   * @param   requestID - optional requestID for NetworkSystem tracking
   * @return  the RequestID used for this request
   */
  public loadFromAPI(
    path: string,
    callback: Errback | null,
    options: Partial<ParserOptions> = {},
    requestID?: RequestID
  ): RequestID {
    const context = this.context;
    const network = context.systems.network!;

    const cid = this._connectionID;

    const format: 'json' | 'xml' = path.includes('.json') ? 'json' : 'xml';

    // Accept absolute or relative paths
    const url = /^http/i.test(path) ? path : (this._apiroot + path);
    const computedID = requestID ?? (`GET ${url}` as RequestID);

    network.fetchEnvelope<ParserResult>(url, {
      requestID: computedID,
      listenerID: 'osmService:fetchAndParse',
      listenerData: { format, parserOptions: options },
      resultPriority: 'normal',
    })
      .then((env: FetchEnvelope<ParserResult>) => {
        // The user switched connection while the request was inflight.
        // Ignore content and raise an error.
        if (this._connectionID !== cid) {
          callback?.({ message: 'Connection Switched', status: -1 });
          return;
        }

        if (!env.ok) {
          const { status, statusText, message, body } = env;

          // 400 Bad Request, because the area holds more nodes than one call returns ("You requested
          // too many nodes (limit is 50000)"). Nothing is wrong with the user's credentials or with
          // the API: the caller should ask for smaller areas (see `loadTile`).
          if (status === 400 && /too many nodes/i.test(body ?? '')) {
            callback?.({ message, status, statusText, tooManyNodes: true });
            return;
          }

          // 400 Bad Request, 401 Unauthorized, 403 Forbidden (while logged in)
          // An issue has occurred with the user's credentials.
          // Logout and retry the request..
          const isAuthenticated = this.authenticated();
          if (isAuthenticated && (status === 400 || status === 401 || status === 403)) {
            this.logout();
            this.loadFromAPI(path, callback, options);  // retry
            return;
          }

          // 509 Bandwidth Limit Exceeded, 429 Too Many Requests
          if (status === 509 || status === 429) {
            let duration = 10;  // default 10sec, see if response contains a better value
            const match = (body ?? '').match(/ (\d+) seconds/);
            if (match) {
              duration = parseInt(match[1], 10);
            }
            this.setRateLimit(duration);
            this.deferredReloadApiStatus();  // reload status / raise warning

          // Some other error.. Note that these are not automatically API issues.
          // May be 404 Not Found, etc, but it is worth checking the API status now.
          } else {
            if (this._apiStatus !== 'error') {  // if no error before
              this.deferredReloadApiStatus();   // reload status / raise warning
            }
          }

          callback?.({ message, status, statusText });
          return;
        }

        // Success path — data was fetched and parsed on the worker
        // (A rate limit isn't over because a call succeeded: the API limits downloads of map data,
        // and goes on answering its other calls, like the status check that a rate limit sets off.
        // It's over when its time is up, see `_rateLimitEnded`.)
        if (this._apiStatus === 'error') {   // if had error before
          this.deferredReloadApiStatus();    // reload status / clear warning
        }

        // The worker packed the elements it parsed (see `packElements`)
        const result = env.value;
        if (result.packed) {
          result.data = result.data.concat(unpackElements(result.packed));
          delete result.packed;
        }

        callback?.(null, result);
      })
      .catch((err: any) => {
        if (err.name === 'AbortError') return;  // ok

        // The user switched connection while the request was inflight
        if (this._connectionID !== cid) {
          callback?.({ message: 'Connection Switched', status: -1 });
          return;
        }

        callback?.(err);
      });

    return computedID;
  }


  /**
   * Load a single entity by id (ways and relations use the `/full` call to include
   * nodes and members).  Parent relations are not included, see `loadEntityRelationsAsync`.
   * GET /api/0.6/node/#id
   * GET /api/0.6/[way|relation]/#id/full
   * @param   entityID - the entityID to load
   * @return  Promise resolved with the parsed api results
   */
  public loadEntityAsync(entityID: EntityID): Promise<ParserResult> {
    const type = OsmEntity.type(entityID);    // 'node', 'way', 'relation'
    const osmID = OsmEntity.toOSM(entityID);
    const options = { filter: new Set<ParserDataType>(['node', 'way', 'relation']) };
    const full = (type !== 'node' ? '/full' : '');
    const json = (this.preferJSON ? '.json' : '');

    return new Promise((resolve, reject) => {
      const errback = (err: any, results?: ParserResult): void => {
        if (err) {
          reject(err);
        } else {
          resolve(results!);
        }
      };

      this.loadFromAPI(`/api/0.6/${type}/${osmID}${full}${json}`, errback, options);
    });
  }


  /**
   * Load a single entity with a specific version
   * GET /api/0.6/[node|way|relation]/#id/#version
   * @param   entityID - the entityID to load
   * @param   version - version to load
   * @return  Promise resolved with the parsed api results
   */
  public loadEntityVersionAsync(entityID: EntityID, version: string | number): Promise<ParserResult> {
    const type = OsmEntity.type(entityID);    // 'node', 'way', 'relation'
    const osmID = OsmEntity.toOSM(entityID);
    const options = { filter: new Set<ParserDataType>(['node', 'way', 'relation']) };
    const json = (this.preferJSON ? '.json' : '');

    return new Promise((resolve, reject) => {
      const errback = (err: any, results?: ParserResult): void => {
        if (err) {
          reject(err);
        } else {
          resolve(results!);
        }
      };

      this.loadFromAPI(`/api/0.6/${type}/${osmID}/${version}${json}`, errback, options);
    });
  }


  /**
   * Load the parent relations of a single entity with the given id.
   * (i.e. relations in which the given entity is used).
   * GET /api/0.6/[node|way|relation]/#id/relations
   * @param   entityID - the entityID to get parent relations
   * @return  Promise resolved with the parsed api results
   */
  public loadEntityRelationsAsync(entityID: EntityID): Promise<ParserResult> {
    const type = OsmEntity.type(entityID);
    const osmID = OsmEntity.toOSM(entityID);
    const options = { filter: new Set<ParserDataType>(['relation']) };
    const json = (this.preferJSON ? '.json' : '');

    return new Promise((resolve, reject) => {
      const errback = (err: any, results?: ParserResult): void => {
        if (err) {
          reject(err);
        } else {
          resolve(results!);
        }
      };

      this.loadFromAPI(`/api/0.6/${type}/${osmID}/relations${json}`, errback, options);
    });
  }


  /**
   * Load multiple elements in chunks.
   * Unlike `loadEntityAsync`, child nodes and members are not fetched automatically.
   * GET /api/0.6/[nodes|ways|relations]?#parameters
   * @param   entityIDs - the entityIDs to load
   * @return  Promise resolved with an Array of entity details
   */
  public loadMultipleAsync(entityIDs: EntityID[]): Promise<ParsedData[]> {
    const loaded: ParsedData[] = [];
    const toLoad = {} as Record<EntityType, Set<string>>;

    // Group entityIDs into sets by their type
    for (const entityID of entityIDs) {
      const k = OsmEntity.type(entityID) as EntityType;
      if (!k) continue;
      let set = toLoad[k];
      if (!set) {
        set = toLoad[k] = new Set<string>();
      }
      set.add(OsmEntity.toOSM(entityID));  // just the number
    }

    const promises: Promise<void>[] = [];
    for (const k of ['node', 'way', 'relation'] as const) {
      const set = toLoad[k];
      if (!set) continue;

      const chunks = utilArrayChunk(Array.from(set), 150);
      for (const chunk of chunks) {
        const prom = new Promise<void>(resolve => {
          const errback = (err: any, results?: ParserResult): void => {
            // ignore errors here
            loaded.push(...(results?.data || []));
            resolve();
          };

          const type = k + 's';   // nodes, ways, relations
          const options = { filter: new Set<ParserDataType>([k]) };
          const json = (this.preferJSON ? '.json' : '');
          this.loadFromAPI(`/api/0.6/${type}${json}?${type}=` + chunk.join(), errback, options);
        });

        promises.push(prom);
      }
    }

    return Promise.all(promises)
      .then(() => loaded);
  }


  /**
   * Load multiple elements at the given versions, in chunks.
   * Like `loadMultipleAsync`, child nodes and members are not fetched automatically.
   * The API answers 404 for a whole request if any version in it is missing or redacted, so a
   * chunk that fails that way is split in half and tried again, until only those are left out.
   * GET /api/0.6/[nodes|ways|relations]?#parameters   (e.g. `nodes=123v4,456v2,789`)
   * @param   versions - the version to load for each entityID (`undefined` or `null` loads the current version)
   * @return  Promise resolved with an Array of entity details (versions that can't be found are left out)
   * @throws  Rejects if a request fails for any other reason, e.g. the API can't be reached
   */
  public loadEntityVersionsAsync(versions: Map<EntityID, Nullable<number>>): Promise<ParsedData[]> {
    const loaded: ParsedData[] = [];
    const toLoad = {} as Record<EntityType, string[]>;

    // Group into lists by type, of the OSM ids with their versions, e.g. '123v4'
    for (const [entityID, version] of versions) {
      const k = OsmEntity.type(entityID) as EntityType;
      if (!k) continue;
      const osmID = OsmEntity.toOSM(entityID);
      toLoad[k] ??= [];
      toLoad[k].push(version ? `${osmID}v${version}` : osmID);
    }

    const _loadAsync = (k: 'node' | 'way' | 'relation', ids: string[]): Promise<void> => {
      return new Promise<void>((resolve, reject) => {
        const errback = (err: any, results?: ParserResult): void => {
          if (!err) {
            loaded.push(...(results?.data ?? []));
            resolve();
          } else if (err.status === 404 && ids.length > 1) {   // something in here can't be found, split and retry
            const mid = Math.ceil(ids.length / 2);
            Promise.all([_loadAsync(k, ids.slice(0, mid)), _loadAsync(k, ids.slice(mid))])
              .then(() => resolve())
              .catch(reject);
          } else if (err.status === 404) {   // this one can't be found, leave it out
            resolve();
          } else {
            reject(err);
          }
        };

        const type = k + 's';   // nodes, ways, relations
        const options = { filter: new Set<ParserDataType>([k]) };
        const json = (this.preferJSON ? '.json' : '');
        this.loadFromAPI(`/api/0.6/${type}${json}?${type}=` + ids.join(), errback, options);
      });
    };

    // In id order, so the same versions make the same requests, whatever order the map had them in
    const byID = (a: string, b: string): number => parseInt(a, 10) - parseInt(b, 10);

    const promises: Promise<void>[] = [];
    for (const k of ['node', 'way', 'relation'] as const) {
      for (const chunk of utilArrayChunk((toLoad[k] ?? []).sort(byID), 150)) {
        promises.push(_loadAsync(k, chunk));
      }
    }

    return Promise.all(promises)
      .then(() => loaded);
  }


  /**
   * Load a given user by id.
   * Note that this call requires an auth connection and will return a cached result if unauth.
   * GET /api/0.6/user/#id
   * @param   userID - the userID to load
   * @return  Promise resolved with the user details
   */
  public loadUserAsync(userID: string | number): Promise<any> {
    const uid = userID.toString();

    // First, try to resolve to a cached result
    const user = this._userCache.user[uid];
    if (user || !this.authenticated()) {   // require auth
      this._userCache.toLoad.delete(uid);
      if (user) {
        return Promise.resolve(user);
      } else {
        return Promise.reject(new Error(`User ${uid} not found`));
      }
    }

    return new Promise((resolve, reject) => {
      const errback = (err: any, results?: ParserResult): void => {
        if (err) {
          reject(err);
        } else {
          const user = (results?.data || []).find(d => (d as any).id === uid);
          if (user) {
            this._userCache.user[uid] = user;
            resolve(user);
          } else {
            reject(new Error(`User ${uid} not found`));
          }
        }
      };

      const options = { filter: new Set<ParserDataType>(['user']) };
      const json = (this.preferJSON ? '.json' : '');
      this.loadFromAPI(`/api/0.6/user/${uid}${json}`, errback, options);
    });
  }


  /**
   * Load multiple users in chunks.
   * Note that this call requires an auth connection and will return a cached result if unauth.
   * GET /api/0.6/users?users=#id1,#id2,...,#idn
   * @param   userIDs - the userIDs to load
   * @return  Promise resolved with an Array of user details
   */
  public loadUsersAsync(userIDs: (string | number)[]): Promise<any[]> {
    const loaded: any[] = [];
    const toLoad: string[] = [];

    // First, collect cached results
    for (const userID of utilArrayUniq(userIDs)) {
      const uid = userID.toString();
      const user = this._userCache.user[uid];
      if (user) {
        loaded.push(user);
      } else {
        toLoad.push(uid);
      }
    }

    if (!toLoad.length || !this.authenticated()) {   // require auth
      return Promise.resolve(loaded);
    }

    const options = { filter: new Set<ParserDataType>(['user']) };
    const json = (this.preferJSON ? '.json' : '');
    const chunks = utilArrayChunk(toLoad, 150);

    const promises: Promise<void>[] = [];
    for (const chunk of chunks) {
      const prom = new Promise<void>(resolve => {
        const errback = (err: any, results?: ParserResult): void => {
          // ignore errors here
          for (const user of (results?.data || [])) {
            this._userCache.user[(user as any).id] = user;
            loaded.push(user);
          }
          resolve();
        };

        this.loadFromAPI(`/api/0.6/users${json}?users=` + chunk.join(), errback, options);
      });
      promises.push(prom);
    }

    return Promise.all(promises)
      .then(() => loaded);
  }


  /**
   * Try to load all extra data for the currently logged in user.
   * This includes user changesets, user details, and user preferences.
   * This method resolves silently on errors instead of rejecting.
   * @return  Promise resolved after all calls have been attempted
   */
  public loadCurrentUserDataAsync(): Promise<void> {
    return this.getUserDetailsAsync()
      .then(() => this.getUserPreferencesAsync())
      .then(() => this.getUserChangesetsAsync())
      .catch(() => () => {})   // ignore errors
      .then(() => { return; });
  }


  /**
   * Get the details of the logged-in user.
   * This call should be done before other calls to get the user's changesets or preferences.
   * GET /api/0.6/user/details
   * @return  Promise resolved with the current logged in user's details
   * @throws  Throws if there is no current logged in user
   */
  public getUserDetailsAsync(): Promise<any> {
    if (!this.authenticated()) {
      this._userDetails = null;
      return Promise.reject(new Error('Not logged in'));
    }

    if (this._userDetails) {
      return Promise.resolve(this._userDetails);
    }

    return new Promise((resolve, reject) => {
      const errback = (err: any, results?: ParserResult): void => {
        if (err) {
          reject(err);
        } else {
          this._userDetails = results!.data[0];
          resolve(this._userDetails);
        }
      };

      const options = { filter: new Set<ParserDataType>(['user']) };
      const json = (this.preferJSON ? '.json' : '');

      this.loadFromAPI(`/api/0.6/user/details${json}`, errback, options);
    });
  }


  /**
   * Get the previous changesets for the logged in user.
   * GET /api/0.6/changesets?user=#id
   * @return  Promise resolved with the current logged in user's previous changesets
   * @throws  Throws if there is no current logged in user
   */
  public getUserChangesetsAsync(): Promise<any[]> {
    if (!this.authenticated()) {
      this._userChangesets = null;
      return Promise.reject(new Error('Not logged in'));
    }
    if (this._userChangesets) {
      return Promise.resolve(this._userChangesets);
    }

    return this.getUserDetailsAsync()
      .then(user => {
        if (!user?.id) {
          this._userChangesets = null;
          return Promise.reject(new Error('No user'));
        }
        return new Promise((resolve, reject) => {
          const errback = (err: any, results?: ParserResult): void => {
            if (err) {
              reject(err);
            } else {
              this._userChangesets = results!.data;
              resolve(this._userChangesets);
            }
          };

          const options = { filter: new Set<ParserDataType>(['changeset']) };
          const json = (this.preferJSON ? '.json' : '');
          this.loadFromAPI(`/api/0.6/changesets${json}?user=${user.id}`, errback, options);
        });
      });
  }


  /**
   * Get the stored preferences for the logged in user.
   * GET /api/0.6/user/preferences
   * @return  Promise resolved with the current logged in user's preferences
   * @throws  Throws if there is no current logged in user
   */
  public getUserPreferencesAsync(): Promise<any> {
    if (!this.authenticated()) {
      this._userPreferences = null;
      return Promise.reject(new Error('Not logged in'));
    }
    if (this._userPreferences) {
      return Promise.resolve(this._userPreferences);
    }

    return new Promise((resolve, reject) => {
      const errback = (err: any, results?: ParserResult): void => {
        if (err) {
          reject(err);
        } else {
          // The raw parsed preference data is available in `results!.data[0]`.
          // Decode our `~`-substituted dots back to normal dotted keys (see `encodePreferenceKey`).
          this._userPreferences = {} as Record<string, string>;
          const parsed: any = results!.data[0];
          const raw: Record<string, unknown> = parsed?.preferences ?? {};
          for (const [rawk, v] of Object.entries(raw)) {
            // Skip Rapid settings keys stored with real dots (written by early development code).
            // The single-key routes can't address them, so they can't be updated or deleted.
            if (rawk.startsWith('rapid.settings')) continue;
            const k = decodePreferenceKey(rawk);
            this._userPreferences[k] = String(v);
          }
          resolve(this._userPreferences);
        }
      };

      const options = { filter: new Set<ParserDataType>(['preferences']) };
      const json = (this.preferJSON ? '.json' : '');
      const path = `/api/0.6/user/preferences${json}`;

      this.loadFromAPI(path, errback, options);
    });
  }


  /**
   * Replace the logged-in user's ENTIRE set of preferences.
   * PUT /api/0.6/user/preferences
   *
   * WARNING: This is a full replace — any preference keys not present in
   * `preferences` will be removed from the server.  Callers that only want to
   * update a subset should read the current preferences first and merge, or use
   * the single-key `putUserPreferenceAsync` / `deleteUserPreferenceAsync` methods.
   *
   * @param  preferences - a Map or Record of key -> value string pairs
   * @return Promise resolved with the `_userPreferences` data when the update has completed
   * @throws Rejects if not logged in, if there are too many preferences, or if a
   *   key/value is empty or exceeds the OSM length limits.
   */
  public putUserPreferencesAsync(
    preferences: Record<string, string> | Map<string, string>
  ): Promise<typeof this._userPreferences> {
    if (!this.authenticated()) {
      return Promise.reject(new Error('Not logged in'));
    }

    const context = this.context;
    const network = context.systems.network!;

    const maxKey = context.maxCharsForTagKey || 255;
    const maxValue = context.maxCharsForTagValue || 255;

    const entries = (preferences instanceof Map) ? [...preferences] : Object.entries(preferences);

// This limit of 150 preferences seems to be a documentation error.
// From what we can tell of the openstreetmap-website code, no such limit exists.
//    if (entries.length > OSM_MAX_PREFERENCES) {
//      return Promise.reject(new Error(`Too many preferences: ${entries.length} (max ${OSM_MAX_PREFERENCES})`));
//    }
    for (const [k, v] of entries) {
      if (k.length < 1 || k.length > maxKey) {
        return Promise.reject(new Error(`Preference key must be 1-${maxKey} chars: ${k}`));
      }
      if (v.length < 1 || v.length > maxValue) {
        return Promise.reject(new Error(`Preference value must be 1-${maxValue} chars for key: ${k}`));
      }
    }

    const requestID = 'osm-preferences-put-all' as RequestID;
    const resource = this._apiroot + '/api/0.6/user/preferences';

    // Build the preferences XML document directly (see the OSM API docs).
    // Values may contain `&`, `<`, quotes (e.g. imagery template URLs), so escape them.
    const escapeXML = (s: string): string =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const body = '<?xml version="1.0" encoding="UTF-8"?>\n<osm>\n<preferences>\n' +
      entries.map(([k, v]) => `<preference k="${escapeXML(encodePreferenceKey(k))}" v="${escapeXML(v)}"/>\n`) +
      '</preferences>\n</osm>';

    return network.fetchRaw(resource, {
      requestID,
      method: 'PUT',
      headers: { 'Content-Type': 'text/xml' },
      body,
      mainThread: true
    })
      .then(response => {
        if (!response.ok) {
          throw new Error(`Failed to update preferences: ${response.status} ${response.statusText}`);
        }
        this._userPreferences = Object.fromEntries(entries);
        return this._userPreferences;
      });
  }


  /**
   * Set a single preference for the logged-in user.
   * PUT /api/0.6/user/preferences/[key]
   * @param  key - the preference key (1-255 chars)
   * @param  value - the preference value (1-255 chars)
   * @return Promise resolved with the `_userPreferences` data when the update has completed
   * @throws Rejects if not logged in or if the key/value is empty or exceeds OSM length limits.
   */
  public putUserPreferenceAsync(key: string, value: string): Promise<typeof this._userPreferences> {
    // Make sure we've first pulled the preferences from the server.
    return this.getUserPreferencesAsync()
      .then(() => {
        const context = this.context;
        const network = context.systems.network!;

        const maxKey = context.maxCharsForTagKey || 255;
        const maxValue = context.maxCharsForTagValue || 255;

        if (typeof key !== 'string' || !key.length) {
          return Promise.reject(new Error('Preference key is required'));
        }
        if (key.length > maxKey) {
          return Promise.reject(new Error(`Preference key too long (max ${maxKey}): ${key}`));
        }
        if (typeof value !== 'string' || value.length < 1) {
          return Promise.reject(new Error(`Preference value is required for key: ${key}`));
        }
        if (value.length > maxValue) {
          return Promise.reject(new Error(`Preference value too long (max ${maxValue}) for key: ${key}`));
        }
        const currVal = this._userPreferences![key];
        if (currVal === value) {
          return Promise.resolve(this._userPreferences);  // nothing to do
        }

        const encodedKey = encodeURIComponent(encodePreferenceKey(key));
        const requestID = `osm-preference-put-${encodedKey}` as RequestID;
        const resource = `${this._apiroot}/api/0.6/user/preferences/${encodedKey}`;

        return network.fetchRaw(resource, {
          requestID,
          method: 'PUT',
          headers: { 'Content-Type': 'text/plain' },
          body: value,
          mainThread: true
        })
          .then(response => {
            if (!response.ok) {
              throw new Error(`Failed to set preference '${key}': ${response.status} ${response.statusText}`);
            }
            if (this._userPreferences) {     // success - update the local copy
              this._userPreferences[key] = value;
            }
            return this._userPreferences;
          });
      });
  }


  /**
   * Delete a single preference for the logged-in user.
   * DELETE /api/0.6/user/preferences/[key]
   * A missing key (404) is treated as success, since the desired end state is the same.
   * @param  key - the preference key to delete
   * @return Promise resolved with the `_userPreferences` data when the update has completed
   * @throws Rejects if not logged in.
   */
  public deleteUserPreferenceAsync(key: string): Promise<typeof this._userPreferences> {
    // Make sure we've first pulled the preferences from the server.
    return this.getUserPreferencesAsync()
      .then(() => {
        if (typeof key !== 'string' || !key.length) {
          return Promise.reject(new Error('Preference key is required'));
        }
        if (!this._userPreferences![key]) {
          return Promise.resolve(this._userPreferences);  // nothing to do
        }

        const network = this.context.systems.network!;
        const encodedKey = encodeURIComponent(encodePreferenceKey(key));
        const requestID = `osm-preference-delete-${encodedKey}` as RequestID;
        const resource = `${this._apiroot}/api/0.6/user/preferences/${encodedKey}`;

        return network.fetchRaw(resource, {
          requestID,
          method: 'DELETE',
          mainThread: true
        })
          .then(response => {
            if (!response.ok && response.status !== 404) {
              throw new Error(`Failed to delete preference '${key}': ${response.status} ${response.statusText}`);
            }
            // Keep the cached preferences current (if we've pulled them).
            if (this._userPreferences) {     // success - update the local copy
              delete this._userPreferences[key];
            }
            return this._userPreferences;
          });
    });
  }


  /**
   * Fetch the API capabilities information.
   * GET /api/capabilities
   *
   * The status will be one of:
   *   'online'      - working normally
   *   'readonly'    - reachable but readonly
   *   'offline'     - reachable but offline
   *   'error'       - unreachable / network issue
   *   'ratelimit'   - rate limit detected
   *
   * see: https://wiki.openstreetmap.org/wiki/API_v0.6#Response
   * @return  Promise resolved with the API status information
   */
  public getCapabilitiesAsync(): Promise<CapabilitiesResult> {
    return new Promise((resolve, reject) => {
      const errback = (err: any, results?: ParserResult): void => {
        if (err?.message === 'Connection Switched') {  // If connection was just switched,
          this._apiStatus = null;                      // reset cached status and try again
          this._rateLimit = null;
          this.getCapabilitiesAsync().then(resolve, reject);

        } else if (err) {
          this._apiStatus = 'error';
          reject(err);

        } else {
          const api = results!.data.find(d => d.type === 'api') as ParsedApi | undefined;
          const policy = results!.data.find(d => d.type === 'policy') as ParsedPolicy | undefined;

          // Set status - 'ratelimit' while one is on, otherwise 'online', 'readonly', or 'offline'
          this._apiStatus = this.getRateLimit() ? 'ratelimit' : ((api as any)?.status?.api || 'online');

          // Update max nodes per way
          const maxWayNodes = (api as any)?.waynodes?.maximum || 2000;
          if (maxWayNodes && isFinite(maxWayNodes)) {
            this._maxWayNodes = maxWayNodes;
          }

          // Update imagery blocklists
          const blocklist = policy?.imagery?.blacklist || [];
          if (blocklist.length) {
            this._imageryBlocklists = blocklist;
          }

          resolve({ osm: results!.osm, api: api, policy: policy });
        }
      };

      const options = { filter: new Set<ParserDataType>(['api', 'policy']) };
      const json = (this.preferJSON ? '.json' : '');
      const path = `/api/capabilities${json}`;  // note, no '0.6'

      this.loadFromAPI(path, errback, options);
    });
  }


  /**
   * Calls `getCapabilitiesAsync` and emits an `apistatuschange` event if the returned
   * status differs from the cached status.
   *
   * The status will be one of:
   *   'online'    - working normally
   *   'readonly'  - reachable but readonly
   *   'offline'   - reachable but offline
   *   'error'     - unreachable / network issue
   *   'ratelimit' - rate limit detected
   */
  public reloadApiStatus(): void {
    const startStatus = this._apiStatus;
    this.getCapabilitiesAsync()
      .then(() => {
        const currStatus = this._apiStatus;
        if (currStatus !== startStatus) {
          this.emit('apistatuschange', currStatus);
        }
      });
  }

  /**
   * Uses `throttle` to avoid checking the API status too frequently
   */
  public deferredReloadApiStatus(): void {
    const scheduler = this.context.systems.scheduler;
    if (scheduler) {
      scheduler.throttle('osm-reload-api-status', () => this.reloadApiStatus(), { ms: 500 });
    } else {
      this.reloadApiStatus();
    }
  }


  /**
   * Create a new changeset on the OSM API, or reuse an existing open one.
   * PUT /api/0.6/changeset/create
   * @param  changeset - the changeset to create
   * @param  callback - errback-style callback called with the updated changeset
   */
  public createChangeset(changeset: OsmChangeset, callback: Errback): void {
    if (this._isChangesetInflight()) {
      return callback({ message: 'Changeset already inflight', status: -2 });
    } else if (!this.authenticated()) {
      return callback({ message: 'Not Authenticated', status: -3 });
    }

    const context = this.context;
    const network = context.systems.network!;

    const createdChangeset = (err: any, changesetID?: any): void => {
      if (err) { return callback(err, changeset); }

      this._changeset.openChangesetID = changesetID;
      changeset = changeset.update({ id: changesetID });
      callback(null, changeset);
    };

    // try to reuse an existing open changeset
    if (this._changeset.openChangesetID) {
      return createdChangeset(null, this._changeset.openChangesetID);
    }

    const errback = this._wrapcb(createdChangeset);
    const requestID = 'osm-changeset-create' as RequestID;
    const resource = this._apiroot + '/api/0.6/changeset/create';

    network.fetch<any>(resource, {
      requestID,
      method: 'PUT',
      headers: { 'Content-Type': 'text/xml' },
      body: JXON.stringify(changeset.asJXON()),
      mainThread: true
    })
      .then((result: any) => errback(null, result))
      .catch((err: any) => errback(err));   // the save is waiting on us, so report every failure
  }


  /**
   * Upload entity changes (creates, updates, deletes) to an open changeset.
   * POST /api/0.6/changeset/#id/upload
   * @param  changeset - the open changeset to upload to
   * @param  changes - the entity changes to upload
   * @param  callback - errback-style callback called when the upload completes
   */
  public uploadChangeset(changeset: OsmChangeset, changes: OsmChanges, callback: Errback): void {
    if (this._isChangesetInflight()) {
      return callback({ message: 'Changeset already inflight', status: -2 });
    } else if (!this.authenticated()) {
      return callback({ message: 'Not Authenticated', status: -3 });
    } else if (changeset.id !== this._changeset.openChangesetID) {
      // the given changeset is not open, or a different changeset is open?
      return callback({ message: 'Changeset ID mismatch', status: -4 });
    }

    const context = this.context;
    const network = context.systems.network!;

    const uploadedChangeset = (err: any, /*result*/): void => {
      // The API closed the changeset (see `isChangesetClosedError`), so the next save opens a new one
      if (this.isChangesetClosedError(err)) {
        this._changeset.openChangesetID = null;
      }
      // we do get a changeset diff result, but we don't currently use it for anything
      callback(err, changeset);
    };

    const errback = this._wrapcb(uploadedChangeset);
    const requestID = `osm-changeset-upload-${changeset.id}` as RequestID;
    const resource = this._apiroot + `/api/0.6/changeset/${changeset.id}/upload`;

    network.fetch<any>(resource, {
      requestID,
      method: 'POST',
      headers: { 'Content-Type': 'text/xml' },
      body: JXON.stringify(changeset.osmChangeJXON(changes)),
      mainThread: true,
      timeout: UPLOAD_TIMEOUT
    })
      .then((result: any) => errback(null, result))
      .catch((err: any) => errback(err));   // the save is waiting on us, so report every failure
  }


  /**
   * Whether an error from the API says the changeset was closed. The API closes a changeset an hour
   * after its last upload (e.g. while the user is on the conflict screen), 24 hours after it opened,
   * or when the user closes it. It answers 409 Conflict, like a version conflict, with a message.
   * @param  err - The error from an upload
   * @return `true` if the changeset was closed
   */
  public isChangesetClosedError(err: any): boolean {
    if (err?.status !== 409) return false;
    return /changeset \d+ was closed/i.test(String(err.body || err.message || ''));
  }


  /**
   * Close an open changeset on the OSM API.
   * PUT /api/0.6/changeset/#id/close
   * @param  changeset - the changeset to close
   * @param  callback - errback-style callback called when the close completes
   */
  public closeChangeset(changeset: OsmChangeset, callback: Errback): void {
    if (this._isChangesetInflight()) {
      return callback({ message: 'Changeset already inflight', status: -2 });
    } else if (!this.authenticated()) {
      return callback({ message: 'Not Authenticated', status: -3 });
    } else if (changeset.id !== this._changeset.openChangesetID) {
      // the given changeset is not open, or a different changeset is open?
      return callback({ message: 'Changeset ID mismatch', status: -4 });
    }

    const context = this.context;
    const network = context.systems.network!;

    const closedChangeset = (err: any, /*result*/): void => {
      this._changeset.openChangesetID = null;
      // there is no result to this call
      callback(err, changeset);
    };

    const errback = this._wrapcb(closedChangeset);
    const requestID = `osm-changeset-close-${changeset.id}` as RequestID;
    const resource = this._apiroot + `/api/0.6/changeset/${changeset.id}/close`;

    // Note that `changeset/#id/close` returns an empty document with `text/html` content type.
    // We use `fetchRaw` here because otherwise `utilFetchResponse` will try handling it,
    // and the xmldom parser will raise a "missing root element" error on the empty document.
    // `fetchRaw` doesn't reject on an HTTP error, so check the status here. (A 409 says the changeset
    // is already closed, or an upload to it is still being applied.)
    network.fetchRaw(resource, { requestID, method: 'PUT' })
      .then((response: Response) => {
        if (response.ok) {
          errback(null, response);
        } else {
          errback({ message: `${response.status} ${response.statusText}`.trim(), status: response.status });
        }
      })
      .catch((err: any) => errback(err));
  }


  /**
   * Convenience method that chains together create, upload, and close a changeset.
   * PUT /api/0.6/changeset/create
   * POST /api/0.6/changeset/#id/upload
   * PUT /api/0.6/changeset/#id/close
   * If the upload gets no answer (the connection was lost, or it timed out), the server may have
   * applied it anyway, or may still be applying it. Uploads are all or nothing, so this closes the
   * changeset (which fails while an upload is being applied) and asks the API how many changes it
   * has. Then the callback gets either success, or an error with status:
   * - `-5` if the changeset is closed with no changes, so the upload wasn't applied. The next save
   *   opens a new changeset.
   * - `-6` if the changeset couldn't be closed or asked about, or the connection was switched while
   *   the upload was out, so we can't tell. The changeset isn't reused after that.
   * @param  changeset - the changeset to send
   * @param  changes - the entity changes to upload
   * @param  callback - errback-style callback called when the full send cycle completes
   * @param  beforeUpload - optional, called with the created changeset; the upload waits for its promise
   */
  public sendChangeset(
    changeset: OsmChangeset,
    changes: OsmChanges,
    callback: Errback,
    beforeUpload?: (changeset: OsmChangeset) => Promise<unknown>
  ): void {
    const cid = this._connectionID;

    const uploaded = (isClosed = false): void => {
      // Upload was successful, it is safe to call the callback.
      // Add delay to allow for postgres replication iD#1646 iD#2678
      globalThis.setTimeout(() => {
        this._changeset.openChangesetID = null;
        callback(null, changeset);
      }, 2500);

      // Closing the changeset is optional, and we won't get a result.
      // Only try to close the changeset if we're still talking to the same server.
      if (!isClosed && this._connectionID === cid) {
        this.closeChangeset(changeset, () => {});
      }
    };

    // We can't tell whether the upload was applied. The changeset may have changes now, so it can't
    // be reused: its change count is how the next save (or tab) tells whether an upload went through.
    const cantTell = (message: string): void => {
      this._changeset.openChangesetID = null;
      callback({ message: message, status: -6 }, changeset);
    };

    const upload = (): void => this.uploadChangeset(changeset, changes, (err: any, updated: OsmChangeset) => {
      changeset = updated ?? changeset;
      if (!err) { return uploaded(); }

      // The user switched connection while the upload was out, so its answer was dropped (even a
      // success, see `_wrapcb`), and we can't ask the server that got it.
      if (err.status === -1 || (typeof err.status !== 'number' && this._connectionID !== cid)) {
        return cantTell('Connection Switched');
      }

      // The server answered (or we never sent it), so we know the upload wasn't applied.
      if (typeof err.status === 'number') { return callback(err, changeset); }

      // No answer, so the server may have applied the upload, or may still be applying it. Close the
      // changeset before counting its changes. The API locks a changeset while it applies an upload,
      // and a close fails at once (409) rather than wait for the lock, so a close that succeeds means
      // nothing more can land in it, and the count is final.
      this.closeChangeset(changeset, (closeErr: any) => {
        this.loadChangesetAsync(changeset.id)
          .then(result => {
            if (Number(result.changes_count) > 0) {
              uploaded(!closeErr);
            } else if (!closeErr) {
              callback({ message: err.message, status: -5 }, changeset);
            } else {
              cantTell(err.message);
            }
          })
          .catch(() => cantTell(err.message));
      });
    });

    this.createChangeset(changeset, (err: any, updated: OsmChangeset) => {
      changeset = updated;
      if (err) { return callback(err, changeset); }

      if (beforeUpload) {
        beforeUpload(changeset).catch(() => {}).then(upload);   // upload even if it failed
      } else {
        upload();
      }
    });
  }


  /**
   * Load a changeset's metadata, e.g. to see how many changes it has.
   * GET /api/0.6/changeset/#id
   * @param  changesetID - the changeset to load
   * @return Promise resolved with the parsed changeset
   */
  public loadChangesetAsync(changesetID: string): Promise<ParsedChangeset> {
    return new Promise((resolve, reject) => {
      const errback = (err: any, results?: ParserResult): void => {
        const changeset = results?.data.find(d => d.type === 'changeset') as ParsedChangeset | undefined;
        if (changeset) {
          resolve(changeset);
        } else {
          reject(err ?? new Error(`Changeset ${changesetID} not found`));
        }
      };

      const options = { filter: new Set<ParserDataType>(['changeset']) };
      const json = (this.preferJSON ? '.json' : '');
      this.loadFromAPI(`/api/0.6/changeset/${changesetID}${json}`, errback, options);
    });
  }


  /**
   * This will establish a rate limit for the given duration in seconds.
   * If a rate limit already exists, extend the time if needed.
   * @param  seconds - seconds to impose the rate limit (default 10 sec)
   * @return rate limit info, or `null` if `seconds` is junk
   */
  public setRateLimit(seconds: number = 10): RateLimitInfo | null {
    // If `seconds` makes no sense, just return the existing rate limit, if any..
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return this._rateLimit;
    }

    // If rate limit already exists for a longer duration, do nothing..
    if (this._rateLimit && this._rateLimit.remaining >= seconds) {
      return this._rateLimit;
    }

    const context = this.context;
    const network = context.systems.network!;
    const scheduler = context.systems.scheduler;   // optional

    // Stop loading tiles, and cancel any inflight tile/note requests
    this._noteCache.toLoad.clear();
    network.abortMatching(id => id.startsWith('osm-data-tile') || id.startsWith('osm-note'));

    // When the time is up, say so and load what's missing.
    // (A little after, so that the limit has ended by then. A longer limit replaces the timer.)
    const ms = (seconds * 1000) + 500;
    if (scheduler) {
      scheduler.setTimeout('osm-rate-limit-ended', () => this._rateLimitEnded(), { ms: ms });
    } else {
      if (this._rateLimitTimeout) {
        globalThis.clearTimeout(this._rateLimitTimeout);
      }
      this._rateLimitTimeout = globalThis.setTimeout(() => this._rateLimitEnded(), ms);
    }

    return this._rateLimit = {
      start: Math.floor(Date.now() / 1000),  // epoch seconds
      duration: seconds,                     // retry-after seconds
      remaining: seconds,
      elapsed: 0
    };
  }


  /**
   * Called when a rate limit's time is up. Nothing else would notice: the tiles and notes that
   * the API refused aren't asked for again while the view stays where it is, and the status
   * would stay 'ratelimit' until the next periodic check.
   * So this forgets which view was last loaded, checks the API's status again (which tells
   * listeners that the rate limit is over), and asks for a redraw, which loads the view's data.
   */
  protected _rateLimitEnded(): void {
    this._rateLimitTimeout = null;
    if (this.getRateLimit()) return;   // a longer one replaced it meanwhile

    const context = this.context;
    const gfx = context.systems.gfx;   // optional

    this._tileCache.lastv = null;
    this._noteCache.lastv = null;
    this.reloadApiStatus();
    gfx?.requestFrame();   // (any frame makes the layers ask for the view's tiles)
  }


  /**
   * If there is currently a rate limit, return the information about it.
   * This will also cancel the rate limit if we detect that it has expired.
   * @return  rate limit info, or `null` if no current rate limit
   */
  public getRateLimit(): RateLimitInfo | null {
    if (!this._rateLimit) return null;

    const now = Math.floor(Date.now() / 1000);  // epoch seconds
    const start = this._rateLimit.start ?? now;
    const duration = this._rateLimit.duration ?? 10;
    let elapsed = now - start;

    // Check if something unexpected moved the clock more than 5 seconds backwards
    if (elapsed < -5) {   // leap seconds? epoch rollover? time travel?
      this._rateLimit.start = now;  // restart the counter
      elapsed = 0;
    }

    const remaining = duration - elapsed;
    if (remaining > 0) {
      this._rateLimit.remaining = remaining;
      this._rateLimit.elapsed = elapsed;
      return this._rateLimit;
    } else {
      this._rateLimit = null;  // rate limit is over
      return null;
    }
  }


  /**
   * Load OSM entity data from the API in tiles covering the current viewport.
   * Aborts any in-flight requests for tiles no longer visible and issues new ones.
   * GET /api/0.6/map?bbox=
   * @param  callback - optional errback-style callback called per-tile with results
   */
  public loadTiles(callback?: Errback | null): void {
    if (this._paused || this.getRateLimit()) {
      callback?.(null, { data: [] });
      return;
    }

    const context = this.context;
    const network = context.systems.network!;
    const viewport = context.viewport;

    const cache = this._tileCache;
    if (cache.lastv === viewport.v) {  // exit early if the view is unchanged
      callback?.(null, { data: [] });
      return;
    }
    cache.lastv = viewport.v;

    // Determine the tiles needed to cover the view..
    // (A tile with too many nodes for one call is its children, see `_denseTiles`.)
    const tiles = (this._tiler.zoomRange(this._tileZoom) as Tiler).getTiles(viewport).tiles
      .flatMap(tile => this._leafTiles(tile));

    // Abort inflight requests that are no longer needed..
    // (Not the wanted tiles: something needs them, wherever the view is.)
    const prefix = `osm-data-tile`;
    const neededIDs = new Set<RequestID>(tiles.map(tile => `${prefix}-${tile.id}`));
    network.abortMatching(id => id.startsWith(prefix) && !neededIDs.has(id) && !this._wantedInflight.has(id));

    // Issue new requests..
    for (const tile of tiles) {
      this.loadTile(tile, callback);
    }
  }


  /**
   * Load a single data tile from the API.
   * Skips tiles that are already loaded, in-flight, or cover a blocked region.
   * GET /api/0.6/map?bbox=
   * @param  tile - the tile to load
   * @param  callback - optional errback-style callback called with the results
   */
  public loadTile(tile: Tile, callback?: Errback | null): void {
    if (this._paused || this.getRateLimit()) {
      callback?.(null, { data: [] });
      return;
    }

    const context = this.context;
    const gfx = context.systems.gfx;
    const locations = context.systems.locations;
    const network = context.systems.network!;

    // A tile with too many nodes for one call is loaded as its children.
    if (this._denseTiles.has(tile.id)) {
      for (const child of this._childTiles(tile)) {
        this.loadTile(child, callback);
      }
      return;
    }

    const tileID = tile.id;
    const prefix = `osm-data-tile`;
    const requestID: RequestID = `${prefix}-${tileID}`;
    if (network.isCompleted(requestID) || network.isInflight(requestID)) return;

    if (locations) {
      // Skip if this tile covers a blocked region (all corners are blocked)
      const corners = tile.wgs84Extent.polygon().slice(0, 4);
      const isBlocked = corners.every(loc => locations.isBlockedAt(loc));
      if (isBlocked) {
        network.markCompleted(requestID);  // don't try again (blocked region)
        callback?.(null, { data: [], tile: tile });   // (a tile with nothing on it, as far as anyone will know)
        return;
      }
    }

    const done = (err: any, results?: ParserResult): void => {
      const wasWanted = this._wantedInflight.delete(requestID);

      // Too many nodes for one call: its four children are loaded instead (and theirs, if need be).
      // They take its place on the wanted list, or are loaded now if it was one of the view's tiles.
      // (Not deeper than `MAX_SPLIT_ZOOM`: there it's an error like any other.)
      if (err?.tooManyNodes && tile.xyz[2] < MAX_SPLIT_ZOOM) {
        network.forget(requestID);
        this._denseTiles.add(tileID);
        const children = this._childTiles(tile);
        const wanted = this._wanted.get(requestID);
        if (wanted) {
          this._wanted.delete(requestID);
          for (const child of children) {
            const childID: RequestID = `${prefix}-${child.id}`;
            if (!this._wanted.has(childID)) {
              this._wanted.set(childID, { ...wanted, tile: child, failures: 0, retryAt: 0 });
            }
          }
        }
        if (!wasWanted) {
          for (const child of children) {
            this.loadTile(child, callback);
          }
        }
        this._loadWanted();
        return;
      }

      if (err) {
        // The settled request was recorded in `completed` by NetworkSystem.
        // Forget it so that errored tiles can be retried later.
        network.forget(requestID);
        // A wanted tile waits a while before it's tried again (an aborted one doesn't).
        const wanted = this._wanted.get(requestID);
        if (wasWanted && wanted && err?.name !== 'AbortError') {
          wanted.retryAt = Date.now() + WANTED_RETRY_MS * (2 ** wanted.failures);
          wanted.failures++;
        }
      } else {
        this._wanted.delete(requestID);
        // (The tile's entities reach the map when they're merged: `MapSystem` hears `merge`.)
        gfx?.requestFrame();
      }

      if (callback) {
        callback(err, Object.assign({}, results, { tile: tile }));
      }

      this._loadWanted();   // (the view's tiles may be done now, or a wanted one made room)
    };

    // Only the entities: the response also has its `bounds`, which isn't an entity.
    const options = { filter: new Set<ParserDataType>(['node', 'way', 'relation']) };
    const json = (this.preferJSON ? '.json' : '');
    const path = `/api/0.6/map${json}?bbox=` + tile.wgs84Extent.toParam();

    this.loadFromAPI(path, done, options, requestID);
  }


  /**
   * Return the tile that covers the given location: the tile that's loaded there, which is one of
   * a dense tile's children (or theirs) where that tile has too many nodes for one call.
   * @param   loc - the search location (WGS84 [lon,lat])
   * @return  Tile object
   */
  public getTileAtLoc(loc: Vec2): Tile {
    const coord = projWgs84ToWorld(loc);

    let tile = this._tileAtCoord(coord, Math.round(this._tileZoom));
    while (this._denseTiles.has(tile.id)) {
      tile = this._tileAtCoord(coord, tile.xyz[2] + 1);
    }
    return tile;
  }


  /**
   * Returns the tile at a zoom that covers a place.
   * @param   coord - the place, in world coordinates
   * @param   z - the zoom
   * @return  Tile object
   */
  protected _tileAtCoord(coord: Vec2, z: number): Tile {
    const pow2z = 2 ** z;
    const worldScale = pow2z / WORLD_SIZE;
    const min = 0;
    const max = pow2z - 1;

    const x = numClamp(Math.floor(coord[0] * worldScale), min, max);
    const y = numClamp(Math.floor(coord[1] * worldScale), min, max);
    return this._makeTile(x, y, z);
  }


  /**
   * Returns the tile at some tile coordinates.
   * @param   x - the column
   * @param   y - the row
   * @param   z - the zoom
   * @return  Tile object
   */
  protected _makeTile(x: number, y: number, z: number): Tile {
    const tileScale = WORLD_SIZE / (2 ** z);

    // The tile bounds in world coordinates
    const tileMin: Vec2 = [x * tileScale, y * tileScale];
    const tileMax: Vec2 = [(x + 1) * tileScale, (y + 1) * tileScale];
    const tileExtent = new Extent(tileMin, tileMax);

    // back to lon/lat
    const wgs84Min = projWorldToWgs84([tileMin[0], tileMax[1]]);  // bottom left
    const wgs84Max = projWorldToWgs84([tileMax[0], tileMin[1]]);  // top right
    const wgs84Extent = new Extent(wgs84Min, wgs84Max);
    const xyz: Vec3 = [x, y, z];

    const tile: Tile = {
      id: xyz.toString(),
      xyz: xyz,
      wgs84Extent: wgs84Extent,
      worldExtent: tileExtent,
      isVisible: false
    };

    return tile;
  }


  /**
   * Returns the four tiles at the next zoom that make up a tile.
   * @param   tile - the tile
   * @return  its children
   */
  protected _childTiles(tile: Tile): Tile[] {
    const [x, y, z] = tile.xyz;
    return [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) => this._makeTile(2 * x + i, 2 * y + j, z + 1));
  }


  /**
   * Returns the tiles that are loaded to cover a tile: the tile itself, or where it has too many
   * nodes for one call, its children (or theirs).
   * @param   tile - the tile
   * @return  the tiles to load
   */
  protected _leafTiles(tile: Tile): Tile[] {
    if (!this._denseTiles.has(tile.id)) return [tile];
    return this._childTiles(tile).flatMap(child => this._leafTiles(child));
  }


  /**
   * Is OSM data loaded at the given [lon,lat] coordinate?
   * This goes by the request: it's `true` once the tile's request has completed, which is before
   * its data has been parsed and merged into the editor. Code that decides something from what's
   * missing there should ask `EditSystem.isDataMergedAt`.
   * @param   loc - the search location (WGS84 [lon,lat])
   * @return  `true` if data exists there, `false` if not
   */
  public isDataLoaded(loc: Vec2): boolean {
    const network = this.context.systems.network!;

    const tile = this.getTileAtLoc(loc);
    const prefix = `osm-data-tile`;
    const requestID = `${prefix}-${tile.id}`;

    return network.isCompleted(requestID);
  }


  /**
   * The most tiles that the wanted list holds (see `loadTileAtLoc`). Something that needs more
   * than this at once shouldn't ask for them: the ones furthest from the view would give way to the
   * others, and it would never have them all.
   * @return The number of tiles
   * @readonly
   */
  public get maxWantedTiles(): number {
    return MAX_WANTED_TILES;
  }


  /**
   * Asks for the tile that covers the given `loc`, wherever the view is. The operations ask for the
   * tiles under what they'd change, and conflation for the tiles under a feature it can't test yet.
   * The tile goes on the wanted list, and is loaded after the view's own tiles, a few at a time,
   * nearest the view first. A change of view doesn't abort it, and a failed request is tried again
   * a while later.
   * Something that still needs the tile should keep asking for it: one that nothing has asked for
   * in `WANTED_EXPIRE_MS` is dropped from the list, and so is the furthest from the view when the
   * list is full (see `maxWantedTiles`).
   * @param   loc - the search location (WGS84 [lon,lat])
   * @param   callback - errback-style callback function to call with results, if this request loads the tile
   */
  public loadTileAtLoc(loc: Vec2, callback?: Errback | null): void {
    if (this._paused) {
      callback?.(null, { data: [] });
      return;
    }

    const network = this.context.systems.network!;

    const tile = this.getTileAtLoc(loc);
    const requestID: RequestID = `osm-data-tile-${tile.id}`;
    if (network.isCompleted(requestID)) return;

    const now = Date.now();
    const wanted = this._wanted.get(requestID);
    if (wanted) {
      wanted.askedAt = now;
      wanted.callback = callback ?? wanted.callback;
    } else {
      if (this._wanted.size >= MAX_WANTED_TILES && !this._makeRoomFor(tile)) return;
      this._wanted.set(requestID, { tile: tile, callback: callback ?? null, askedAt: now, failures: 0, retryAt: 0 });
    }
    this._loadWanted();
  }


  /**
   * Makes room on the full wanted list for a tile, by dropping the one furthest from the view, if
   * it's further than this one (and its request isn't in flight).
   * @param   tile - the tile that wants a place on the list
   * @return  `true` if there's room for it now
   */
  protected _makeRoomFor(tile: Tile): boolean {
    let furthestID: RequestID | null = null;
    let furthest = this._distanceFromView(tile);
    for (const [requestID, wanted] of this._wanted) {
      if (this._wantedInflight.has(requestID)) continue;
      const d = this._distanceFromView(wanted.tile);
      if (d > furthest) {
        furthest = d;
        furthestID = requestID;
      }
    }
    if (!furthestID) return false;
    this._wanted.delete(furthestID);
    return true;
  }


  /**
   * How far a tile is from the middle of the view, for ordering tiles by it.
   * @param   tile - the tile
   * @return  the squared distance between their centers, in world units
   */
  protected _distanceFromView(tile: Tile): number {
    const [x, y] = tile.worldExtent.center();
    const [cx, cy] = projWgs84ToWorld(this.context.viewport.centerLoc());
    return (x - cx) ** 2 + (y - cy) ** 2;
  }


  /**
   * Requests the wanted tiles that are due, nearest the view first, up to `MAX_WANTED_INFLIGHT` at
   * a time. Nothing goes while the view's own tiles are loading: they come first.
   * Drops the tiles that are loaded meanwhile (by the view), and the ones that nothing has asked
   * for in `WANTED_EXPIRE_MS`.
   */
  protected _loadWanted(): void {
    if (this._paused || this.getRateLimit() || !this._wanted.size) return;
    if (this._wantedInflight.size >= MAX_WANTED_INFLIGHT) return;

    const context = this.context;
    const network = context.systems.network!;

    const prefix = `osm-data-tile`;
    if (network.hasMatching(id => id.startsWith(prefix) && !this._wantedInflight.has(id))) return;   // the view's tiles first

    const now = Date.now();
    const due: WantedTile[] = [];
    for (const [requestID, wanted] of this._wanted) {
      if (network.isCompleted(requestID) || now - wanted.askedAt > WANTED_EXPIRE_MS) {
        if (!this._wantedInflight.has(requestID)) this._wanted.delete(requestID);
      } else if (!this._wantedInflight.has(requestID) && wanted.retryAt <= now) {
        due.push(wanted);
      }
    }
    if (!due.length) return;

    due.sort((a, b) => this._distanceFromView(a.tile) - this._distanceFromView(b.tile));

    for (const wanted of due) {
      if (this._wantedInflight.size >= MAX_WANTED_INFLIGHT) break;
      const requestID: RequestID = `${prefix}-${wanted.tile.id}`;
      this._wantedInflight.add(requestID);
      this.loadTile(wanted.tile, wanted.callback);
      if (!network.isInflight(requestID)) {   // (it covers a blocked region: nothing to load)
        this._wantedInflight.delete(requestID);
        this._wanted.delete(requestID);
      }
    }
  }


  /**
   * Load OSM note data from the API in tiles covering the current viewport.
   * Aborts any in-flight requests for tiles no longer visible and issues new ones.
   * @param  noteOptions - note options
   */
  public loadNotes(noteOptions?: NoteOptions): void {
    if (this._paused || this.getRateLimit()) return;

    const context = this.context;
    const network = context.systems.network!;
    const viewport = context.viewport;

    const cache = this._noteCache;
    if (cache.lastv === viewport.v) return;  // exit early if the view is unchanged
    cache.lastv = viewport.v;

    // Determine the tiles needed to cover the view..
    const tiles = (this._tiler.zoomRange(this._noteZoom) as Tiler).getTiles(viewport).tiles;

    // Abort inflight requests that are no longer needed..
    const prefix = `osm-note-tile`;
    const neededIDs = new Set<RequestID>(tiles.map(tile => `${prefix}-${tile.id}`));
    network.abortMatching(id => id.startsWith(prefix) && !neededIDs.has(id));

    // Issue new requests..
    for (const tile of tiles) {
      this.loadNoteTile(tile, noteOptions);
    }
  }


  /**
   * Load a single note tile from the API.
   * GET /api/0.6/notes?bbox=
   * @param  tile - the tile to load
   * @param  noteOptions - note options
   */
  public loadNoteTile(tile: Tile, noteOptions?: NoteOptions): void {
    if (this._paused || this.getRateLimit()) return;

    noteOptions = Object.assign({ limit: 10000, closed: 7 }, noteOptions);

    const context = this.context;
    const locations = context.systems.locations;
    const network = context.systems.network!;

    const tileID = tile.id;
    const prefix = `osm-note-tile`;
    const requestID = `${prefix}-${tileID}`;
    if (network.isCompleted(requestID) || network.isInflight(requestID)) return;

    if (locations) {
      // Skip if this tile covers a blocked region (all corners are blocked)
      const corners = tile.wgs84Extent.polygon().slice(0, 4);
      const isBlocked = corners.every(loc => locations.isBlockedAt(loc));
      if (isBlocked) {
        network.markCompleted(requestID);  // don't try again (blocked region)
        return;
      }
    }

    const done = (err: any, results?: ParserResult): void => {
      if (err) {
        network.forget(requestID);   // allow retry on error
        return;
      }
      if (results) {
        for (const props of (results.data ?? [])) {
          this._cacheNote(props);
        }
      }
    };

    const json = (this.preferJSON ? '.json' : '');
    const options = { filter: new Set<ParserDataType>(['note']) };
    const path = `/api/0.6/notes${json}?limit=` + noteOptions.limit + '&closed='
      + noteOptions.closed + '&bbox=' + tile.wgs84Extent.toParam();

    this.loadFromAPI(path, done, options, requestID);
  }


  /**
   * Load a single note by id.
   * GET /api/0.6/notes/#id
   * @param   id - noteID to get
   * @return  Promise resolved with the note
   */
  public loadNoteAsync(id: string | number): Promise<OsmNote> {
    const context = this.context;
    const spatial = context.systems.spatial!;

    const noteID = id.toString();
    let note = spatial.getItem<OsmNote>('osm-notes', noteID);
    if (note) {
      return Promise.resolve(note);
    }

    return new Promise((resolve, reject) => {
      const errback = (err: any, results?: ParserResult): void => {
        if (err) {
          reject(err);
        } else if (Array.isArray(results?.data)) {
          note = this._cacheNote(results!.data[0]);
          resolve(note!);
        } else {
          reject(new Error(`Note ${noteID} not found`));
        }
      };

      const options = { filter: new Set<ParserDataType>(['note']) };
      const json = (this.preferJSON ? '.json' : '');
      const path = `/api/0.6/notes/${noteID}${json}`;

      this.loadFromAPI(path, errback, options);
    });
  }


  /**
   * Create a new note on the OSM API at the note's location.
   * POST /api/0.6/notes?params
   * @param  note - the note to create (must have `loc` and `newComment`)
   * @param  callback - errback-style callback called with the created note
   */
  public postNoteCreate(note: OsmNote, callback: Errback): void {
    const context = this.context;
    const network = context.systems.network!;
    const noteID = note.id;
    const requestID = `osm-note-post-create-${noteID}`;

    if (network.isInflight(requestID)) {
      callback?.({ message: 'Note update already inflight', status: -2 }, note);
      return;
    } else if (!this.authenticated()) {
      callback?.({ message: 'Not Authenticated', status: -3 }, note);
      return;
    } else if (!Array.isArray(note.loc) || !note.props.newComment) {
      callback?.({ message: 'No location or description', status: -4 }, note);
      return;
    }


    const done = (err: any, results?: ParserResult): void => {
      if (err) {
        callback?.(err);
        return;
      } else if (Array.isArray(results?.data)) {
        // We get the updated note back, remove from caches and reparse..
        this.removeNote(note);
        note = this._cacheNote(results!.data[0]);
        callback?.(null, note!);
        return;
      } else {
        callback?.({ message: 'No Response', status: -5 });
        return;
      }
    };

    const parserOptions = { filter: new Set<ParserDataType>(['note']) };
    const errback = this._wrapcb(done);
    const resource = this._apiroot + '/api/0.6/notes?' +
      utilQsString({ lon: note.loc[0], lat: note.loc[1], text: note.props.newComment }, false);

    network.fetch<any>(resource, {
      requestID,
      listenerID: 'osmService:fetchAndParse',
      listenerData: { format: 'xml', parserOptions: parserOptions },
      method: 'POST',
      mainThread: true
    })
      .then((result: any) => errback(null, result))
      .catch((err: any) => {
        if (err.name === 'AbortError') return;  // ok
        if (err.name === 'FetchError') {
          errback(err);
          return;
        }
      });
  }


  /**
   * Update an existing note by commenting, closing, or reopening it.
   * POST /api/0.6/notes/#id/comment?text=comment
   * POST /api/0.6/notes/#id/close?text=comment
   * POST /api/0.6/notes/#id/reopen?text=comment
   * @param  note - the note to update
   * @param  newStatus - the desired status ('open' or 'closed'), or unchanged for a comment
   * @param  callback - errback-style callback called with the updated note
   */
  public postNoteUpdate(note: OsmNote, newStatus: string, callback: Errback): void {
    const context = this.context;
    const network = context.systems.network!;

    const cache = this._noteCache;
    const noteID = note.id;
    const requestID = `osm-note-post-update-${noteID}`;

    if (network.isInflight(requestID)) {
      callback?.({ message: 'Note update already inflight', status: -2 }, note);
      return;
    } else if (!this.authenticated()) {
      callback?.({ message: 'Not Authenticated', status: -3 }, note);
      return;
    }

    let action;
    if (note.props.status !== 'closed' && newStatus === 'closed') {
      action = 'close';
    } else if (note.props.status !== 'open' && newStatus === 'open') {
      action = 'reopen';
    } else {
      action = 'comment';
      if (!note.props.newComment) { // when commenting, comment required
        callback?.({ message: 'No description', status: -4 }, note);
        return;
      }
    }

    const done = (err: any, results?: ParserResult): void => {
      if (err) {
        callback?.(err);
        return;
      } else if (Array.isArray(results?.data)) {
        // Update closed note cache - used to populate `closed:note` changeset tag
        if (action === 'close') {
          cache.closed[noteID] = true;
        } else if (action === 'reopen') {
          delete cache.closed[noteID];
        }

        // We get the updated note back, remove from caches and reparse..
        this.removeNote(note);
        note = this._cacheNote(results!.data[0]);
        callback?.(null, note!);
        return;
      } else {
        callback?.({ message: 'No Response', status: -5 });
        return;
      }
    };

    const parserOptions = { filter: new Set<ParserDataType>(['note']) };
    const errback = this._wrapcb(done);
    let resource = this._apiroot + `/api/0.6/notes/${noteID}/${action}`;
    if (note.props.newComment) {
      resource += '?' + utilQsString({ text: note.props.newComment }, false);
    }

    network.fetch<any>(resource, {
      requestID,
      listenerID: 'osmService:fetchAndParse',
      listenerData: { format: 'xml', parserOptions: parserOptions },
      method: 'POST',
      mainThread: true
    })
      .then((result: any) => errback(null, result))
      .catch((err: any) => {
        if (err.name === 'AbortError') return;  // ok
        if (err.name === 'FetchError') {
          errback(err);
          return;
        }
      });
  }


  /**
   * Get or set the internal cached data (tiles, notes, users).
   * Used to save/restore state when entering/exiting the walkthrough,
   * and for testing purposes.
   * @param  obj - if provided, replaces the internal caches; if omitted, returns cloned caches
   * @return the cloned caches when getting, or `this` when setting
   */
  public caches(obj?: CachesObject): CachesObject | this {
    /**
     * clone the cache
     * @param source
     */
    function cloneCache(source: Record<string, any>): Record<string, any> {
      const target: Record<string, any> = {};
      for (const [k, v] of Object.entries(source)) {
        if (k === 'note') {
          target.note = {} as Record<string, any>;
          for (const id of Object.keys(v as Record<string, any>)) {
            target.note[id] = new MarkerData((source as any).note[id]);  // clone notes
          }
        } else {
          target[k] = structuredClone(v);  // clone anything else
        }
      }
      return target;
    }

    if (obj === undefined) {
      return {
        tile: cloneCache(this._tileCache),
        note: cloneCache(this._noteCache),
        user: cloneCache(this._userCache)
      } as CachesObject;
    }

    if (obj.tile) {
      this._tileCache = obj.tile;
    }
    if (obj.note) {
      this._noteCache = obj.note;
    }
    if (obj.user) {
      this._userCache = obj.user;
    }

    return this;
  }


  /**
   * Log the current user out, clearing stored credentials and cached user data.
   * Emits an `authchange` event.
   * @return `this` for chaining
   */
  public logout(): this {
    const gfx = this.context.systems.gfx;

    this._rateLimit = null;
    this._userChangesets = null;
    this._userDetails = null;
    this._userPreferences = null;
    this._oauth.logout();

    gfx?.immediateRedraw();
    this.emit('authchange');
    return this;
  }


  /**
   * Returns whether the user is currently authenticated with the OSM API
   * @return  `true` if the user is authenticated
   */
  public authenticated(): boolean {
    return this._oauth.authenticated();
  }


  /**
   * Initiate an OAuth2 authentication flow.
   * Opens a popup window for the user to authorize Rapid,
   * then reloads the API status and emits an `authchange` event on success.
   * @param  callback - optional errback-style callback called with the auth result
   */
  public authenticate(callback?: Errback | null): void {
    const context = this.context;
    const gfx = context.systems.gfx;
    const l10n = context.systems.l10n;

    const cid = this._connectionID;
    this._rateLimit = null;
    this._userChangesets = null;
    this._userDetails = null;
    this._userPreferences = null;

    const gotResult = (err: any, result?: any): void => {
      if (err) {
        callback?.(err);
        return;
      }
      if (this._connectionID !== cid) {
        callback?.({ message: 'Connection Switched', status: -1 });
        return;
      }
      this.reloadApiStatus();
      this.loadCurrentUserDataAsync();  // eagerly load the user's details and preferences

      gfx?.immediateRedraw();
      this.emit('authchange');
      callback?.(err, result);
    };

    // Ensure the locale is correctly set before opening the popup
    const localeCode = l10n?.localeCode || 'en-US';

    this._oauth.options({
      ...this._oauth.options(),
      locale: localeCode
    });
    this._oauth.authenticate(gotResult);
    this._oauth.bringPopupWindowToFront();  // no guarantees, but we can try
  }


  /** Returns all cached notes that are visible in the current viewport
   * @param extent - The part of the world to look in, in world coordinates (by default the view)
   * @return  Array of visible OSM notes
   */
  public getNotes(extent?: Extent): OsmNote[] {
    const spatial = this.context.systems.spatial!;
    return spatial.getVisibleItems('osm-notes', extent).map(hit => hit.contents) as OsmNote[];
  }


  /**
   * Get a note with given id from cache
   * @param   dataID
   * @return  the cached note
   */
  public getNote(dataID: string): OsmNote | undefined {
    const spatial = this.context.systems.spatial!;
    return spatial.getItem<OsmNote>('osm-notes', dataID);
  }


  /**
   * Replace a single item in the cache
   * @param   item to replace
   * @return  the item, or `null` if it couldn't be replaced
   */
  public replaceNote(item: OsmNote): OsmNote | null {
    if (!(item instanceof MarkerData) || !item.id) return null;

    const spatial = this.context.systems.spatial!;
    spatial.replaceData('osm-notes', item);
    return item;
  }


  /**
   * Remove a single item from the cache
   * @param  item to remove
   */
  public removeNote(item: OsmNote): void {
    if (!(item instanceof MarkerData) || !item.id) return;

    const spatial = this.context.systems.spatial!;
    spatial.removeItems('osm-notes', item.id);
  }


  /**
   * Get an array of noteIDs closed during this session.
   * Used to populate `closed:note` changeset tag
   * @return  Array of closed note ids
   */
  public getClosedIDs(): string[] {
    return Object.keys(this._noteCache.closed).sort();
  }


  /** Emits the `authLoading` event (called when the auth popup opens) */
  protected _authLoading(): void {
    this.emit('authLoading');
  }


  /** Emits the `authDone` event (called when the auth popup closes) */
  protected _authDone(): void {
    this.emit('authDone');
  }


  /**
   * Request interceptor that adds the OAuth2 Bearer token to OSM API requests.
   * Registered with NetworkSystem at init time so that all fetch paths
   * (including web workers) receive the correct Authorization header.
   *
   * Uses `oauth.getAccessToken()` — the public API added in osm-auth v3.2.0.
   * @param url - The outgoing request URL
   * @param init - The request init to augment with an Authorization header
   * @return  The (possibly augmented) request init
   */
  protected _authInterceptor(url: string, init: RequestInit): RequestInit {
    if (this._oauth.authenticated() && url.startsWith(this._apiroot)) {
      const accessToken = this._oauth.getAccessToken();
      if (accessToken) {
        const headers = (init.headers ?? {}) as Record<string, string>;
        return { ...init, headers: { ...headers, 'Authorization': `Bearer ${accessToken}` } };
      }
    }
    return init;
  }


  /** Returns true if any changeset operation (create/upload/close) is currently inflight
   * @return  `true` if a changeset operation is inflight
   */
  protected _isChangesetInflight(): boolean {
    const network = this.context.systems.network!;
    return network.hasMatching(id => id.startsWith('osm-changeset-'));
  }


  /**
   * Store the given note in the caches
   * @param   source - the note properties
   * @return  The note
   */
  protected _cacheNote(source: any): OsmNote {
    const context = this.context;
    const spatial = context.systems.spatial!;
    const noteID = source.id;

    // Whatever additional props we were passed..
    const changes: Partial<OsmNoteProps> = {};
    if (source.url)           changes.url          = source.url;
    if (source.comment_url)   changes.comment_url  = source.comment_url;
    if (source.close_url)     changes.close_url    = source.close_url;
    if (source.date_created)  changes.date_created = source.date_created;
    if (source.status)        changes.status       = source.status;
    if (source.comments)      changes.comments     = source.comments;

    // Data isn't changed in place: an update makes a new note, so the layer draws it again.
    let note = spatial.getItem<OsmNote>('osm-notes', noteID);
    if (note) {
      note = note.update(changes);
    } else {
      const loc = spatial.getFreeLoc('osm-notes', source.loc);
      note = new MarkerData<OsmNoteProps>(this.context, {
        type:       'note',
        serviceID:  this.id,
        spatialID:  'osm-notes',
        id:         noteID,
        loc:        loc,
        ...changes
      });
    }

    spatial.replaceData('osm-notes', note);
    return note;
  }


  /**
   * Wraps an API errback in additional guards:
   * - Logs out on 400/401/403 responses (credential issues)
   * - Raises an error if the connection was switched while the call was in-flight
   * @param  callback - the original errback to wrap
   * @return a wrapped errback with the additional checks
   */
  protected _wrapcb(callback: Errback): Errback {
    const cid = this._connectionID;
    return (err: any, results?: any): void => {
      if (err) {
        // 400 Bad Request, 401 Unauthorized, 403 Forbidden..
        if (err.status === 400 || err.status === 401 || err.status === 403) {
          this.logout();
        }
        return callback.call(this, err);

      } else if (this._connectionID !== cid) {
        return callback.call(this, { message: 'Connection Switched', status: -1 });

      } else {
        return callback.call(this, err, results);
      }
    };
  }

}
