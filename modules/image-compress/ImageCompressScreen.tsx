import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Image } from 'expo-image';
import { memo, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { errorMessage, isCancelled } from '@/lib/errors';
import { bytes, percentSaved, plural } from '@/lib/format';
import { nameMatches, useSearch } from '@/lib/search';
import { toggled } from '@/lib/sets';
import { usePersistentState } from '@/lib/settings';
import { useSavedScan } from '@/lib/leave';
import { useTaskLock } from '@/lib/tasks';
import {
  ActionButton,
  Button,
  Card,
  Checkbox,
  Divider,
  EmptyState,
  FastList,
  Hero,
  Icon,
  ProgressBar,
  SearchField,
  SectionLabel,
  Segmented,
  ToggleRow,
  ToolScreen,
  Txt,
  radius,
  usePalette,
  type Action,
  SelectAllNone,
  SavedScanNotice,
} from '@/ui';
import { createStorageFolderSource, ensureAllFilesAccess, storagePathLabel } from '../folder-access';
import { FolderPickerSheet, FolderScopeCard, type FolderSource } from '../folder-picker';
import { useMediaScope } from '../media-library';
import { ImageCompressor, type ImageAsset } from './engine';
import { JPEG_QUALITY, MAX_EDGE, MIN_IMAGE_BYTES, downscaleTarget, levelFor, tally, type JobStatus } from './model';
import { DEFAULT_IMAGE_COMPRESS_SETTINGS, type ImageCompressSettings } from './settings';

type Phase = 'browse' | 'running' | 'done';
const KEEP_AWAKE_TAG = 'filetoolkit-image-compress';
const MIN_LABEL = bytes(MIN_IMAGE_BYTES);

export default function ImageCompressScreen() {
  const c = usePalette();
  const [settings, setSettings, settingsReady] = usePersistentState<ImageCompressSettings>('images.settings', DEFAULT_IMAGE_COMPRESS_SETTINGS);
  /** null = loading. */
  const [images, setImages] = useState<ImageAsset[] | null>(null);
  /** False until the user asks for the list, so nothing is read on open. */
  const [listed, setListed] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<Record<string, JobStatus>>({});
  const [phase, setPhase] = useState<Phase>('browse');
  /** The images of the current or last run. */
  const [batch, setBatch] = useState<ImageAsset[]>([]);
  /** The picker for where copies go, while open. */
  const [copyPicker, setCopyPicker] = useState<FolderSource | null>(null);
  const copying = settings.output === 'copy';
  const chooseCopyFolder = () => {
    if (ensureAllFilesAccess()) setCopyPicker(createStorageFolderSource({ protect: true }));
  };
  useTaskLock('images', phase === 'running');

  // An image list not compressed yet can be saved when leaving, and is back next time.
  type Saved = Pick<ImageCompressSettings, 'folderIds' | 'includeSubfolders' | 'copyFolder'> & { images: ImageAsset[]; selected: Set<string> };
  const savedScan = useSavedScan<Saved>('images', {
    hasScan: phase === 'browse' && (images?.length ?? 0) > 0,
    ready: settingsReady,
    snapshot: () => ({
      folderIds: settings.folderIds,
      includeSubfolders: settings.includeSubfolders,
      copyFolder: settings.copyFolder,
      images: images ?? [],
      selected,
    }),
    restore: ({ images: list, selected: ticked, ...folders }) => {
      setSettings((cur) => ({ ...cur, ...folders }));
      setImages(list);
      setSelected(ticked);
      setStatus({});
      setListed(true);
      setPhase('browse');
    },
  });

  /** Forgets the list: it is read again when the user asks. */
  const reset = () => {
    setImages(null);
    setStatus({});
    setSelected(new Set());
    setListed(false);
  };

  const scope = useMediaScope({
    kind: 'photo',
    folderIds: settings.folderIds,
    includeSubfolders: settings.includeSubfolders,
    onChange: (folderIds, includeSubfolders) => {
      setSettings((s) => ({ ...s, folderIds, includeSubfolders }));
      reset();
    },
    deniedMessage: 'Allow access to your photos to compress them.',
    caption: `PNG and JPEG images over ${MIN_LABEL} in these folders are listed.`,
    prompt: `Choose all folders or specific ones to list their images over ${MIN_LABEL}.`,
    disabled: phase === 'running',
  });

  /** Clears results and reads the image list again. Only ever runs when the user asks. */
  const listImages = () =>
    scope.withAccess(async () => {
      const { folderIds, includeSubfolders, png, jpeg } = settings;
      if (folderIds == null) return;
      setImages(null);
      setStatus({});
      setSelected(new Set());
      setPhase('browse');
      setListed(true);
      try {
        setImages(await ImageCompressor.listImages({ folderIds, includeSubfolders, minSize: MIN_IMAGE_BYTES, png, jpeg }));
        savedScan.scanned();
      } catch (e) {
        Alert.alert('Could not read images', errorMessage(e));
        setImages([]);
      }
    });

  useEffect(() => {
    const sub = ImageCompressor.addListener('onImageResult', (r) => {
      const st: JobStatus =
        r.status === 'optimized'
          ? {
              kind: 'done',
              newSize: r.newSize,
              resized: r.width && r.height ? { width: r.width, height: r.height } : undefined,
              copy: r.path ?? undefined,
            }
          : { kind: r.status, reason: r.reason };
      setStatus((s) => ({ ...s, [r.id]: st }));
    });
    return () => sub.remove();
  }, []);

  const search = useSearch();
  const found = useMemo(() => (images ?? []).filter((v) => nameMatches(v.name, search.q)), [images, search.q]);
  const allOn = found.length > 0 && found.every((v) => selected.has(v.id));
  const chosen = useMemo(() => (images ?? []).filter((v) => selected.has(v.id)), [images, selected]);
  const before = chosen.reduce((n, v) => n + v.size, 0);
  const counts = tally(batch, status);

  const toggle = (id: string) => {
    if (phase !== 'browse') return;
    setSelected((cur) => toggled(cur, id));
  };

  const start = async () => {
    // Rewriting the files in place needs all files access.
    if (!ensureAllFilesAccess()) return;
    const run = chosen;
    const { shrinkLarge, stripMetadata, keepHdr, copyFolder } = settings;
    const copyTo = copying ? copyFolder : null;
    if (copying && copyTo == null) return;
    // Anything beyond lossless is said plainly first when the originals are replaced: they can't be had back.
    const big = shrinkLarge ? run.filter((v) => downscaleTarget(v) != null).length : 0;
    const changes = [
      big > 0 ? `About ${plural(big, 'photo')} over ${MAX_EDGE} px will be resized, losing some fine detail.` : null,
      stripMetadata ? 'Location, camera details and thumbnails will be removed; the date taken stays.' : null,
      !keepHdr ? 'HDR gain maps will be removed: HDR photos will show as standard ones.' : null,
    ].filter((x): x is string => x != null);
    if (!copying && changes.length > 0) {
      const ok = await new Promise<boolean>((resolve) =>
        Alert.alert(
          'Replace the originals?',
          `${changes.join('\n\n')}\n\nThe files are changed in place and can't be restored.`,
          [
            { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
            { text: 'Compress', style: 'destructive', onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) },
        ),
      );
      if (!ok) return;
    }
    setBatch(run);
    setStatus(Object.fromEntries(run.map((v) => [v.id, { kind: 'working' } as JobStatus])));
    setPhase('running');
    await activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    try {
      await ImageCompressor.optimize({
        ids: run.map((v) => v.id),
        level: levelFor(settings.effort),
        maxEdge: shrinkLarge ? MAX_EDGE : 0,
        quality: JPEG_QUALITY,
        stripMetadata,
        keepHdr,
        copyTo,
      });
    } catch (e) {
      if (!isCancelled(e)) Alert.alert('Stopped', errorMessage(e));
    } finally {
      deactivateKeepAwake(KEEP_AWAKE_TAG);
    }
    // Anything without a result was never started (cancelled).
    setStatus((s) => {
      const next = { ...s };
      for (const v of run) if (next[v.id]?.kind === 'working') next[v.id] = { kind: 'skipped', reason: 'Cancelled' };
      return next;
    });
    setPhase('done');
    savedScan.acted();
  };

  const browsing = phase === 'browse';
  const visible = browsing ? found : batch.filter((v) => nameMatches(v.name, search.q));
  const rowState = useMemo(() => ({ selected, status, browsing }), [selected, status, browsing]);

  const header = (
    <View style={{ gap: 12, paddingBottom: 4 }}>
      {browsing ? (
        <>
          <Hero
            title="Shrink images, losslessly."
            body="Makes PNG and JPEG files smaller without changing a single pixel, date or location. Each result is checked before it replaces the original."
          />
          {scope.card}
          <SavedScanNotice savedAt={savedScan.savedAt} onDiscard={savedScan.discard} />
          <Card style={{ gap: 12 }}>
            <SectionLabel>Images</SectionLabel>
            <ToggleRow
              label="PNG"
              icon="image-outline"
              subtitle="Screenshots, graphics, saved images (oxipng)"
              value={settings.png}
              onChange={(png) => {
                setSettings((s) => ({ ...s, png }));
                reset();
              }}
            />
            <Divider />
            <ToggleRow
              label="JPEG"
              icon="camera-outline"
              subtitle="Photos (mozjpeg: better coding of the same picture)"
              value={settings.jpeg}
              onChange={(jpeg) => {
                setSettings((s) => ({ ...s, jpeg }));
                reset();
              }}
            />
            <Divider />
            <SectionLabel>PNG effort</SectionLabel>
            <Segmented
              options={[
                { key: 'standard', label: 'Standard' },
                { key: 'thorough', label: 'Thorough' },
              ]}
              value={settings.effort}
              onChange={(effort) => setSettings((s) => ({ ...s, effort }))}
            />
            <Txt v="caption" color={c.muted}>
              {settings.effort === 'thorough'
                ? 'Tries more ways to pack each PNG: a few percent smaller, several times slower.'
                : "oxipng's default: most of the savings, quickly."}
            </Txt>
          </Card>
          <Card style={{ gap: 12 }}>
            <SectionLabel>Save</SectionLabel>
            <Segmented
              options={[
                { key: 'replace', label: 'Replace originals' },
                { key: 'copy', label: 'Copies in a folder' },
              ]}
              value={settings.output}
              onChange={(output) => setSettings((s) => ({ ...s, output }))}
            />
            <Txt v="caption" color={c.muted}>
              {copying
                ? 'Originals stay. Smaller copies go to the folder below, same name and date. Images that can\'t shrink aren\'t copied.'
                : 'Each smaller result is written over its original, keeping its name and date.'}
            </Txt>
          </Card>
          {copying ? (
            <FolderScopeCard
              label="Save copies to"
              icon="folder-download-outline"
              summary={settings.copyFolder ? storagePathLabel(settings.copyFolder) : 'No folder chosen'}
              chosen={settings.copyFolder != null}
              caption="Copies of the compressed images go here."
              prompt="Choose the folder the compressed copies go to."
              onPress={chooseCopyFolder}
            />
          ) : null}
          <Card style={{ gap: 12 }}>
            <SectionLabel>Changes</SectionLabel>
            <ToggleRow
              label={`Resize photos over ${MAX_EDGE} px`}
              icon="resize"
              subtitle={`Bigger JPEGs are resized to ${MAX_EDGE} px on the long side at quality ${JPEG_QUALITY}. Not lossless.`}
              value={settings.shrinkLarge}
              onChange={(shrinkLarge) => setSettings((s) => ({ ...s, shrinkLarge }))}
            />
            <Divider />
            <ToggleRow
              label="Strip metadata"
              icon="tag-off-outline"
              subtitle="Removes location, camera details, comments and thumbnails. Keeps the date taken, orientation and colours."
              value={settings.stripMetadata}
              onChange={(stripMetadata) => setSettings((s) => ({ ...s, stripMetadata }))}
            />
            <Divider />
            <ToggleRow
              label="Keep HDR"
              icon="brightness-7"
              subtitle={
                settings.keepHdr
                  ? 'iPhone and Ultra HDR photos keep their gain map, so they still light up on HDR screens.'
                  : 'HDR photos become standard ones, a little smaller.'
              }
              value={settings.keepHdr}
              onChange={(keepHdr) => setSettings((s) => ({ ...s, keepHdr }))}
            />
          </Card>
        </>
      ) : null}

      {images != null && images.length > 0 ? (
        <SectionLabel
          style={{ marginTop: 6 }}
          right={
            browsing && found.length > 0 ? (
              <SelectAllNone
                all={allOn ? null : () => setSelected((cur) => new Set([...cur, ...found.map((v) => v.id)]))}
                none={
                  found.some((v) => selected.has(v.id))
                    ? () => setSelected((cur) => new Set([...cur].filter((id) => !found.some((v) => v.id === id))))
                    : null
                }
              />
            ) : null
          }
        >
          {browsing ? `Images over ${MIN_LABEL} · ${images.length}` : `Batch · ${batch.length}`}
        </SectionLabel>
      ) : null}
    </View>
  );

  // The bottom button always offers the next step: Choose folders → Find images → Compress.
  const browseAction: Action = !scope.chosen
    ? { label: 'Choose folders', icon: 'folder-multiple-outline', onPress: scope.open }
    : !settings.png && !settings.jpeg
      ? { label: 'Turn on PNG or JPEG', disabled: true }
      : !listed
        ? { label: 'Find images', icon: 'magnify', onPress: listImages }
        : images == null
          ? { label: 'Reading images…', disabled: true }
          : chosen.length === 0
            ? { label: 'Select images to compress', disabled: true }
            : copying && settings.copyFolder == null
              ? { label: 'Choose where copies go', icon: 'folder-download-outline', onPress: chooseCopyFolder }
              : { label: `Compress ${chosen.length} · ${bytes(before)}`, icon: 'arrow-collapse-all', onPress: start };

  return (
    <ToolScreen
      tool="images"
      scroll={false}
      rescan={listed && browsing ? { onPress: listImages, disabled: images == null } : undefined}
      top={
        images != null && images.length > 0 ? (
          <SearchField
            value={search.query}
            onChangeText={search.setQuery}
            placeholder="Search images"
            note={search.searching ? `${visible.length} of ${browsing ? images.length : batch.length}` : null}
          />
        ) : null
      }
      action={
        browsing ? (
          <ActionButton action={browseAction} />
        ) : (
          <BatchPanel
            running={phase === 'running'}
            total={batch.length}
            finished={counts.finished}
            done={counts.done}
            skipped={counts.skipped}
            failed={counts.failed}
            saved={counts.saved}
            onCancel={() => ImageCompressor.cancel()}
            onDone={listImages}
          />
        )
      }
    >
      <FastList
        data={images == null ? [] : visible}
        keyExtractor={(v) => v.id}
        extraData={rowState}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 20, flexGrow: 1 }}
        ListHeaderComponent={header}
        ItemSeparatorComponent={Gap}
        backToTop
        resetKey={search.q}
        keyboardShouldPersistTaps="handled"
        labelFor={(v) => v.name}
        ListEmptyComponent={
          !scope.chosen ? (
            <EmptyState icon="folder-search-outline" title="Choose folders first" body={`Pick all folders or specific ones to list their images over ${MIN_LABEL}.`} />
          ) : !listed ? (
            <EmptyState icon="image-search-outline" title="Ready when you are" body={`Tap Find images to look for PNG and JPEG images over ${MIN_LABEL}.`} />
          ) : images == null ? (
            <View style={styles.loading}>
              <ActivityIndicator color={c.accent} />
              <Txt v="small" color={c.muted}>
                Reading images…
              </Txt>
            </View>
          ) : search.searching && images.length > 0 ? (
            <EmptyState icon="image-search-outline" title={`No images match “${search.q}”`} />
          ) : (
            <EmptyState icon="image-search-outline" title={`No images over ${MIN_LABEL} here`} />
          )
        }
        renderItem={({ item }) => (
          <ImageRow
            v={item}
            status={status[item.id] ?? PENDING}
            selected={selected.has(item.id)}
            editable={browsing}
            shrinkTo={browsing && settings.shrinkLarge ? sizeLabel(downscaleTarget(item)) : null}
            onToggle={toggle}
          />
        )}
      />
      {copyPicker ? (
        <FolderPickerSheet
          title="Save copies to"
          source={copyPicker}
          mode="single"
          initialIds={settings.copyFolder ? [settings.copyFolder] : null}
          onClose={() => setCopyPicker(null)}
          onConfirm={(ids) => {
            setCopyPicker(null);
            if (ids[0]) setSettings((s) => ({ ...s, copyFolder: ids[0] }));
          }}
        />
      ) : null}
    </ToolScreen>
  );
}

