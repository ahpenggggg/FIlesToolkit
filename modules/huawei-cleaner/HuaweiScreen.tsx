import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { errorMessage, isCancelled } from '@/lib/errors';
import { bytes, plural, shortDate } from '@/lib/format';
import { nameMatches, useSearch } from '@/lib/search';
import { toggled } from '@/lib/sets';
import { usePersistentState } from '@/lib/settings';
import { useBackFirst } from '@/lib/leave';
import { useTaskLock } from '@/lib/tasks';
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  FastList,
  FileSearch,
  FileTile,
  Hero,
  Icon,
  Notice,
  Pill,
  ProgressCard,
  TILE_GAP,
  ToolScreen,
  Txt,
  gridContent,
  radius,
  useGridColumns,
  usePalette,
  type Progress,
  SelectAllNone,
} from '@/ui';
import { FolderAccess, ensureAllFilesAccess, hasAllFilesAccess } from '../folder-access';
import { HuaweiCleaner, type Entry, type FolderList } from './engine';
import { crumbs, displayName, entryIcon, isProtected, upFrom, type Root } from './model';
import { DEFAULT_HUAWEI_SETTINGS, type HuaweiSettings } from './settings';

/**
 * A file explorer for deleting. Browse any folder, tick files and folders, delete them for good; the Trash copies
 * HarmonyOS leaves of what was deleted ("..trashed-…-name.hwbk") are deleted with them.
 */
