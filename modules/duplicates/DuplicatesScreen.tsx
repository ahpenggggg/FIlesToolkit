import Slider from '@react-native-community/slider';
import { Image } from 'expo-image';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import {
  ActionButton,
  Button,
  Card,
  Checkbox,
  EmptyState,
  FastList,
  Hero,
  Icon,
  Pill,
  ProgressCard,
  SearchField,
  SectionLabel,
  Segmented,
  StatRow,
  ToggleRow,
  ToolScreen,
  Txt,
  radius,
  usePalette,
  type Progress,
  SavedScanNotice,
} from '@/ui';
import { errorMessage, isCancelled } from '@/lib/errors';
import { bytes, duration, plural, shortDate } from '@/lib/format';
import { nameMatches, useSearch } from '@/lib/search';
import { usePersistentState } from '@/lib/settings';
import { toggled } from '@/lib/sets';
import { useSavedScan } from '@/lib/leave';
import { useTaskLock } from '@/lib/tasks';
import { MediaLibrary, trashName, useMediaScope } from '../media-library';
import { Duplicates, type DupGroup, type DupMember } from './engine';
import { naturalCompare } from '../file-rename/grouping.ts';
import { DEFAULT_DUPE_SETTINGS, type DupeMode, type DupeSettings } from './settings';

type Phase = 'setup' | 'scanning' | 'results';

/** A line of the results: a folder's heading (Within folders only) or a group. */
type Row = { type: 'folder'; folder: string; groups: DupGroup[] } | { type: 'group'; group: DupGroup };