function BatchPanel(p: {
  running: boolean;
  total: number;
  finished: number;
  done: number;
  skipped: number;
  failed: number;
  saved: number;
  onCancel: () => void;
  onDone: () => void;
}) {
  const c = usePalette();
  const rest = [p.skipped > 0 ? `${p.skipped} skipped` : null, p.failed > 0 ? `${p.failed} failed` : null].filter(Boolean).join(' · ');
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {p.running ? <ActivityIndicator size="small" color={c.accent} /> : <Icon name="check-circle" size={22} color={c.good} />}
        <Txt v="bodyStrong" style={{ flex: 1 }}>
          {p.running ? `Compressing · ${p.finished} of ${p.total}` : `${plural(p.done, 'image')} compressed${rest ? ` · ${rest}` : ''}`}
        </Txt>
        <Txt v="smallStrong" color={c.good}>{`${bytes(p.saved)} saved`}</Txt>
      </View>
      {p.running ? (
        <>
          <View style={{ flexDirection: 'row' }}>
            <ProgressBar progress={p.total ? p.finished / p.total : 0} />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Txt v="caption" color={c.muted} style={{ flex: 1 }}>
              Keep the app open. Cancel stops after the images in progress.
            </Txt>
            <Button label="Cancel" variant="secondary" size="sm" onPress={p.onCancel} />
          </View>
        </>
      ) : (
        <Button label="Done" onPress={p.onDone} />
      )}
    </>
  );
}

