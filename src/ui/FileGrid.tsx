import { Image } from 'expo-image';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { pictureUri, previewKind } from '@/lib/preview';
import { Checkbox, Icon, SearchField, Txt } from './components';
import { usePageWidth } from './layout';
import { radius, usePalette, type IconName } from './theme';

export type FileView = 'list' | 'grid';

/** Space around each tile. A grid's list gets [gridContent]; full-width rows in it add this much at the sides. */
export const TILE_GAP = 4;
export const gridContent = { paddingHorizontal: 16 - TILE_GAP, paddingBottom: 24 };

/** Tiles per row: 3 on a phone, more on wider screens. */
export function useGridColumns(): number {
  return Math.max(3, Math.floor(usePageWidth() / 130));
}

/** Switches a file list between rows and thumbnails; its icon is the view it switches to. */
function ViewSwitch({ view, onChange }: { view: FileView; onChange: (view: FileView) => void }) {
  const c = usePalette();
  const grid = view === 'grid';
  return (
    <Pressable
      onPress={() => onChange(grid ? 'list' : 'grid')}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={grid ? 'Show as list' : 'Show as thumbnails'}
      style={({ pressed }) => [styles.switch, { backgroundColor: c.surface, borderColor: c.line, opacity: pressed ? 0.7 : 1 }]}
    >
      <Icon name={grid ? 'view-list-outline' : 'view-grid-outline'} size={22} color={c.accent} />
    </Pressable>
  );
}

/** The search box of a file list, with the list / thumbnails switch beside it. */
export function FileSearch({ view, onChangeView, ...search }: ComponentProps<typeof SearchField> & { view: FileView; onChangeView: (view: FileView) => void }) {
  return (
    <View style={styles.searchRow}>
      <SearchField {...search} style={styles.search} />
      <ViewSwitch view={view} onChange={onChangeView} />
    </View>
  );
}

/** One file or folder in a thumbnail view: the photo, a frame of the video, or else its icon. */
export function FileTile({
  file,
  name,
  icon,
  iconColor,
  detail,
  detailColor,
  selected,
  locked = false,
  mark,
  corner,
  onPress,
  onToggle,
}: {
  file: { path: string; modified: number; size: number; isDirectory: boolean };
  /** The name to show; its extension decides whether there is a picture. */
  name: string;
  /** Shown when there is no picture. */
  icon: IconName;
  iconColor?: string;
  detail: string;
  detailColor?: string;
  selected: boolean;
  /** Can't be selected (yet). */
  locked?: boolean;
  /** Small icon over the picture, e.g. for a Trash copy. */
  mark?: IconName;
  /** Bottom right, e.g. a button to check a big file. */
  corner?: ReactNode;
  onPress: () => void;
  /** Tapping the tick itself, when that differs from tapping the tile. */
  onToggle?: () => void;
}) {
  const c = usePalette();
  const kind = file.isDirectory ? null : previewKind(name);
  const uri = pictureUri(file);
  /** The file whose picture couldn't be read (tiles are reused for other files). */
  const [broken, setBroken] = useState<string | null>(null);
  const picture = kind != null && broken !== uri;
  const marks: IconName[] = picture ? [...(kind === 'video' ? (['play'] as const) : []), ...(mark ? [mark] : [])] : [];
  const tick = locked ? <Icon name="lock-outline" size={20} color={c.warn} /> : <Checkbox checked={selected} tone="danger" />;
  return (
    <Pressable onPress={onPress} style={styles.tile}>
      <View style={[styles.thumb, { backgroundColor: c.sunken, borderColor: selected ? c.danger : 'transparent' }]}>
        {picture ? (
          <Image
            source={{ uri }}
            recyclingKey={uri}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            autoplay={false}
            onError={() => setBroken(uri)}
          />
        ) : (
          <Icon name={icon} size={44} color={iconColor ?? c.muted} />
        )}
        {selected ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.shade]} /> : null}
        {marks.length > 0 ? (
          <View style={styles.marks}>
            {marks.map((m) => (
              <Icon key={m} name={m} size={14} color="#fff" />
            ))}
          </View>
        ) : null}
        {onToggle ? (
          <Pressable onPress={onToggle} disabled={locked} hitSlop={8} style={[styles.tick, { backgroundColor: c.surface }]} accessibilityLabel={`Select ${name}`}>
            {tick}
          </Pressable>
        ) : (
          <View style={[styles.tick, { backgroundColor: c.surface }]}>{tick}</View>
        )}
        {corner ? <View style={styles.corner}>{corner}</View> : null}
      </View>
      <Txt v="caption" color={selected ? c.danger : c.ink} numberOfLines={1} ellipsizeMode="middle">
        {name}
      </Txt>
      <Txt v="caption" color={detailColor ?? c.muted} numberOfLines={2}>
        {detail}
      </Txt>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 16, marginBottom: 8 },
  search: { flex: 1, marginHorizontal: 0, marginBottom: 0 },
  switch: { width: 46, height: 46, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  tile: { flex: 1, padding: TILE_GAP, paddingBottom: 8 },
  thumb: {
    aspectRatio: 1,
    borderRadius: radius.md + 2,
    borderWidth: 3,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  shade: { backgroundColor: 'rgba(0,0,0,0.38)' },
  tick: { position: 'absolute', top: 4, right: 4, borderRadius: 7 },
  corner: { position: 'absolute', bottom: 4, right: 4 },
  marks: { position: 'absolute', bottom: 4, left: 4, flexDirection: 'row', gap: 3, padding: 2, borderRadius: 5, backgroundColor: 'rgba(0,0,0,0.6)' },
});
