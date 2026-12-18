import { memo, useCallback, useMemo } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { plural } from '@/lib/format';
import { nameMatches, useSearch } from '@/lib/search';
import { toggled } from '@/lib/sets';
import {
  ActionButton,
  Checkbox,
  FastList,
  Hero,
  Icon,
  Notice,
  ProgressCard,
  SearchField,
  SectionLabel,
  StatRow,
  ToolScreen,
  Txt,
  radius,
  usePalette,
  type Action,
  SelectAllNone,
} from '@/ui';
import { FolderAccess, useFolderTool } from '../folder-access';
import { stageSuffixOf } from '../file-rename/model';
import { buildScan, targetsFor, type CodeFile, type CodeScan } from './model';

/** A read folder, and the files left out by tapping them. */
interface CodesData {
  rootName: string;
  scan: CodeScan;
  excluded: Set<string>;
}

type Row = { type: 'head'; key: string; title: string } | { type: 'file'; key: string; file: CodeFile };

export default function CodeRenameScreen() {
  const c = usePalette();
  const tool = useFolderTool<CodesData>({
    storageKey: 'codes.folder',
    tool: 'codes',
    task: 'codes',
    noun: 'file',
    plural: 'files',
    chooseTitle: 'Choose a folder',
    caption: 'Files directly inside are renamed to their code; subfolders and hidden files are left alone.',
    prompt: 'Choose the folder that holds the videos to rename.',
    readStage: 'Reading files',
    read: async (uri) => {
      const listing = await FolderAccess.listFolder(uri);
      return { rootName: listing.rootName, scan: buildScan(listing.rootName, listing.children), excluded: new Set() };
    },
  });
  const data = tool.data;
  const { setData, busy } = tool;

  const targets = useMemo(() => (data ? targetsFor(data.scan, data.excluded) : null), [data]);
  const pending = useMemo(
    () => (data && targets ? data.scan.files.filter((f) => targets.get(f.uri) != null && targets.get(f.uri) !== f.name) : []),
    [data, targets],
  );

  // Searching filters the list (by current or new name); Rename still covers every file.
  const search = useSearch();
  const rows = useMemo(() => {
    if (!data || !targets) return [];
    const renaming: Row[] = [];
    const named: Row[] = [];
    const none: Row[] = [];
    for (const file of data.scan.files) {
      if (!nameMatches(file.name, search.q) && !nameMatches(targets.get(file.uri) ?? '', search.q)) continue;
      const row: Row = { type: 'file', key: file.uri, file };
      if (file.code == null) none.push(row);
      else if (!data.excluded.has(file.uri) && targets.get(file.uri) === file.name) named.push(row);
      else renaming.push(row);
    }
    const out: Row[] = [];
    const section = (title: string, list: Row[]) => {
      if (list.length === 0) return;
      out.push({ type: 'head', key: `h:${title}`, title: `${title} · ${list.length}` });
      out.push(...list);
    };
    section('To rename', renaming);
    section('Already named', named);
    section('No code found', none);
    return out;
  }, [data, targets, search.q]);

  /** The files shown that can be ticked (those with a code): Select all / none act on these. */
  const tickable = useMemo(() => rows.flatMap((r) => (r.type === 'file' && r.file.code != null ? [r.file.uri] : [])), [rows]);
  const include = (on: boolean) =>
    setData((d) => {
      if (!d) return d;
      const excluded = new Set(d.excluded);
      for (const uri of tickable) {
        if (on) excluded.delete(uri);
        else excluded.add(uri);
      }
      return { ...d, excluded };
    });

  const toggleFile = useCallback(
    (uri: string) => {
      if (busy) return;
      setData((d) => (d ? { ...d, excluded: toggled(d.excluded, uri) } : d));
    },
    [busy, setData],
  );

  const confirmRename = () => {
    if (pending.length === 0 || !targets) return;
    const first = pending[0];
    Alert.alert(
      `Rename ${plural(pending.length, 'file')}?`,
      `Each file is renamed to its code, keeping its extension (e.g. ${first.name} → ${targets.get(first.uri)}). A code that's already taken gets (2), (3) …`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Rename',
          onPress: () =>
            tool.rename(pending.map((f) => ({ uri: f.uri, name: f.name, target: targets.get(f.uri)!, stageSuffix: stageSuffixOf(f.name) }))),
        },
      ],
    );
  };

  // ---------- render ----------

  const shown = !tool.scanning && data != null;
  let notice: string | null = null;
  // The bottom button always offers the next step: Choose folder → Scan → Rename.
  let action: Action = busy
    ? { label: 'Working…', disabled: true }
    : tool.chosen
      ? { label: 'Scan', icon: 'magnify-scan', onPress: tool.scan }
      : { label: 'Choose folder', icon: 'folder-multiple-outline', onPress: tool.choose };
  if (!shown) {
    if (!tool.scanning) notice = tool.message ?? (tool.chosen && !tool.attempted ? 'Tap Scan to find the codes.' : 'Choose a folder to rename its files.');
  } else {
    if (data.scan.files.length === 0) notice = 'No files found directly in this folder. Files inside subfolders are not included.';
    else if (tool.message) notice = tool.message;
    else notice = 'Tap a file to leave it out.';
    if (!tool.renaming) {
      action =
        pending.length === 0
          ? { label: 'Nothing to rename', disabled: true }
          : { label: `Rename ${plural(pending.length, 'file')}`, icon: 'rename-box', onPress: confirmRename };
    }
  }

  const coded = data?.scan.files.filter((f) => f.code != null).length ?? 0;
  const header = (
    <View style={styles.header}>
      <Hero
        title="Keep only the code."
        body="Renames each video to its release code and nothing else: “[TANP-035] [ENGLISH SUBTITLE] … - ROSHY.TV.mp4” becomes TANP-035.mp4, “FC2-PPV-4949997 Half price…” becomes FC2-PPV-4949997.mp4. Parts stay apart (ABC-123-CD2); files without a code are left alone."
      />
      {tool.card}
      <StatRow
        items={[
          { label: 'Files', value: shown ? String(data.scan.files.length) : '–' },
          { label: 'With code', value: shown ? String(coded) : '–' },
          { label: 'To rename', value: shown ? String(pending.length) : '–', tone: 'accent' },
        ]}
      />
      <SectionLabel
        style={{ marginTop: 10 }}
        right={
          data && tickable.length > 0 ? (
            <SelectAllNone
              disabled={busy}
              all={tickable.some((u) => data.excluded.has(u)) ? () => include(true) : null}
              none={tickable.some((u) => !data.excluded.has(u)) ? () => include(false) : null}
            />
          ) : null
        }
      >
        Files
      </SectionLabel>
      {notice ? <Notice message={notice} /> : null}
      {busy ? <ProgressCard progress={tool.progress} /> : null}
    </View>
  );

  return (
    <ToolScreen
      tool="codes"
      scroll={false}
      rescan={data && !tool.blocked ? { onPress: tool.scan, disabled: busy } : undefined}
      action={<ActionButton action={action} />}
      top={
        shown && data.scan.files.length > 0 ? (
          <SearchField
            value={search.query}
            onChangeText={search.setQuery}
            placeholder="Search files"
            note={search.searching ? `${rows.filter((r) => r.type === 'file').length} of ${data.scan.files.length}` : null}
          />
        ) : null
      }
    >
      <FastList
        data={shown ? rows : EMPTY_ROWS}
        keyExtractor={(r) => r.key}
        getItemType={(r) => r.type}
        extraData={targets}
        ListHeaderComponent={header}
        contentContainerStyle={styles.content}
        backToTop
        resetKey={search.q}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          shown && search.searching ? (
            <Txt v="small" color={c.muted} style={{ textAlign: 'center', marginTop: 16 }}>
              {`No files match “${search.q}”.`}
            </Txt>
          ) : null
        }
        labelFor={(r) => (r.type === 'file' ? (r.file.code ?? r.file.name).slice(0, 1).toUpperCase() : null)}
        renderItem={({ item: r }) =>
          r.type === 'head' ? (
            <Txt v="label" style={styles.head}>
              {r.title}
            </Txt>
          ) : (
            <FileRow
              file={r.file}
              target={targets?.get(r.file.uri) ?? null}
              excluded={data?.excluded.has(r.file.uri) ?? false}
              onToggle={toggleFile}
            />
          )
        }
      />
    </ToolScreen>
  );
}

