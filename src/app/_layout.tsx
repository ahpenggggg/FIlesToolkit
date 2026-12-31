import { Tabs } from 'expo-router';
import * as ScreenOrientation from 'expo-screen-orientation';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { Dimensions, Platform, useWindowDimensions } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ToolFrame } from '@/lib/leave';
import { PermissionGate } from '@/shell/PermissionGate';
import { TABLET_MIN, usePalette } from '@/ui';

// The home screen hides the splash once it has reopened the tool used last.
SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const c = usePalette();
  // Safety net, e.g. when the app is opened straight into a tool by a link.
  useEffect(() => {
    const timer = setTimeout(() => SplashScreen.hideAsync().catch(() => {}), 3000);
    return () => clearTimeout(timer);
  }, []);

  useTabletRotation();

  return (
    <SafeAreaProvider>
      <StatusBar style="auto" />
      {/*
        Tabs without a tab bar: each tool's screen stays mounted once opened, so a running task and its
        progress are still there after going home and back. Back always returns to the home screen. Each tool is
        cleared when you leave it (ToolFrame), unless its task is still running.
      */}
      <Tabs
        screenLayout={({ route, navigation, children }) => (
          <ToolFrame name={route.name} navigation={navigation}>
            {children}
          </ToolFrame>
        )}
        backBehavior="initialRoute"
        tabBar={() => null}
        screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: c.bg }, animation: 'shift', freezeOnBlur: true }}
      />
      <PermissionGate />
    </SafeAreaProvider>
  );
}

/**
 * Android: the app starts locked to portrait (app.json), and tablets then follow the device and its auto-rotate
 * setting. Phones stay in portrait. iPads rotate by themselves.
 */
function useTabletRotation() {
  useWindowDimensions(); // look again when a foldable opens or closes
  const { width, height } = Dimensions.get('screen');
  const tablet = Math.min(width, height) >= TABLET_MIN;
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const change = tablet ? ScreenOrientation.unlockAsync() : ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
    change.catch(() => {});
  }, [tablet]);
}