export default function DuplicatesScreen() {
  const c = usePalette();
  const [settings, setSettings, settingsReady] = usePersistentState<DupeSettings>('dupes.settings.v2', DEFAULT_DUPE_SETTINGS);
  const [phase, setPhase] = useState<Phase>('setup');
  const [progress, setProgress] = useState<Progress>({ stage: 'Reading media library…', done: 0, total: 0 });
  const [groups, setGroups] = useState<DupGroup[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  // iOS has albums, not folders: an item can be in several, so there it is always compared across.
  const within = Platform.OS === 'android' && settings.mode === 'within';
  useTaskLock('duplicates', phase === 'scanning' || deleting);

  // Groups found but not acted on can be saved when leaving, and are back next time.
  const saved = useSavedScan<{ mode?: DupeMode; folderIds: string[] | null; includeSubfolders: boolean; groups: DupGroup[]; selected: Set<string> }>('duplicates', {
    hasScan: phase === 'results' && groups.length > 0,
    ready: settingsReady,
    snapshot: () => ({ mode: settings.mode, folderIds: settings.folderIds, includeSubfolders: settings.includeSubfolders, groups, selected }),
    restore: (s) => {
      // Scans saved before there were modes were across folders.
      setSettings((cur) => ({ ...cur, mode: s.mode ?? 'across', folderIds: s.folderIds, includeSubfolders: s.includeSubfolders }));
      setGroups(s.groups);
      setSelected(s.selected);
      setPhase('results');
    },
  });

  const scope = useMediaScope({
    kind: 'any',
    folderIds: settings.folderIds,
    includeSubfolders: settings.includeSubfolders,
    onChange: (folderIds, includeSubfolders) => setSettings((s) => ({ ...s, folderIds, includeSubfolders })),
    deniedMessage: 'Allow access to your photos and videos to scan for duplicates.',
    caption: within
      ? 'Each folder is checked on its own.'
      : Platform.OS === 'android' && settings.folderIds?.length === 1 && !settings.includeSubfolders
        ? 'Subfolders are left out, so there is only one folder to check. Tap Change and turn on Include subfolders to compare between them.'
        : 'Items are only compared with others inside the chosen folders.',
    prompt: within ? 'Scan all folders or only some. Each folder is checked on its own.' : 'Scan all folders or only some. Items are only compared within the chosen folders.',
  });

  useEffect(() => {
    const sub = Duplicates.addListener('onScanProgress', setProgress);
    return () => sub.remove();
  }, []);

  const scan = () =>
    scope.withAccess(async () => {
      if (settings.folderIds == null) return;
      setPhase('scanning');
      setProgress({ stage: 'Reading media library…', done: 0, total: 0 });
      try {
        const result = await Duplicates.scanDuplicates({
          folderIds: settings.folderIds,
          includeSubfolders: settings.includeSubfolders,
          threshold: settings.threshold / 100,
          photos: settings.photos,
          videos: settings.videos,
          withinFolders: within,
        });
        setGroups(result);
        setSelected(defaultSelection(result));
        setPhase('results');
        saved.scanned();
      } catch (e) {
        setPhase('setup');
        if (!isCancelled(e)) Alert.alert('Scan failed', errorMessage(e));
      }
    });

  const toggle = (id: string) => setSelected((cur) => toggled(cur, id));

  // Searching shows the groups with a copy whose name or folder matches; Move still acts on everything selected.
  const search = useSearch();
  const found = useMemo(
    () => groups.filter((g) => g.members.some((m) => nameMatches(m.name, search.q) || nameMatches(m.folder, search.q))),
    [groups, search.q],
  );
  const rows = useMemo(() => (within ? folderRows(found) : found.map((group): Row => ({ type: 'group', group }))), [found, within]);
  /** Auto-select for the groups shown: their copies' ticks are redone, other groups keep theirs. */
  const autoSelect = () =>
    setSelected((cur) => {
      const next = new Set(cur);
      for (const g of found) for (const m of g.members) next.delete(m.id);
      for (const id of defaultSelection(found)) next.add(id);
      return next;
    });

  const selectedBytes = useMemo(
    () => totalSize(selectedIn(groups, selected)),
    [groups, selected],
  );
  const renames = useMemo(() => plannedRenames(groups, selected), [groups, selected]);

  /** Moves the ticked copies of [from] (all groups, or one folder's) to Trash. */
  const doDelete = async (from: DupGroup[]) => {
    const ids = selectedIn(from, selected).map((m) => m.id);
    setDeleting(true);
    try {
      const moved = await MediaLibrary.trash(ids);
      if (moved.length === 0) return;
      saved.acted();
      // Other folders still wait to be cleaned: leaving asks about them.
      if (from.length < groups.length) saved.scanned();
      const gone = new Set(moved);
      // Trash first: it frees the sorted name for the kept copy that takes it. Only renames whose sorted copy
      // really went (a cancelled batch keeps its items).
      const toRename = plannedRenames(groups, gone);
      let renamed: { id: string; name: string }[] = [];
      if (toRename.size > 0) {
        try {
          renamed = await MediaLibrary.rename([...toRename].map(([id, name]) => ({ id, name })));
        } catch {
          // Reported below as not renamed.
        }
      }
      const newName = new Map(renamed.map((r) => [r.id, r.name]));
      setGroups((gs) =>
        gs
          .map((g) => ({
            ...g,
            members: g.members.filter((m) => !gone.has(m.id)).map((m) => (newName.has(m.id) ? { ...m, name: newName.get(m.id)! } : m)),
          }))
          .filter((g) => g.members.length >= 2),
      );
      setSelected((cur) => new Set([...cur].filter((id) => !gone.has(id))));
      const freed = totalSize(selectedIn(groups, gone));
      const lines = [`${plural(moved.length, 'item')} moved to ${trashName()} · ${bytes(freed)} freed`];
      if (moved.length < ids.length) lines.push(`${plural(ids.length - moved.length, 'item')} not moved (cancelled); still selected.`);
      if (renamed.length > 0) lines.push(`${plural(renamed.length, 'kept copy', 'kept copies')} took the sorted name.`);
      if (renamed.length < toRename.size) lines.push(`${plural(toRename.size - renamed.length, 'kept copy', 'kept copies')} could not be renamed.`);
      Alert.alert('Done', lines.join('\n'));
    } catch (e) {
      Alert.alert('Delete failed', errorMessage(e));
    } finally {
      setDeleting(false);
    }
  };

  const onDelete = (from: DupGroup[]) => {
    const orphanGroups = from.filter((g) => g.members.every((m) => selected.has(m.id))).length;
    if (orphanGroups > 0) {
      Alert.alert('No copy kept', `In ${plural(orphanGroups, 'group')} every copy is selected, so nothing from them will be kept.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete anyway', style: 'destructive', onPress: () => doDelete(from) },
      ]);
    } else doDelete(from);
  };

  // ---------- render ----------

  if (phase === 'scanning') {
    return (
      <ToolScreen tool="duplicates">
        <ProgressCard
          progress={progress}
          hint="First scan is slowest; results are cached so rescans are quick."
          onCancel={() => Duplicates.cancel()}
        />
      </ToolScreen>
    );
  }

  if (phase === 'results') {
    if (groups.length === 0) {
      return (
        <ToolScreen tool="duplicates" scroll={false} rescan={{ onPress: scan }}>
          <EmptyState icon="check-decagram-outline" title="All clean" body={`No items at or above ${settings.threshold}% similarity.`}>
            <Button label="Scan options" icon="tune-variant" onPress={() => setPhase('setup')} style={{ marginTop: 16, alignSelf: 'stretch' }} />
          </EmptyState>
        </ToolScreen>
      );
    }
    return (
      <ToolScreen
        tool="duplicates"
        scroll={false}
        rescan={{ onPress: scan, disabled: deleting }}
        top={
          <SearchField
            value={search.query}
            onChangeText={search.setQuery}
            placeholder="Search names and folders"
            note={search.searching ? `${found.length} of ${groups.length}` : null}
          />
        }
        action={
          <Button
            label={`Move ${selected.size} to ${trashName()} · ${bytes(selectedBytes)}`}
            icon="trash-can-outline"
            variant="danger"
            onPress={() => onDelete(groups)}
            disabled={selected.size === 0}
            loading={deleting}
          />
        }
      >
        <FastList
          data={rows}
          keyExtractor={(r) => (r.type === 'folder' ? `folder:${r.folder}` : r.group.id)}
          getItemType={(r) => r.type}
          overrideItemLayout={(layout, r, _index, max) => {
            layout.span = r.type === 'folder' ? max : 1;
          }}
          extraData={{ selected, renames, deleting }}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 20 }}
          cards={12}
          backToTop
          resetKey={search.q}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={<EmptyState icon="magnify" title={`No groups match “${search.q}”`} />}
          labelFor={(r) => (r.type === 'folder' ? r.folder : r.group.members[0].folder)}
          ListHeaderComponent={
            <View style={{ gap: 12, paddingBottom: 12 }}>
              <SavedScanNotice savedAt={saved.savedAt} onDiscard={saved.discard} />
              <StatRow
                items={[
                  { label: 'Groups', value: String(groups.length) },
                  { label: 'Selected', value: String(selected.size), tone: 'danger' },
                  { label: 'To free', value: bytes(selectedBytes), tone: 'accent' },
                ]}
              />
              <View style={styles.toolbar}>
                <Button label="Auto-select" icon="auto-fix" variant="secondary" size="sm" onPress={autoSelect} />
                <Button
                  label="Select none"
                  icon="checkbox-multiple-blank-outline"
                  variant="secondary"
                  size="sm"
                  disabled={!found.some((g) => g.members.some((m) => selected.has(m.id)))}
                  onPress={() =>
                    setSelected((cur) => {
                      const next = new Set(cur);
                      for (const g of found) for (const m of g.members) next.delete(m.id);
                      return next;
                    })
                  }
                />
                <View style={{ flex: 1 }} />
                <Button label="Scan options" icon="tune-variant" variant="ghost" size="sm" onPress={() => setPhase('setup')} />
              </View>
            </View>
          }
          renderItem={({ item: r }) =>
            r.type === 'folder' ? (
              <FolderHead folder={r.folder} groups={r.groups} selected={selected} disabled={deleting} onClean={onDelete} />
            ) : (
              <GroupCard group={r.group} showFolders={!within} selected={selected} renames={renames} onToggle={toggle} />
            )
          }
        />
      </ToolScreen>
    );
  }

  return (
    <ToolScreen
      tool="duplicates"
      action={
        // The bottom button always offers the next step: Choose folders → Scan.
        <ActionButton
          action={
            scope.chosen
              ? { label: 'Scan', icon: 'magnify-scan', onPress: scan, disabled: !settings.photos && !settings.videos }
              : { label: 'Choose folders', icon: 'folder-multiple-outline', onPress: scope.open }
          }
        />
      }
    >
      <Hero
        title="Find look-alike photos & videos."
        body="Groups copies and near-identical photos and videos, keeps the best of each and selects the rest. Names you gave, like BALI_00001, win over camera names."
      />
      {Platform.OS === 'android' ? (
        <Card style={{ gap: 12 }}>
          <SectionLabel>Compare</SectionLabel>
          <Segmented
            options={[
              { key: 'within', label: 'Within folders' },
              { key: 'across', label: 'Across folders' },
            ]}
            value={settings.mode}
            onChange={(mode) => setSettings((s) => ({ ...s, mode }))}
          />
          <Txt v="caption" color={c.muted}>
            {within
              ? 'Finds copies that sit in the same folder and lists them folder by folder. Copies in different folders, subfolders included, are left alone.'
              : 'Compares everything you choose together. Pick one folder to find copies between its subfolders.'}
          </Txt>
        </Card>
      ) : null}
      {scope.card}

      <Card>
        <SectionLabel
          right={
            <Txt v="stat" color={c.accent}>
              {`${settings.threshold}%`}
            </Txt>
          }
        >
          Similarity threshold
        </SectionLabel>
        <Slider
          minimumValue={50}
          maximumValue={100}
          step={1}
          value={settings.threshold}
          onValueChange={(v) => setSettings((s) => ({ ...s, threshold: Math.round(v) }))}
          minimumTrackTintColor={c.lit}
          maximumTrackTintColor={c.line}
          thumbTintColor={c.lit}
        />
        <View style={styles.scale}>
          <Txt v="caption" color={c.faint}>
            50% · looser
          </Txt>
          <Txt v="caption" color={c.faint}>
            stricter · 100%
          </Txt>
        </View>
        <Txt v="caption" color={c.muted}>
          {Platform.OS === 'android'
            ? 'Higher is stricter. 80%+ finds resized or re-shared copies; 60–70% also finds burst shots, so check before deleting. Videos are matched by sound, or by frames when silent.'
            : 'Higher is stricter. 90%+ finds resized or re-shared copies; 60–70% also finds burst shots, so check before deleting.'}
        </Txt>
      </Card>

      <Card>
        <SectionLabel>Include</SectionLabel>
        <ToggleRow label="Photos" icon="image-outline" value={settings.photos} onChange={(v) => setSettings((s) => ({ ...s, photos: v }))} />
        <ToggleRow label="Videos" icon="video-outline" value={settings.videos} onChange={(v) => setSettings((s) => ({ ...s, videos: v }))} />
      </Card>
    </ToolScreen>
  );
}

/** A folder's heading in Within folders, with a button that cleans only that folder. */
function FolderHead({
  folder,
  groups,
  selected,
  disabled,
  onClean,
}: {
  folder: string;
  /** The folder's groups shown (a search narrows them). */
  groups: DupGroup[];
  selected: Set<string>;
  disabled: boolean;
  onClean: (groups: DupGroup[]) => void;
}) {
  const c = usePalette();
  const ticked = selectedIn(groups, selected);
  return (
    <View style={styles.folderHead}>
      <Icon name="folder-outline" size={22} color={c.accent} />
      <View style={{ flex: 1 }}>
        <Txt v="bodyStrong" numberOfLines={2} ellipsizeMode="head">
          {folder}
        </Txt>
        <Txt v="caption" color={c.muted}>
          {`${plural(groups.length, 'group')} · ${ticked.length} selected`}
        </Txt>
      </View>
      <Button
        label={ticked.length > 0 ? `Clean · ${bytes(totalSize(ticked))}` : 'Clean'}
        icon="trash-can-outline"
        variant="secondary"
        size="sm"
        disabled={disabled || ticked.length === 0}
        onPress={() => onClean(groups)}
      />
    </View>
  );
}

function GroupCard({
  group,
  showFolders,
  selected,
  renames,
  onToggle,
}: {
  group: DupGroup;
  showFolders: boolean;
  selected: Set<string>;
  renames: Map<string, string>;
  onToggle: (id: string) => void;
}) {
  const c = usePalette();
  const all = group.members.every((m) => selected.has(m.id));
  const reclaim = group.members.filter((m) => selected.has(m.id)).reduce((n, m) => n + m.size, 0);
  const folders = [...new Set(group.members.map((m) => m.folder))];
  const isVideo = group.members[0].kind === 'video';
  return (
    <Card tone={all ? 'warn' : undefined} style={{ paddingHorizontal: 0, gap: 8 }}>
      <View style={[styles.groupHead, { paddingHorizontal: 16 }]}>
        <Icon name={isVideo ? 'video-outline' : 'image-outline'} size={20} color={c.muted} />
        <Txt v="heading" style={{ flex: 1 }}>{`${group.members.length} similar ${isVideo ? 'videos' : 'photos'}`}</Txt>
        {all ? <Pill label="Nothing kept" tone="warn" icon="alert-outline" /> : <Pill label={`Frees ${bytes(reclaim)}`} tone="accent" />}
      </View>
      {showFolders ? (
        <Txt v="caption" color={c.muted} numberOfLines={1} style={{ paddingHorizontal: 16 }}>
          {folders.join(' · ')}
        </Txt>
      ) : null}
      {all ? (
        <Txt v="caption" color={c.warn} style={{ paddingHorizontal: 16 }}>
          Every copy selected — nothing will be kept
        </Txt>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingTop: 4, paddingHorizontal: 16 }}>
        {group.members.map((m, i) => (
          <Tile key={m.id} m={m} keeper={i === 0} selected={selected.has(m.id)} renameTo={renames.get(m.id)} onPress={() => onToggle(m.id)} />
        ))}
      </ScrollView>
    </Card>
  );
}

function Tile({
  m,
  keeper,
  selected,
  renameTo,
  onPress,
}: {
  m: DupMember;
  keeper: boolean;
  selected: boolean;
  renameTo?: string;
  onPress: () => void;
}) {
  const c = usePalette();
  const date = shortDate(m.dateTaken);
  return (
    <Pressable onPress={onPress} style={{ width: 120 }}>
      <View style={[styles.tile, { borderColor: selected ? c.danger : keeper ? c.good : 'transparent', backgroundColor: c.sunken }]}>
        <Image source={{ uri: m.uri }} style={StyleSheet.absoluteFill} contentFit="cover" recyclingKey={m.id} />
        {selected ? <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.38)' }]} /> : null}
        {keeper ? (
          <View style={[styles.badge, { backgroundColor: c.good }]}>
            <Icon name={m.sortedName ? 'tag' : 'star'} size={11} color="#fff" />
            <Txt v="label" color="#fff" style={{ fontSize: 9, letterSpacing: 0.6 }}>
              {m.sortedName ? 'Named' : 'Best'}
            </Txt>
          </View>
        ) : null}
        <View style={styles.check}>
          <Checkbox checked={selected} tone="danger" />
        </View>
        {m.kind === 'video' ? (
          <View style={styles.dur}>
            <Icon name="play" size={11} color="#fff" />
            <Txt v="caption" color="#fff" style={{ fontSize: 11, fontWeight: '600' }}>
              {duration(m.durationMs) ?? ''}
            </Txt>
          </View>
        ) : null}
      </View>
      <Txt v="smallStrong" style={{ marginTop: 6 }} color={selected ? c.danger : c.ink}>
        {keeper ? 'Kept by default' : `${m.renamed ? 'Renamed · ' : ''}${m.exact ? 'Exact copy' : `${m.similarity}% match`}`}
      </Txt>
      <Txt v="caption" color={c.ink} numberOfLines={1} ellipsizeMode="middle">
        {m.name}
      </Txt>
      {renameTo ? (
        <Txt v="caption" color={c.accent} numberOfLines={1} ellipsizeMode="middle">
          {`→ ${renameTo}`}
        </Txt>
      ) : null}
      <Txt v="caption" color={c.muted} numberOfLines={1}>
        {m.width > 0 ? `${m.width}×${m.height} · ` : ''}
        {bytes(m.size)}
      </Txt>
      {date ? (
        <Txt v="caption" color={c.muted} numberOfLines={1}>
          {date}
        </Txt>
      ) : null}
    </Pressable>
  );
}

/** Groups under their folder's heading, folders in natural order. Every group is of one folder (Within folders). */
function folderRows(groups: DupGroup[]): Row[] {
  const byFolder = new Map<string, DupGroup[]>();
  for (const g of groups) {
    const folder = g.members[0].folder;
    const own = byFolder.get(folder);
    if (own) own.push(g);
    else byFolder.set(folder, [g]);
  }
  return [...byFolder]
    .sort(([a], [b]) => naturalCompare(a, b))
    .flatMap(([folder, own]): Row[] => [{ type: 'folder', folder, groups: own }, ...own.map((group): Row => ({ type: 'group', group }))]);
}

const selectedIn = (groups: DupGroup[], selected: Set<string>) => groups.flatMap((g) => g.members).filter((m) => selected.has(m.id));
const totalSize = (members: DupMember[]) => members.reduce((n, m) => n + m.size, 0);

/** Every copy but the best, except {ALLCAPS}_{number} names: those go only when the user ticks them. */
function defaultSelection(groups: DupGroup[]) {
  return new Set(groups.flatMap((g) => g.members.slice(1).filter((m) => !m.renamed).map((m) => m.id)));
}

/**
 * Kept copy id → new name. When a sorted name ("bali_001.jpg") is being deleted and only unsorted copies are kept,
 * the first kept copy takes that name (with its own extension). Android only: Photos can't rename.
 */
function plannedRenames(groups: DupGroup[], selected: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  if (Platform.OS !== 'android') return out;
  for (const g of groups) {
    const source = g.members.find((m) => m.sortedName && selected.has(m.id));
    const kept = g.members.filter((m) => !selected.has(m.id));
    if (!source || kept.length === 0 || kept.some((m) => m.sortedName)) continue;
    out.set(kept[0].id, stem(source.name) + extension(kept[0].name));
  }
  return out;
}

const stem = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name);
const extension = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.')) : '');

const styles = StyleSheet.create({
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  scale: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -4 },
  folderHead: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 8 },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tile: { width: 120, height: 120, borderRadius: radius.md + 2, overflow: 'hidden', borderWidth: 3 },
  badge: {
    position: 'absolute',
    top: 6,
    left: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  check: { position: 'absolute', top: 6, right: 6 },
  dur: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    backgroundColor: 'rgba(0,0,0,0.6)',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
  },
});
