import { File, Paths } from 'expo-file-system';
import { router } from 'expo-router';
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, BackHandler } from 'react-native';
import { toolOf, type ToolKey } from '@/tools';
import { forgetFolders } from './forget';
import { onRunningChange, runningTool } from './tasks';

/*
 * Every tool starts clean. Leaving one (Back, or opening another tool) clears its folders and results, unless its task
 * is still running: that keeps going, and the tool is cleared once it ends while you're elsewhere. A scan you haven't
 * acted on asks first, and can be saved (one per tool) to carry on next time.
 */

interface Guard {
  /** A scan whose results haven't been acted on. */
  unfinished: () => boolean;
  /** What to save so the scan can be picked up again. */
  snapshot: () => unknown;
}

const guards = new Map<string, Guard>();
const remounts = new Map<string, () => void>();
const focused = new Set<string>();
/** Tools left while their task ran: cleared once it ends. */
const clearWhenIdle = new Set<string>();
/** A screen's own use of Back (going up a folder): true when it handled it. */
const backFirst = new Map<string, () => boolean>();

/** Lets a screen handle Android's Back before it leaves the tool, e.g. to go up a folder. */
export function useBackFirst(tool: ToolKey, handler: () => boolean) {
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    backFirst.set(tool, () => latest.current());
    return () => {
      backFirst.delete(tool);
    };
  }, [tool]);
}

function isTool(name: string): name is ToolKey {
  return toolOf(name as ToolKey) != null;
}

/** Clears the tool's stored folders, then starts its screen afresh. */
async function clearTool(tool: string) {
  clearWhenIdle.delete(tool);
  await forgetFolders(tool);
  remounts.get(tool)?.();
}

let lastRunning = runningTool();
onRunningChange(() => {
  const ended = lastRunning;
  lastRunning = runningTool();
  if (ended == null || lastRunning === ended || !clearWhenIdle.has(ended) || focused.has(ended)) return;
  // A scan that finished while you were away is kept, to be acted on (or saved) when you come back.
  if (guards.get(ended)?.unfinished()) {
    clearWhenIdle.delete(ended);
    return;
  }
  clearTool(ended);
});

/**
 * Leaves [tool] by calling [go], clearing it on the way out. Asks first when it holds a scan not acted on, offering to
 * save it for next time.
 */
export function leaveTool(tool: string, go: () => void) {
  if (runningTool() === tool) {
    clearWhenIdle.add(tool);
    go();
    return;
  }
  const guard = guards.get(tool);
  if (!guard?.unfinished()) {
    go();
    clearTool(tool);
    return;
  }
  Alert.alert(`Leave ${isTool(tool) ? toolOf(tool).title : 'this tool'}?`, "The scan you haven't acted on will be cleared. Save it to carry on next time.", [
    { text: 'Stay', style: 'cancel' },
    {
      text: 'Leave & clear',
      style: 'destructive',
      onPress: () => {
        deleteScan(tool);
        go();
        clearTool(tool);
      },
    },
    {
      text: 'Save & leave',
      onPress: () => {
        try {
          writeScan(tool, guard.snapshot());
        } catch {
          Alert.alert('Not saved', 'The scan could not be saved.');
          return;
        }
        go();
        clearTool(tool);
      },
    },
  ]);
}

/** Back to the home screen, through [leaveTool]. */
export function leaveToHome(tool: string) {
  leaveTool(tool, () => (router.canGoBack() ? router.back() : router.replace('/')));
}

/**
 * Wraps every screen (see app/_layout.tsx): starts a tool's screen afresh when it is cleared, and sends Android's
 * Back through [leaveTool], after the screen's own [useBackFirst].
 */
