import { router } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, StyleSheet, View, useColorScheme, type StyleProp, type ViewStyle } from 'react-native';
import { errorMessage, isCancelled } from '@/lib/errors';
import { bytes, plural } from '@/lib/format';
import { leaveTool } from '@/lib/leave';
import { useTaskLock } from '@/lib/tasks';
import { availableTools, type Tool } from '@/tools';
import {
  ActionButton,
  Card,
  EmptyState,
  FastList,
  Hero,
  Icon,
  Notice,
  ProgressCard,
  SectionLabel,
  Segmented,
  TABLET_MIN,
  ToolScreen,
  Txt,
  radius,
  usePageWidth,
  usePalette,
  type Action,
} from '@/ui';
import { ensureAllFilesAccess, storagePathLabel } from '../folder-access';
import { StorageAnalyser, type BigFile, type Entry, type Listing, type StorageScan, type Volume } from './engine';
import { CATEGORY_INFO, breakdown, percent, trail, type Slice, type SliceKey } from './model';

type View_ = 'folders' | 'files';

/** A colour per slice of the storage bar, for light and dark. */
const SLICE_TINT: Record<SliceKey, [string, string]> = {
  videos: ['#6A47D1', '#BBA6FF'],
  photos: ['#C2541A', '#FFA57A'],
  audio: ['#0A7D73', '#57D9CB'],
  documents: ['#1F67C2', '#7DB8FF'],
  archives: ['#8A5A00', '#F2C45C'],
  apps: ['#2E7D32', '#86D98B'],
  other: ['#7A6F8F', '#B9AFCB'],
  system: ['#8795A4', '#5B6B7C'],
};

/** Tools that free space, offered once the storage is analysed: the cleaners first, then what fits the biggest types. */
function cleanupTools(scan: StorageScan): Tool[] {
  const tools = availableTools();
  const cleaners = tools.filter((t) => t.group === 'Storage cleanup' && t.key !== 'storage');
  const size = (key: string) => scan.categories.find((c) => c.key === key)?.bytes ?? 0;
  const media = [
    size('videos') > 0 ? 'compress' : null,
    size('photos') > 0 ? 'images' : null,
    size('videos') + size('photos') > 0 ? 'duplicates' : null,
  ];
  return [...cleaners, ...tools.filter((t) => media.includes(t.key))];
}

