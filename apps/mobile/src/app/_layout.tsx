import "@/global.css";

import { DarkTheme, ThemeProvider } from "expo-router";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Uniwind } from "uniwind";

import { configureAudioSession } from "@/audio/session";
import { RoomProvider } from "@/room/RoomProvider";

// Swarm Speaker is dark-only (see DESIGN.md).
const theme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: "#121212",
    card: "#181818",
    primary: "#1ed760",
    text: "#ffffff",
    border: "#252525",
  },
};

// Dark-only app: pin the Uniwind theme so beUI tokens ignore the system setting.
Uniwind.setTheme("dark");
void configureAudioSession();

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: "#121212" }}>
      <SafeAreaProvider>
        <ThemeProvider value={theme}>
          <RoomProvider>
            <StatusBar style="light" />
            <Stack screenOptions={{ headerShown: false }}>
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="scan" options={{ presentation: "fullScreenModal", animation: "slide_from_bottom" }} />
            </Stack>
          </RoomProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