export function ToolFrame({ name, navigation, children }: { name: string; navigation: { addListener: (e: 'focus' | 'blur', cb: () => void) => () => void }; children: ReactNode }) {
  const [round, setRound] = useState(0);
  const tool = isTool(name) ? name : null;

  useEffect(() => {
    if (!tool) return;
    remounts.set(tool, () => setRound((r) => r + 1));
    let back: { remove: () => void } | null = null;
    const onFocus = () => {
      focused.add(tool);
      back?.remove();
      back = BackHandler.addEventListener('hardwareBackPress', () => {
        if (!backFirst.get(tool)?.()) leaveToHome(tool);
        return true;
      });
    };
    const onBlur = () => {
      focused.delete(tool);
      back?.remove();
      back = null;
    };
    const offFocus = navigation.addListener('focus', onFocus);
    const offBlur = navigation.addListener('blur', onBlur);
    onFocus();
    return () => {
      offFocus();
      offBlur();
      onBlur();
      remounts.delete(tool);
    };
  }, [tool, navigation]);

  return <Fragment key={round}>{children}</Fragment>;
}

// ---------- saved scans ----------

/** One saved scan per tool, in the app's own files (a scan can be too big for settings storage). */
function scanFile(tool: string) {
  return new File(Paths.document, `saved-scan-${tool}.json`);
}

/** JSON that keeps Sets and Maps. */
function replacer(_key: string, value: unknown) {
  if (value instanceof Set) return { __set: [...value] };
  if (value instanceof Map) return { __map: [...value] };
  return value;
}
function reviver(_key: string, value: unknown) {
  if (value && typeof value === 'object') {
    if ('__set' in value) return new Set((value as { __set: unknown[] }).__set);
    if ('__map' in value) return new Map((value as { __map: [unknown, unknown][] }).__map);
  }
  return value;
}

function writeScan(tool: string, data: unknown) {
  const file = scanFile(tool);
  if (!file.exists) file.create();
  file.write(JSON.stringify({ savedAt: Date.now(), data }, replacer));
}

function deleteScan(tool: string) {
  try {
    const file = scanFile(tool);
    if (file.exists) file.delete();
  } catch {
    // Nothing to delete.
  }
}

async function readScan<T>(tool: string): Promise<{ savedAt: number; data: T } | null> {
  try {
    const file = scanFile(tool);
    if (!file.exists) return null;
    return JSON.parse(await file.text(), reviver);
  } catch {
    deleteScan(tool);
    return null;
  }
}

/**
 * A tool's scan, for the leave prompt and to save and restore it. [hasScan]: results are on screen. Call [acted] once
 * they've been acted on (deleted, renamed, compressed, cleaned): leaving then needs no prompt and the saved copy goes.
 * Call [scanned] when a new scan's results arrive. [ready]: the tool's stored settings are loaded, so a restore isn't
 * overwritten by them.
 */
export function useSavedScan<T>(
  tool: ToolKey,
  options: { hasScan: boolean; snapshot: () => T; restore: (data: T) => void; ready?: boolean },
) {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const acted = useRef(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const ready = options.ready ?? true;

  useEffect(() => {
    guards.set(tool, { unfinished: () => latest.current.hasScan && !acted.current, snapshot: () => latest.current.snapshot() });
    return () => {
      guards.delete(tool);
    };
  }, [tool]);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    readScan<T>(tool).then((saved) => {
      if (!alive || !saved) return;
      latest.current.restore(saved.data);
      acted.current = false;
      setSavedAt(saved.savedAt);
    });
    return () => {
      alive = false;
    };
  }, [tool, ready]);

  return {
    /** When the scan on screen was saved, if it came from a saved copy. */
    savedAt,
    acted: useCallback(() => {
      acted.current = true;
      deleteScan(tool);
      setSavedAt(null);
    }, [tool]),
    scanned: useCallback(() => {
      acted.current = false;
      setSavedAt(null);
    }, []),
    /** Drops the saved copy and starts the tool afresh. */
    discard: useCallback(() => {
      deleteScan(tool);
      clearTool(tool);
    }, [tool]),
  };
}
