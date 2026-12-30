// OpenChamber's project list for panels: one subscription shared by every menu, OpenChamber's
// synthetic chat folders skipped, plus the home folder guess and short directory labels.
import { filterProjects, shortenDir } from '../core/projects.js';
export { filterProjects, shortenDir };
import { errorCode, type ProjectInfo, type ProjectsHost, type ProjectsSnapshot } from './host';

export type Project = ProjectInfo;

/** OpenChamber keeps chats at `<home>/.config/openchamber/chats/…`. */
export const CHATS_SUFFIX = '/.config/openchamber/chats';

/** Index of the chats suffix as a whole path segment run in `dir`, or -1. */
function chatsIndex(dir: string, suffix: string) {
  const i = dir.indexOf(suffix);
  return i > 0 && (dir.length === i + suffix.length || dir[i + suffix.length] === '/') ? i : -1;
}

/** Windows drive paths come as either separator; normalize them for matching and labels. */
const drivePosix = (dir: unknown) => {
  const s = String(dir ?? '');
  return /^[a-zA-Z]:[\\/]/.test(s) ? s[0].toUpperCase() + s.slice(1).replace(/\\/g, '/') : s;
};

/** True for OpenChamber's chat folders (not real projects). */
export function isChatsDir(dir: string | null | undefined, suffix = CHATS_SUFFIX) {
  const d = drivePosix(dir);
  return d === suffix.slice(1) || d.startsWith(suffix.slice(1) + '/') || chatsIndex(d, suffix) >= 0 || chatsIndex(`/${d}`, suffix) >= 0;
}

const HOME_PREFIX = /^(?:\/home\/[^/]+|\/Users\/[^/]+)(?=\/|$)/;
const DRIVE_HOME_PREFIX = /^[A-Z]:\/(?:Users|home)\/[^/]+(?=\/|$)/i;

/**
 * The SDK doesn't expose the home dir. Derive it from project dirs: (1) a chats dir is
 * `<home><suffix>[/…]`; (2) else one shared `/home/<u>`, `/Users/<u>` or `C:/Users/<u>` prefix.
 */
export function homeFromDirs(dirs: readonly string[], opts: { chatsSuffix?: string } = {}): string | undefined {
  const suffix = opts.chatsSuffix ?? CHATS_SUFFIX;
  const normalized = dirs.map(drivePosix);
  for (const d of normalized) {
    const i = chatsIndex(d, suffix);
    if (i > 0) return d.slice(0, i);
  }
  const homes = new Set(
    normalized.map((d) => HOME_PREFIX.exec(d)?.[0] ?? DRIVE_HOME_PREFIX.exec(d)?.[0]).filter(Boolean),
  );
  return homes.size === 1 ? [...homes][0] : undefined;
}

export type HomeState = { home: string | undefined; homeDerived: boolean };

/** Derive home once from `host.listProjects()`, storing into `state` (`home` / `homeDerived`). */
export async function deriveHomeFromHost(
  host: ProjectsHost,
  state: HomeState,
  onError?: (e: unknown) => void,
): Promise<string | undefined> {
  if (state.homeDerived) return state.home;
  try {
    const snap = await host.listProjects();
    state.home = homeFromDirs(snap.projects.map((p) => p.directory));
    state.homeDerived = snap.state === 'ready' || state.home != null;
  } catch (e) {
    onError?.(e);
  }
  return state.home;
}

export function createHomeDeriver(host: ProjectsHost, onError?: (e: unknown) => void) {
  const state: HomeState = { home: undefined, homeDerived: false };
  return {
    derive: () => deriveHomeFromHost(host, state, onError),
    get: () => state.home,
    reset: () => {
      state.home = undefined;
      state.homeDerived = false;
    },
  };
}

export type ProjectListOptions = {
  host: ProjectsHost;
  /** Message when listing is refused for lack of the `sessions` capability. */
  notGrantedMessage?: string;
  /** Skip predicate; default isChatsDir. */
  skip?: (dir: string) => boolean;
  /** Known home dir (e.g. derived at load) for shortDir. */
  home?: () => string | undefined;
  /** Log prefix for warnings. */
  name?: string;
};

export type ProjectList = {
  readonly projects: Project[];
  readonly state: 'idle' | 'loading' | 'ready' | 'error';
  readonly error: string;
  /** Start listing (once); `onChange` runs on each snapshot. Returns an unsubscribe. */
  watch: (onChange: () => void) => () => void;
  /** Status line instead of an empty list, or null. */
  note: (shownCount: number, filter: string) => string | null;
  /** Short label for a dir, using the known home or a /home|/Users guess. */
  shortDir: (dir: string) => string;
};

export function createProjectList(o: ProjectListOptions): ProjectList {
  let projects: Project[] = [];
  let state: ProjectList['state'] = 'idle';
  let error = '';
  let subscribed = false;
  const listeners = new Set<() => void>();
  const skip = o.skip ?? ((d: string) => isChatsDir(d));
  const notify = () => listeners.forEach((l) => l());

  const apply = (snap: ProjectsSnapshot) => {
    projects = snap.projects.filter((p) => !skip(p.directory)).sort((a, b) => a.name.localeCompare(b.name));
    state = snap.state === 'error' ? 'error' : snap.state === 'ready' ? 'ready' : 'loading';
    if (snap.state === 'error') error = 'OpenChamber could not list projects.';
    notify();
  };
  const fail = (e: unknown) => {
    subscribed = false;
    state = 'error';
    error = errorCode(e) === 'NOT_GRANTED'
      ? (o.notGrantedMessage ?? 'Needs the “sessions” permission. Re-approve the extension in Settings → Extensions.')
      : `Could not list projects: ${e instanceof Error ? e.message : String(e)}`;
    notify();
  };

  return {
    get projects() { return projects; },
    get state() { return state; },
    get error() { return error; },
    watch(onChange) {
      listeners.add(onChange);
      if (!subscribed) {
        subscribed = true;
        state = 'loading';
        o.host.listProjects().then(apply, fail);
        o.host.onProjects?.(apply).catch((e) => {
          subscribed = false;
          console.warn(`${o.name ?? 'panel'}: onProjects failed`, e);
        });
      }
      return () => { listeners.delete(onChange); };
    },
    note(shownCount, filter) {
      if (state === 'error') return error;
      if (shownCount) return null;
      return state === 'loading' ? 'Loading projects…' : filter ? 'No matching projects' : 'No projects in OpenChamber';
    },
    shortDir(dir) {
      const normalized = drivePosix(dir);
      const knownHome = o.home?.();
      const home = knownHome ? drivePosix(knownHome) : HOME_PREFIX.exec(normalized)?.[0] ?? DRIVE_HOME_PREFIX.exec(normalized)?.[0] ?? /^\/root(?=\/|$)/.exec(normalized)?.[0];
      return shortenDir(normalized, home);
    },
  };
}