const PENDING: JobStatus = { kind: 'pending' };
const sizeLabel = (s: { width: number; height: number } | null | undefined) => (s ? `${s.width}×${s.height}` : null);
const Gap = () => <View style={{ height: 8 }} />;

const ImageRow = memo(function ImageRow({
  v,
  status,
  selected,
  editable,
  shrinkTo,
  onToggle,
}: {
  v: ImageAsset;
  status: JobStatus;
  selected: boolean;
  editable: boolean;
  /** "W×H" when it is to be resized. */
  shrinkTo: string | null;
  onToggle: (id: string) => void;
}) {
  const c = usePalette();
  return (
    <Pressable
      onPress={() => onToggle(v.id)}
      disabled={!editable}
      style={[styles.row, { backgroundColor: c.surface, borderColor: selected && editable ? c.accent : c.line }]}
    >
      {editable ? <Checkbox checked={selected} /> : null}
      <View style={[styles.thumb, { backgroundColor: c.sunken }]}>
        <Image source={{ uri: v.uri }} style={StyleSheet.absoluteFill} contentFit="cover" recyclingKey={v.id} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt v="smallStrong" numberOfLines={1}>
          {v.name}
        </Txt>
        <Txt v="caption" color={c.muted} numberOfLines={1}>
          {[bytes(v.size), v.format.toUpperCase(), v.width > 0 ? `${v.width}×${v.height}` : null, v.folder].filter(Boolean).join(' · ')}
        </Txt>
        {shrinkTo != null && status.kind === 'pending' ? (
          <Txt v="caption" color={c.warn} numberOfLines={1}>
            {`Will be resized to ${shrinkTo}`}
          </Txt>
        ) : null}
        <StatusLine v={v} status={status} />
      </View>
    </Pressable>
  );
});