export default function HuaweiScreen() {
  const c = usePalette();
  const [settings, setSettings] = usePersistentState<HuaweiSettings>('huawei.settings', DEFAULT_HUAWEI_SETTINGS);
  const grid = settings.view === 'grid';
  const columns = useGridColumns();
  const [access, setAccess] = useState(hasAllFilesAccess);
  const [roots, setRoots] = useState<Root[] | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [listing, setListing] = useState<FolderList | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** Bumped to read the current folder again (after a delete). */
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [progress, setProgress] = useState<Progress>({ stage: 'Deleting', done: 0, total: 0 });
  useTaskLock('huawei', deleting);

  useEffect(() => {
    const sub = HuaweiCleaner?.addListener('onHuaweiProgress', setProgress);
    return () => sub?.remove();
  }, []);

  // All files access is granted in Settings: check again when the app comes back.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') setAccess(hasAllFilesAccess());
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!access) return;
    let live = true;
    FolderAccess.storageRoots().then(
      (r) => live && setRoots(r),
      (e) => live && setFailed(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [access]);

  useEffect(() => {
    if (path == null || !HuaweiCleaner) return;
    let live = true;
    HuaweiCleaner.list(path, settings.showHidden).then(
      (l) => {
        if (!live) return;
        setListing(l);
        setFailed(null);
      },
      (e) => {
        if (!live) return;
        setListing(null);
        setFailed(errorMessage(e));
      },
    );
    return () => {
      live = false;
    };
  }, [path, settings.showHidden, reload]);

  // Searching filters the open folder's list; Delete still acts on everything ticked in it.
  const search = useSearch();
  const { setQuery } = search;

  /** Opens a folder (null = the list of volumes); the selection and the search stay with the folder they were made in. */
  const go = useCallback((next: string | null) => {
    setSelected(new Set());
    setQuery('');
    setListing(null);
    setFailed(null);
    setPath(next);
  }, [setQuery]);

  // Android's back button goes up a folder before it leaves the tool.
  useBackFirst('huawei', () => {
    if (path == null || !roots) return false;
    if (!deleting) go(upFrom(path, roots));
    return true;
  });

  const entries = useMemo(() => listing?.entries ?? [], [listing]);
  const byPath = useMemo(() => new Map(entries.map((e) => [e.path, e])), [entries]);
  const found = useMemo(() => entries.filter((e) => nameMatches(displayName(e), search.q) || nameMatches(e.name, search.q)), [entries, search.q]);
  const chosen = useMemo(() => [...selected].map((p) => byPath.get(p)).filter((e): e is Entry => e != null), [selected, byPath]);
  const chosenBytes = chosen.reduce((n, e) => n + e.size, 0);
  const chosenFolders = chosen.filter((e) => e.isDirectory).length;
  /** Inside the Android folder: browse only. */
  const locked = path != null && roots != null && isProtected(path, roots) && !roots.some((r) => r.path === path);
  const blocked = useCallback((e: Entry) => locked || roots == null || isProtected(e.path, roots), [locked, roots]);

  const toggle = useCallback((e: Entry) => setSelected((cur) => toggled(cur, e.path)), []);
  const press = useCallback(
    (e: Entry) => {
      if (deleting) return;
      if (e.isDirectory && !e.link) go(e.path);
      else if (!blocked(e)) toggle(e);
    },
    [deleting, go, blocked, toggle],
  );

  const selectCopies = () => {
    if (!listing) return;
    setSettings((s) => ({ ...s, showHidden: true }));
    setSelected(new Set(listing.copies));
  };

  const doErase = async () => {
    // Only what's ticked and listed: items hidden again after being ticked stay out.
    const paths = chosen.map((e) => e.path);
    setDeleting(true);
    setProgress({ stage: 'Deleting', done: 0, total: paths.length });
    try {
      const r = await HuaweiCleaner!.erase(paths);
      const lines = [`${plural(r.deleted.length, 'item')} deleted · ${bytes(r.freed)} freed`];
      if (r.copies > 0) lines.push(`${plural(r.copies, 'Huawei Trash copy', 'Huawei Trash copies')} deleted with them.`);
      if (r.copiesLeft > 0) lines.push(`${plural(r.copiesLeft, 'Trash copy', 'Trash copies')} couldn't be deleted. Turn on "Show hidden" and try again.`);
      if (r.failed > 0) lines.push(`${plural(r.failed, 'item')} couldn't be deleted.`);
      Alert.alert('Done', lines.join('\n\n'));
    } catch (e) {
      if (isCancelled(e)) Alert.alert('Stopped', 'What was already deleted stays deleted.');
      else Alert.alert('Delete failed', errorMessage(e));
    } finally {
      setDeleting(false);
      setSelected(new Set());
      setReload((n) => n + 1);
    }
  };

  const confirmErase = () => {
    const folders = chosenFolders > 0 ? `${plural(chosenFolders, 'folder goes', 'folders go')} with everything inside. ` : '';
    Alert.alert(
      `Delete ${plural(chosen.length, 'item')} for good?`,
      `${folders}They're deleted for good, Huawei Trash copies too. This can't be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: doErase },
      ],
    );
  };

  // ---------- render ----------

  if (!HuaweiCleaner) {
    return (
      <ToolScreen tool="huawei" scroll={false}>
        <EmptyState icon="cellphone-off" title="Android only" body="This tool deletes files on Android storage." />
      </ToolScreen>
    );
  }

  if (!access) {
    return (
      <ToolScreen tool="huawei" action={<Button label="Allow all files access" icon="folder-key-outline" onPress={() => ensureAllFilesAccess()} />}>
        <Intro />
        <Notice tone="warn" message='This tool needs "All files access" to list and delete files in any folder.' />
      </ToolScreen>
    );
  }

  const bar = roots ? <PathBar path={path} roots={roots} disabled={deleting} onGo={go} /> : null;

  if (path == null) {
    return (
      <ToolScreen tool="huawei" top={bar}>
        <Intro />
        {roots == null && !failed ? <ActivityIndicator color={c.accent} style={{ marginTop: 24 }} /> : null}
        {failed ? <Notice tone="warn" message={failed} /> : null}
        {(roots ?? []).map((r) => (
          <Pressable key={r.path} onPress={() => go(r.path)} style={[styles.root, { backgroundColor: c.surface, borderColor: c.line }]}>
            <Icon name={/^\/storage\/emulated\/\d+$/.test(r.path) ? 'cellphone' : 'sd'} size={24} color={c.accent} />
            <Txt v="bodyStrong" style={{ flex: 1 }}>
              {r.name}
            </Txt>
            <Icon name="chevron-right" size={24} color={c.muted} />
          </Pressable>
        ))}
        <Notice message="Deleting here is for good, not to Trash. The Android folder can be browsed but not deleted from." />
      </ToolScreen>
    );
  }

  const action =
    chosen.length > 0 ? (
      <Button
        label={`Delete ${chosen.length}${chosenBytes > 0 ? ` · ${bytes(chosenBytes)}${chosenFolders > 0 ? '+' : ''}` : ''}`}
        icon="delete-forever-outline"
        variant="danger"
        loading={deleting}
        onPress={confirmErase}
      />
    ) : null;

  const header = (
    <View style={[styles.header, grid && { paddingHorizontal: TILE_GAP }]}>
      {deleting ? <ProgressCard progress={progress} onCancel={() => HuaweiCleaner?.cancel()} /> : null}
      {locked ? <Notice tone="warn" message="Apps keep their data in the Android folder, so nothing in it can be deleted here." /> : null}
      {listing && listing.copies.length > 0 && !locked ? (
        <Card tone="warn" style={{ gap: 10 }}>
          <View style={styles.row}>
            <Icon name="delete-restore" size={20} color={c.warn} />
            <Txt v="smallStrong" style={{ flex: 1 }}>
              {`${plural(listing.copies.length, 'Huawei Trash copy', 'Huawei Trash copies')} here · ${bytes(listing.copyBytes)}`}
            </Txt>
          </View>
          <Txt v="caption" color={c.muted}>
            Hidden files Huawei keeps of things deleted from this folder. They still take up space.
          </Txt>
          <Button label="Select them" icon="checkbox-multiple-marked-outline" variant="secondary" size="sm" disabled={deleting} onPress={selectCopies} />
        </Card>
      ) : null}
      <View style={styles.toolbar}>
        <SelectAllNone
          disabled={deleting}
          all={
            !locked && found.some((e) => !blocked(e) && !selected.has(e.path))
              ? () => setSelected((cur) => new Set([...cur, ...found.filter((e) => !blocked(e)).map((e) => e.path)]))
              : null
          }
          none={
            found.some((e) => selected.has(e.path))
              ? () => setSelected((cur) => new Set([...cur].filter((p) => !found.some((e) => e.path === p))))
              : null
          }
        />
        <View style={{ flex: 1 }} />
        <Button
          label={settings.showHidden ? 'Hidden shown' : 'Show hidden'}
          icon={settings.showHidden ? 'eye-outline' : 'eye-off-outline'}
          variant="ghost"
          size="sm"
          disabled={deleting}
          onPress={() => setSettings((s) => ({ ...s, showHidden: !s.showHidden }))}
        />
      </View>
    </View>
  );

  return (
    <ToolScreen
      tool="huawei"
      scroll={false}
      top={
        <>
          {bar}
          {entries.length > 0 ? (
            <FileSearch
              view={settings.view}
              onChangeView={(view) => setSettings((s) => ({ ...s, view }))}
              value={search.query}
              onChangeText={setQuery}
              placeholder="Search this folder"
              note={search.searching ? `${found.length} of ${entries.length}` : null}
            />
          ) : null}
        </>
      }
      action={action}
      rescan={{ onPress: () => setReload((n) => n + 1), disabled: deleting }}
    >
      {listing == null ? (
        failed ? (
          <View style={styles.content}>
            <Notice tone="warn" message={failed} />
          </View>
        ) : (
          <ActivityIndicator color={c.accent} style={{ marginTop: 32 }} />
        )
      ) : (
        <FastList
          // The two views lay out differently: each starts its own list.
          key={grid ? `grid${columns}` : 'list'}
          numColumns={grid ? columns : 1}
          data={found}
          keyExtractor={(e) => e.path}
          extraData={{ selected, blocked, deleting }}
          contentContainerStyle={grid ? gridContent : styles.content}
          resetKey={`${path}\n${search.q}`}
          keyboardShouldPersistTaps="handled"
          backToTop
          labelFor={(e) => displayName(e).slice(0, 1).toUpperCase()}
          ListHeaderComponent={header}
          ListEmptyComponent={
            <Txt v="small" color={c.muted} style={{ textAlign: 'center', marginTop: 24 }}>
              {search.searching && entries.length > 0
                ? `Nothing here matches “${search.q}”.`
                : settings.showHidden
                  ? 'This folder is empty.'
                  : 'Nothing visible here. Hidden files are not shown.'}
            </Txt>
          }
          renderItem={({ item }) => {
            const Item = grid ? EntryTile : EntryRow;
            return <Item entry={item} selected={selected.has(item.path)} locked={blocked(item)} onPress={press} onToggle={toggle} />;
          }}
        />
      )}
    </ToolScreen>
  );
}

function Intro() {
  return (
    <Hero
      title="Delete files, Huawei copies too."
      body="Delete files for good, along with the hidden Trash copies Huawei phones keep (..trashed-….hwbk) that take up space."
    />
  );
}

interface EntryProps {
  entry: Entry;
  selected: boolean;
  locked: boolean;
  onPress: (e: Entry) => void;
  onToggle: (e: Entry) => void;
}

const itemCount = (entry: Entry) => (entry.items > 0 ? plural(entry.items, 'item') : 'Empty');

/** An entry in the thumbnail view; works like a row. */
const EntryTile = memo(function EntryTile({ entry, selected, locked, onPress, onToggle }: EntryProps) {
  const c = usePalette();
  const folder = entry.isDirectory && !entry.link;
  return (
    <FileTile
      file={entry}
      name={displayName(entry)}
      icon={entryIcon(entry)}
      iconColor={folder ? c.accent : entry.copy ? c.warn : c.muted}
      detail={folder ? itemCount(entry) : entry.copy ? `Trash copy · ${bytes(entry.size)}` : bytes(entry.size)}
      detailColor={entry.copy ? c.warn : undefined}
      mark={entry.copy ? 'delete-restore' : undefined}
      selected={selected}
      locked={locked}
      onPress={() => onPress(entry)}
      onToggle={() => onToggle(entry)}
    />
  );
});

const EntryRow = memo(function EntryRow({ entry, selected, locked, onPress, onToggle }: EntryProps) {
  const c = usePalette();
  const folder = entry.isDirectory && !entry.link;
  const detail = folder
    ? itemCount(entry)
    : [bytes(entry.size), shortDate(entry.modified)].filter(Boolean).join(' · ');
  return (
    <Pressable
      onPress={() => onPress(entry)}
      style={[styles.item, { backgroundColor: c.surface, borderColor: selected ? c.danger : c.line }]}
    >
      <Pressable onPress={() => onToggle(entry)} disabled={locked} hitSlop={10} accessibilityLabel={`Select ${entry.name}`}>
        <Checkbox checked={selected} tone="danger" disabled={locked} />
      </Pressable>
      <Icon name={entryIcon(entry)} size={24} color={folder ? c.accent : entry.copy ? c.warn : c.muted} />
      <View style={{ flex: 1, gap: 2 }}>
        <Txt v="smallStrong" numberOfLines={1} ellipsizeMode="middle">
          {displayName(entry)}
        </Txt>
        <View style={styles.row}>
          {entry.copy ? <Pill label="Trash copy" tone="warn" /> : null}
          <Txt v="caption" color={c.muted} numberOfLines={1} style={{ flexShrink: 1 }}>
            {detail}
          </Txt>
        </View>
      </View>
      {folder ? <Icon name="chevron-right" size={22} color={c.muted} /> : null}
    </Pressable>
  );
});

/** Where you are: Storage › Internal storage › DCIM. Tap a crumb to go back up. */
function PathBar({ path, roots, disabled, onGo }: { path: string | null; roots: Root[]; disabled: boolean; onGo: (path: string | null) => void }) {
  const c = usePalette();
  const trail = crumbs(path, roots);
  return (
    <View style={[styles.pathBar, { borderColor: c.line }]}>
      <Pressable
        onPress={() => path != null && onGo(upFrom(path, roots))}
        disabled={disabled || path == null}
        hitSlop={8}
        accessibilityLabel="Up one folder"
        style={{ opacity: path == null ? 0.3 : 1 }}
      >
        <Icon name="arrow-up" size={20} color={c.accent} />
      </Pressable>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.crumbs}>
        {trail.map((crumb, i) => {
          const last = i === trail.length - 1;
          return (
            <View key={crumb.path ?? 'storage'} style={styles.crumbs}>
              {i > 0 ? <Icon name="chevron-right" size={16} color={c.faint} /> : null}
              <Pressable onPress={() => onGo(crumb.path)} disabled={disabled || last} hitSlop={6}>
                <Txt v="smallStrong" color={last ? c.ink : c.accent} numberOfLines={1}>
                  {crumb.label}
                </Txt>
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingBottom: 24 },
  header: { gap: 12, paddingTop: 12, paddingBottom: 8 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  root: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    borderRadius: radius.md + 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    marginBottom: 8,
    borderRadius: radius.md + 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pathBar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  crumbs: { flexDirection: 'row', alignItems: 'center', gap: 6 },
});