const EMPTY_ROWS: Row[] = [];

const FileRow = memo(function FileRow({
  file,
  target,
  excluded,
  onToggle,
}: {
  file: CodeFile;
  target: string | null;
  excluded: boolean;
  onToggle: (uri: string) => void;
}) {
  const c = usePalette();
  const changes = target != null && target !== file.name;
  return (
    <Pressable
      onPress={() => onToggle(file.uri)}
      disabled={file.code == null}
      style={[styles.item, { backgroundColor: c.surface, borderColor: c.line }]}
    >
      <Checkbox checked={target != null} disabled={file.code == null} />
      <View style={{ flex: 1, gap: 2 }}>
        <Txt v="small" color={changes || file.code == null ? c.muted : c.ink} numberOfLines={1} ellipsizeMode="middle">
          {file.name}
        </Txt>
        {changes ? (
          <View style={styles.row}>
            <Icon name="arrow-right" size={14} color={c.accent} />
            <Txt v="smallStrong" color={c.accent} numberOfLines={1} style={{ flexShrink: 1 }}>
              {target}
            </Txt>
          </View>
        ) : excluded ? (
          <Txt v="caption" color={c.faint}>{`Left out · would be ${file.code}`}</Txt>
        ) : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingBottom: 24 },
  header: { gap: 12, paddingBottom: 4 },
  head: { paddingTop: 12, paddingBottom: 8, paddingHorizontal: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    marginBottom: 8,
    borderRadius: radius.md + 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
