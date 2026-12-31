import { type ReactNode } from 'react';
import { Modal, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Txt } from './components';
import { PageWidth, TABLET_MIN } from './layout';
import { radius, usePalette, type IconName } from './theme';

/**
 * Full-screen sheet (a dialog on tablets) used everywhere a choice is made (folders, permissions), so they all look and
 * behave the same: title and a close button on top, optional tools, the content, a confirm button below.
 */
export function Sheet({
  visible,
  title,
  onClose,
  closeLabel = 'Cancel',
  tools,
  children,
  confirm,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  /** null hides the top close button (when the confirm button already closes). */
  closeLabel?: string | null;
  /** Row under the title, e.g. All / None and a count. */
  tools?: ReactNode;
  children: ReactNode;
  confirm: { label: string; icon?: IconName; disabled?: boolean; onPress: () => void };
}) {
  const c = usePalette();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  // iOS makes a page sheet of it by itself.
  const dialog = Platform.OS === 'android' && window.width >= TABLET_MIN;
  const width = window.width >= TABLET_MIN ? Math.min(DIALOG_WIDTH, window.width - 48) : null;
  const top = dialog ? 20 : Platform.OS === 'android' ? insets.top + 8 : 16;
  return (
    <Modal
      visible={visible}
      transparent={dialog}
      statusBarTranslucent={dialog}
      navigationBarTranslucent={dialog}
      animationType={dialog ? 'fade' : 'slide'}
      onRequestClose={onClose}
      presentationStyle={dialog ? undefined : 'pageSheet'}
    >
      <PageWidth value={width}>
        <View style={dialog ? [styles.backdrop, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }] : styles.root}>
          <View style={[styles.root, { backgroundColor: c.bg, paddingTop: top }, dialog && [styles.dialog, { width }]]}>
            <View style={styles.header}>
              <Txt v="title" style={{ flex: 1 }}>
                {title}
              </Txt>
              {closeLabel ? <Button label={closeLabel} variant="ghost" size="sm" onPress={onClose} /> : null}
            </View>
            {tools}
            <View style={{ flex: 1 }}>{children}</View>
            <View style={[styles.footer, { paddingBottom: 16 + (dialog ? 0 : insets.bottom), backgroundColor: c.surface, borderColor: c.line }]}>
              <Button label={confirm.label} icon={confirm.icon ?? 'check'} onPress={confirm.onPress} disabled={confirm.disabled} />
            </View>
          </View>
        </View>
      </PageWidth>
    </Modal>
  );
}

const DIALOG_WIDTH = 640;

const styles = StyleSheet.create({
  root: { flex: 1 },
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.5)' },
  dialog: { maxHeight: 860, borderRadius: radius.lg + 6, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingBottom: 12 },
  footer: { padding: 16, paddingHorizontal: 20, borderTopWidth: StyleSheet.hairlineWidth },
});