export default function StorageScreen() {
  const c = usePalette();
  const dark = useColorScheme() === 'dark';
  const [volumes, setVolumes] = useState<Volume[] | null>(null);
  const [volumePath, setVolumePath] = useState<string | null>(null);
  const [scan, setScan] = useState<StorageScan | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState({ files: 0, bytes: 0 });
  const [view, setView] = useState<View_>('folders');
  const [path, setPath] = useState<string | null>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  useTaskLock('storage', scanning);

  const volume = volumes?.find((v) => v.path === volumePath) ?? volumes?.[0] ?? null;

  const loadVolumes = useCallback(async () => {
    try {
      const list = (await StorageAnalyser?.volumes()) ?? [];
      setVolumes(list);
      return list;
    } catch (e) {
      Alert.alert('Could not read storage', errorMessage(e));
      setVolumes([]);
      return [];
    }
  }, []);

  // The volumes and their free space, read once on open (cheap); the walk itself only runs when asked.
  useEffect(() => {
    let alive = true;
    StorageAnalyser?.volumes()
      .then((list) => alive && setVolumes(list))
      .catch(() => alive && setVolumes([]));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const sub = StorageAnalyser?.addListener('onStorageProgress', (e) => setProgress(e));
    return () => sub?.remove();
  }, []);

  // The open folder's contents, from the scan.
  useEffect(() => {
    if (!scan || path == null) return;
    let alive = true;
    StorageAnalyser?.children(path)
      .then((l) => alive && setListing(l))
      .catch((e) => alive && Alert.alert('Could not open folder', errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [scan, path]);

  const analyse = async () => {
    if (!StorageAnalyser || !ensureAllFilesAccess()) return;
    const list = await loadVolumes(); // fresh free space
    const target = list.find((v) => v.path === volume?.path) ?? list[0];
    if (!target) return;
    setVolumePath(target.path);
    setScan(null);
    setListing(null);
    setPath(null);
    setProgress({ files: 0, bytes: 0 });
    setScanning(true);
    try {
      const result = await StorageAnalyser.scan(target.path);
      setScan(result);
      setPath(result.root);
    } catch (e) {
      if (!isCancelled(e)) Alert.alert('Could not analyse storage', errorMessage(e));
    } finally {
      setScanning(false);
    }
  };

  const sideBySide = usePageWidth() >= TABLET_MIN;
  const slices = useMemo(() => (scan && volume ? breakdown(volume, scan) : []), [scan, volume]);
  const tint = (k: SliceKey) => SLICE_TINT[k][dark ? 1 : 0];
  const used = volume ? volume.total - volume.free : 0;

  const header = (
    <View style={{ gap: 12, paddingBottom: 4 }}>
      {!scan ? (
        <Hero
          title="See what fills your storage."
          body="Shows what fills your storage: kinds of files, the biggest folders and the largest files. Nothing is changed here."
        />
      ) : null}

      {volumes && volumes.length > 1 ? (
        <Segmented
          options={volumes.map((v) => ({ key: v.path, label: v.name }))}
          value={volume?.path ?? volumes[0].path}
          onChange={(p) => {
            if (scanning) return;
            setVolumePath(p);
            setScan(null);
            setListing(null);
            setPath(null);
          }}
        />
      ) : null}

      {volume ? (
        <Card style={{ gap: 10 }}>
          <SectionLabel>{volume.name}</SectionLabel>
          <Txt v="title">{`${bytes(used)} used of ${bytes(volume.total)}`}</Txt>
          <View style={[styles.bar, { backgroundColor: c.sunken }]}>
            {scan
              ? slices.map((s) => <View key={s.key} style={{ flex: s.bytes, backgroundColor: tint(s.key) }} />)
              : <View style={{ flex: used, backgroundColor: c.lit }} />}
            <View style={{ flex: Math.max(0, volume.free) }} />
          </View>
          <Txt v="small" color={c.muted}>
            {`${bytes(volume.free)} free · ${percent(used, volume.total)}% used`}
          </Txt>
        </Card>
      ) : null}

      {scanning ? (
        <ProgressCard
          progress={{ stage: `Reading · ${plural(progress.files, 'file')}`, done: progress.bytes, total: Math.max(used, progress.bytes), unit: 'bytes' }}
          onCancel={() => StorageAnalyser?.cancel()}
        />
      ) : null}

      {scan ? (
        <>
          <View style={sideBySide ? styles.pair : { gap: 12 }}>
            <Card style={[{ gap: 4 }, sideBySide && { flex: 1 }]}>
              <SectionLabel>What uses it</SectionLabel>
              {slices.map((s) => (
                <SliceRow key={s.key} slice={s} color={tint(s.key)} of={used} />
              ))}
              {scan.unreadable.length > 0 ? (
                <Txt v="caption" color={c.muted} style={{ marginTop: 6 }}>
                  Apps keep their data in folders Android doesn&apos;t let other apps read (Android/data, Android/obb); that space is counted under apps.
                </Txt>
              ) : null}
            </Card>

            <FreeUpCard scan={scan} style={sideBySide && { flex: 1 }} />
          </View>

          <Segmented
            options={[
              { key: 'folders', label: 'Folders' },
              { key: 'files', label: 'Largest files' },
            ]}
            value={view}
            onChange={setView}
          />
          {view === 'folders' && path != null ? <PathBar root={scan.root} rootName={volume?.name ?? 'Storage'} path={path} onOpen={setPath} /> : null}
          {view === 'folders' && listing && listing.path === path && listing.more > 0 ? (
            <Notice message={`${plural(listing.more, 'smaller item')} not listed.`} />
          ) : null}
        </>
      ) : null}
    </View>
  );

  const rows: (Entry | BigFile)[] = !scan ? [] : view === 'files' ? scan.biggest : listing && listing.path === path ? listing.entries : [];
  const parentSize = view === 'files' ? (scan?.biggest[0]?.size ?? 0) : (listing?.size ?? 0);

  const action: Action = scanning
    ? { label: 'Analysing…', disabled: true }
    : !StorageAnalyser
      ? { label: 'Not available here', disabled: true }
      : scan
        ? { label: 'Analyse again', icon: 'refresh', onPress: analyse }
        : { label: 'Analyse storage', icon: 'chart-donut', onPress: analyse };

  return (
    <ToolScreen
      tool="storage"
      scroll={false}
      rescan={scan ? { onPress: analyse, disabled: scanning } : undefined}
      action={scan ? undefined : <ActionButton action={action} />}
    >
      <FastList
        data={rows}
        keyExtractor={(r) => r.path}
        extraData={parentSize}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 20, flexGrow: 1 }}
        ListHeaderComponent={header}
        cards={8}
        backToTop
        resetKey={`${view}:${path}`}
        labelFor={(r) => r.name}
        ListEmptyComponent={
          scan && view === 'folders' && listing?.path === path ? (
            <EmptyState icon="folder-outline" title="Nothing in this folder" />
          ) : !scan && !scanning ? (
            <EmptyState icon="chart-donut" title="Ready when you are" body="Tap Analyse storage to read your storage. It takes a minute or two on a full device." />
          ) : null
        }
        renderItem={({ item }) =>
          'isDirectory' in item ? (
            <EntryRow entry={item} of={parentSize} onOpen={setPath} />
          ) : (
            <BigFileRow file={item} of={parentSize} />
          )
        }
      />
    </ToolScreen>
  );
}

function SliceRow({ slice, color, of }: { slice: Slice; color: string; of: number }) {
  const c = usePalette();
  const icon = slice.key === 'system' ? 'cellphone-cog' : CATEGORY_INFO[slice.key].icon;
  return (
    <View style={styles.slice}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Icon name={icon} size={18} color={c.muted} />
      <View style={{ flex: 1 }}>
        <Txt v="smallStrong" numberOfLines={1}>
          {slice.label}
        </Txt>
        {slice.files != null ? (
          <Txt v="caption" color={c.muted}>
            {plural(slice.files, 'file')}
          </Txt>
        ) : null}
      </View>
      <Txt v="smallStrong">{bytes(slice.bytes)}</Txt>
      <Txt v="caption" color={c.muted} style={{ width: 38, textAlign: 'right' }}>
        {`${percent(slice.bytes, of)}%`}
      </Txt>
    </View>
  );
}

/** Where to go to free space: the cleaners (pick one when there are several), then tools for the biggest types. */
function FreeUpCard({ scan, style }: { scan: StorageScan; style?: StyleProp<ViewStyle> }) {
  const c = usePalette();
  const tools = cleanupTools(scan);
  const cleaners = tools.filter((t) => t.group === 'Storage cleanup' && t.key !== 'storage').length;
  return (
    <Card style={[{ gap: 4 }, style]}>
      <SectionLabel>Free up space</SectionLabel>
      <Txt v="caption" color={c.muted} style={{ marginBottom: 4 }}>
        {cleaners > 1 ? 'Pick a cleaner, or shrink and sort what takes the most room.' : 'Clean up, or shrink and sort what takes the most room.'}
      </Txt>
      {tools.map((t) => (
        <ToolLink key={t.key} tool={t} />
      ))}
    </Card>
  );
}

function ToolLink({ tool }: { tool: Tool }) {
  const c = usePalette();
  const dark = useColorScheme() === 'dark';
  const tint = dark ? tool.tint.dark : tool.tint.light;
  return (
    <Pressable onPress={() => leaveTool('storage', () => router.push(tool.route as never))} style={({ pressed }) => [styles.link, { opacity: pressed ? 0.6 : 1 }]} accessibilityRole="button">
      <View style={[styles.tile, { backgroundColor: c.sunken }]}>
        <Icon name={tool.icon} size={20} color={tint} />
      </View>
      <View style={{ flex: 1 }}>
        <Txt v="smallStrong">{tool.title}</Txt>
        <Txt v="caption" color={c.muted} numberOfLines={2}>
          {tool.summary}
        </Txt>
      </View>
      <Icon name="chevron-right" size={20} color={c.faint} />
    </Pressable>
  );
}

/** Internal storage › Download › FFF: tap a folder to go back up to it. */
function PathBar({ root, rootName, path, onOpen }: { root: string; rootName: string; path: string; onOpen: (p: string) => void }) {
  const c = usePalette();
  const crumbs = trail(root, rootName, path);
  return (
    <View style={styles.crumbs}>
      {crumbs.map((p, i) => (
        <View key={p.path} style={{ flexDirection: 'row', alignItems: 'center' }}>
          {i > 0 ? <Icon name="chevron-right" size={16} color={c.faint} /> : null}
          <Pressable onPress={() => onOpen(p.path)} disabled={i === crumbs.length - 1} hitSlop={6}>
            <Txt v="smallStrong" color={i === crumbs.length - 1 ? c.ink : c.accent}>
              {p.name}
            </Txt>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

const EntryRow = memo(function EntryRow({ entry, of, onOpen }: { entry: Entry; of: number; onOpen: (p: string) => void }) {
  const c = usePalette();
  return (
    <Pressable
      onPress={() => onOpen(entry.path)}
      disabled={!entry.isDirectory}
      style={[styles.row, { backgroundColor: c.surface, borderColor: c.line }]}
    >
      <Icon name={entry.isDirectory ? 'folder' : 'file-outline'} size={22} color={entry.isDirectory ? c.accent : c.muted} />
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Txt v="smallStrong" numberOfLines={1} style={{ flex: 1 }}>
            {entry.name}
          </Txt>
          <Txt v="smallStrong">{bytes(entry.size)}</Txt>
        </View>
        <Share part={entry.size} of={of} />
        {entry.isDirectory ? (
          <Txt v="caption" color={c.muted}>
            {`${plural(entry.files, 'file')} · ${percent(entry.size, of)}%`}
          </Txt>
        ) : null}
      </View>
      {entry.isDirectory ? <Icon name="chevron-right" size={20} color={c.faint} /> : null}
    </Pressable>
  );
});

const BigFileRow = memo(function BigFileRow({ file, of }: { file: BigFile; of: number }) {
  const c = usePalette();
  return (
    <View style={[styles.row, { backgroundColor: c.surface, borderColor: c.line }]}>
      <Icon name="file-outline" size={22} color={c.muted} />
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Txt v="smallStrong" numberOfLines={1} style={{ flex: 1 }}>
            {file.name}
          </Txt>
          <Txt v="smallStrong">{bytes(file.size)}</Txt>
        </View>
        <Share part={file.size} of={of} />
        <Txt v="caption" color={c.muted} numberOfLines={1}>
          {storagePathLabel(file.folder)}
        </Txt>
      </View>
    </View>
  );
});

/** A thin bar: [part] against [of]. */
function Share({ part, of }: { part: number; of: number }) {
  const c = usePalette();
  return (
    <View style={[styles.share, { backgroundColor: c.sunken }]}>
      <View style={{ width: `${of > 0 ? Math.max(1, Math.min(100, (part / of) * 100)) : 0}%`, height: '100%', borderRadius: 2, backgroundColor: c.lit }} />
    </View>
  );
}

const styles = StyleSheet.create({
  pair: { flexDirection: 'row', gap: 12 },
  bar: { flexDirection: 'row', height: 14, borderRadius: 7, overflow: 'hidden' },
  slice: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  tile: { width: 38, height: 38, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  crumbs: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: radius.md + 2, borderWidth: 1 },
  share: { height: 4, borderRadius: 2, overflow: 'hidden' },
});
