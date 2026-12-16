import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { errorMessage } from '@/lib/errors';
import { bytes, plural } from '@/lib/format';
import { nameMatches, useSearch } from '@/lib/search';
import { Card, Divider, FastList, Icon, Notice, PasswordField, SearchField, SectionLabel, Segmented, Sheet, Txt, usePalette, type Action } from '@/ui';
import { baseName, createStorageFolderSource, ensureAllFilesAccess, parentOf, storagePathLabel } from '../folder-access';
import { FolderPickerSheet, FolderScopeCard, type FolderSource } from '../folder-picker';
import { Archiver, isPasswordError, type ArchiveInfo, type ArchiveItem } from './engine';
import { archiveBaseName, isArchiveName } from './naming';
import type { ArchiverSettings } from './settings';
import type { ArchiveJob } from './useArchiveJob';

const PREVIEW_ROWS = 6;

/** Extract: choose an archive (its contents are listed), a password if needed, where and how to extract. */
export function useExtractArchive(settings: ArchiverSettings, setSettings: (change: Partial<ArchiverSettings>) => void, job: ArchiveJob) {
  const c = usePalette();
  const [archive, setArchive] = useState<string | null>(null);
  const [info, setInfo] = useState<ArchiveInfo | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  /** Where to extract; defaults to the archive's folder. */
  const [base, setBase] = useState<string | null>(null);
  /** The sheet listing every file in the archive. */
  const [showAll, setShowAll] = useState(false);
  const search = useSearch();
  const [picker, setPicker] = useState<{ kind: 'archive' | 'folder'; source: FolderSource } | null>(null);

  const open = (kind: 'archive' | 'folder') => {
    if (ensureAllFilesAccess()) setPicker({ kind, source: createStorageFolderSource(kind === 'archive' ? { files: isArchiveName } : {}) });
  };

  /** Lists the archive's contents (also used to unlock one whose names are encrypted). */
  const read = async (path: string, pwd: string) => {
    setReading(true);
    setReadError(null);
    try {
      setInfo(await Archiver!.inspect(path, pwd));
    } catch (e) {
      setInfo(null);
      setReadError(isPasswordError(e) ? 'Wrong password.' : `Couldn't read this archive: ${errorMessage(e)}`);
    } finally {
      setReading(false);
    }
  };

  const chooseArchive = (path: string) => {
    setPicker(null);
    setArchive(path);
    setBase(parentOf(path));
    setPassword('');
    job.setOutcome(null);
    // Choosing an archive lists what's in it; nothing is extracted until Extract is tapped.
    read(path, '');
  };

  const archiveName = archive ? baseName(archive) : '';
  const folderName = archiveBaseName(archiveName);
  const destination = base ? (settings.extractInto === 'folder' ? `${base}/${folderName}` : base) : null;
  const locked = info?.needsPassword ?? false;

  const extract = () =>
    job.run(
      'Extracting',
      () =>
        Archiver!.extract({
          archive: archive!,
          destination: base!,
          newFolder: settings.extractInto === 'folder' ? folderName : '',
          password,
          conflict: settings.conflict,
        }),
      (r) =>
        `Extracted ${plural(r.extracted, 'file')} to ${storagePathLabel(r.destination)}` +
        (r.skipped > 0 ? ` · ${r.skipped} skipped (already there)` : '') +
        '.',
    );

  // The bottom button offers the next step.
  const action: Action = job.running
    ? { label: 'Working…', disabled: true }
    : !archive
      ? { label: 'Choose archive', icon: 'zip-box-outline', onPress: () => open('archive') }
      : reading
        ? { label: 'Reading archive…', disabled: true }
        : locked || readError
          ? password === ''
            ? { label: 'Enter the password', disabled: true }
            : { label: 'Unlock', icon: 'lock-open-variant-outline', onPress: () => read(archive, password) }
          : info?.encrypted && password === ''
            ? { label: 'Enter the password', disabled: true }
            : { label: 'Extract', icon: 'package-variant', onPress: extract };

  const files = (info?.items ?? []).filter((i) => !i.isDirectory);
  const found = search.searching ? files.filter((f) => nameMatches(f.name, search.q)) : files;

  const content = (
    <>
      <FolderScopeCard
        label="Archive"
        icon="zip-box-outline"
        summary={archive ? archiveName : 'No archive chosen'}
        chosen={archive != null}
        caption={
          reading
            ? 'Reading…'
            : info && !locked
              ? `${info.format} · ${plural(info.fileCount, 'file')} · ${bytes(info.totalSize)}${info.parts > 1 ? ` · ${info.parts} parts` : ''}${info.encrypted ? ' · password protected' : ''}`
              : locked
                ? `${info!.format} · password protected, contents hidden`
                : ''
        }
        prompt="Choose a ZIP, RAR or 7Z file. For split archives choose the first part: the .zip, the .part1.rar or the .001."
        onPress={() => open('archive')}
        disabled={job.running}
      >
        {readError ? <Notice tone="warn" message={readError} /> : null}
      </FolderScopeCard>

      {archive && (locked || info?.encrypted || isPasswordReadError(readError)) ? (
        <Card>
          <SectionLabel>Password</SectionLabel>
          <PasswordField value={password} onChangeText={setPassword} placeholder="Archive password" disabled={job.running} />
          <Txt v="caption" color={c.muted}>
            {locked ? 'Even the file names are encrypted. Enter the password and tap Unlock.' : 'Needed to extract the encrypted files.'}
          </Txt>
        </Card>
      ) : null}

      {info && files.length > 0 ? (
        <Card style={{ gap: 6 }}>
          <SectionLabel>{`Contents · ${info.fileCount}`}</SectionLabel>
          {files.slice(0, PREVIEW_ROWS).map((f, i) => (
            <View key={`${i}:${f.name}`}>
              {i > 0 ? <Divider /> : null}
              <EntryRow item={f} />
            </View>
          ))}
          {files.length > PREVIEW_ROWS ? (
            <Pressable onPress={() => setShowAll(true)} style={styles.row}>
              <Txt v="smallStrong" color={c.accent}>
                {`Show all ${files.length}${info.fileCount > files.length ? ` of ${info.fileCount}` : ''}`}
              </Txt>
              <Icon name="chevron-right" size={18} color={c.accent} />
            </Pressable>
          ) : null}
        </Card>
      ) : null}

      {showAll && info ? (
        <Sheet
          visible
          title={`Contents · ${info.fileCount}`}
          closeLabel={null}
          onClose={() => setShowAll(false)}
          confirm={{ label: 'Done', onPress: () => setShowAll(false) }}
        >
          <SearchField
            value={search.query}
            onChangeText={search.setQuery}
            placeholder="Search files"
            note={search.searching ? `${found.length} of ${files.length}` : null}
            style={{ marginHorizontal: 16, marginBottom: 8 }}
          />
          <FastList
            data={found}
            keyExtractor={(f, i) => `${i}:${f.name}`}
            resetKey={search.q}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <Txt v="small" color={c.muted} style={{ paddingVertical: 12 }}>
                {`No files match “${search.q}”.`}
              </Txt>
            }
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }}
            ItemSeparatorComponent={Divider}
            backToTop
            labelFor={(f) => baseName(f.name)}
            ListFooterComponent={
              info.fileCount > files.length ? (
                <Txt v="caption" color={c.muted} style={{ paddingVertical: 12 }}>
                  {`The first ${files.length} of ${info.fileCount} files are listed.`}
                </Txt>
              ) : null
            }
            renderItem={({ item }) => <EntryRow item={item} />}
          />
        </Sheet>
      ) : null}

      {archive ? (
        <>
          <FolderScopeCard
            label="Extract to"
            icon="folder-download-outline"
            summary={destination ? storagePathLabel(destination) : 'No folder chosen'}
            chosen={destination != null}
            caption={
              settings.extractInto === 'folder'
                ? `A new folder named “${folderName}” is made for the files (with a number added if that name is taken).`
                : 'Files go straight into this folder.'
            }
            prompt="Choose where to extract the files."
            onPress={() => open('folder')}
            disabled={job.running}
          />
          <Card style={{ gap: 12 }}>
            <SectionLabel>Options</SectionLabel>
            <Segmented
              options={[
                { key: 'folder', label: 'New folder' },
                { key: 'here', label: 'Here' },
              ]}
              value={settings.extractInto}
              onChange={(extractInto) => setSettings({ extractInto })}
              disabled={job.running}
            />
            <Txt v="smallStrong">If a file already exists</Txt>
            <Segmented
              options={[
                { key: 'keep', label: 'Keep both' },
                { key: 'replace', label: 'Replace' },
                { key: 'skip', label: 'Skip' },
              ]}
              value={settings.conflict}
              onChange={(conflict) => setSettings({ conflict })}
              disabled={job.running}
            />
          </Card>
        </>
      ) : null}

      {picker?.kind === 'archive' ? (
        <FolderPickerSheet
          title="Choose an archive"
          source={picker.source}
          mode="single"
          selectable="files"
          initialIds={archive ? [archive] : null}
          onClose={() => setPicker(null)}
          onConfirm={(ids) => ids[0] && chooseArchive(ids[0])}
        />
      ) : null}
      {picker?.kind === 'folder' ? (
        <FolderPickerSheet
          title="Extract into"
          source={picker.source}
          mode="single"
          initialIds={base ? [base] : null}
          onClose={() => setPicker(null)}
          onConfirm={(ids) => {
            setPicker(null);
            if (ids[0]) setBase(ids[0]);
          }}
        />
      ) : null}
    </>
  );

  return { content, action };
}

function EntryRow({ item }: { item: ArchiveItem }) {
  const c = usePalette();
  return (
    <View style={styles.entry}>
      <Icon name="file-outline" size={18} color={c.muted} />
      <Txt v="small" numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1 }}>
        {item.name}
      </Txt>
      <Txt v="caption" color={c.muted}>
        {bytes(item.size)}
      </Txt>
    </View>
  );
}

function isPasswordReadError(error: string | null) {
  return error === 'Wrong password.';
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
});