function StatusLine({ v, status }: { v: ImageAsset; status: JobStatus }) {
  const c = usePalette();
  switch (status.kind) {
    case 'pending':
      return null;
    case 'working':
      return (
        <Txt v="caption" color={c.muted}>
          Waiting…
        </Txt>
      );
    case 'done':
      return (
        <Txt v="caption" color={c.good} style={{ fontWeight: '700' }}>
          {`→ ${bytes(status.newSize)} (−${percentSaved(v.size, status.newSize)}%) · ${status.resized ? `resized to ${sizeLabel(status.resized)}` : 'identical pixels'}${status.copy ? ` · saved as ${status.copy.slice(status.copy.lastIndexOf('/') + 1)}` : ''}`}
        </Txt>
      );
    case 'skipped':
      return (
        <Txt v="caption" color={c.muted} numberOfLines={2}>
          {`Skipped: ${status.reason}`}
        </Txt>
      );
    case 'failed':
      return (
        <Txt v="caption" color={c.danger} numberOfLines={2}>
          {`Failed: ${status.reason}`}
        </Txt>
      );
  }
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingVertical: 48 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 10,
    borderRadius: radius.md + 2,
    borderWidth: 1,
  },
  thumb: { width: 60, height: 60, borderRadius: radius.md, overflow: 'hidden' },
});
