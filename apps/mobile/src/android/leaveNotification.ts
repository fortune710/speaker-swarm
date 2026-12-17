const CHANNEL_ID = "swarm-room";
const CATEGORY_ID = "swarm-room";
const LEAVE_ACTION = "leave";
/** expo-notifications AndroidImportance.LOW: no sound, no heads-up. */
const IMPORTANCE_LOW = 2;

interface Subscription {
  remove(): void;
}

/** The slice of expo-notifications this module uses (injected so it is testable). */
export interface NotificationsApi {
  requestPermissionsAsync(): Promise<{ granted: boolean }>;
  setNotificationChannelAsync(id: string, channel: unknown): Promise<unknown>;
  setNotificationCategoryAsync(id: string, actions: unknown[]): Promise<unknown>;
  scheduleNotificationAsync(request: unknown): Promise<string>;
  dismissNotificationAsync(id: string): Promise<void>;
  addNotificationResponseReceivedListener(
    listener: (response: { actionIdentifier: string }) => void,
  ): Subscription;
}

export interface LeaveNotificationOptions {
  api: NotificationsApi;
  platform: string;
  leave: () => void;
}

export interface LeaveNotification {
  show(roomCode: string): Promise<"shown" | "denied" | "unsupported" | "failed">;
  hide(): Promise<void>;
}

/**
 * Android's media notification (from expo-audio) has no Leave button, so a
 * second, quiet, ongoing notification offers one without opening the app.
 */
export function createLeaveNotification(opts: LeaveNotificationOptions): LeaveNotification {
  const { api } = opts;
  let id: string | null = null;
  let subscription: Subscription | null = null;
  /** Bumped by hide(): a show() that started earlier must not leave its notification up. */
  let epoch = 0;

  /** Ids of stale shows: native may still post them after we cancelled, so the next show/hide retries. */
  const stale = new Set<string>();

  const dismiss = async () => {
    const ids = [...stale];
    if (id !== null) ids.push(id);
    id = null;
    stale.clear();
    for (const old of ids) {
      try {
        await api.dismissNotificationAsync(old);
      } catch {
        // already gone
      }
    }
  };

  return {
    async show(roomCode) {
      if (opts.platform !== "android") return "unsupported";
      const mine = epoch;
      try {
        const { granted } = await api.requestPermissionsAsync();
        if (!granted) return "denied";

        await api.setNotificationChannelAsync(CHANNEL_ID, {
          name: "Room connection",
          importance: IMPORTANCE_LOW,
          showBadge: false,
        });
        await api.setNotificationCategoryAsync(CATEGORY_ID, [
          {
            identifier: LEAVE_ACTION,
            buttonTitle: "Leave",
            options: { opensAppToForeground: false },
          },
        ]);
        // hide() may have run during the awaits above (and a newer show() since): this call is
        // stale, so it must not touch the listener or the newer notification.
        if (mine !== epoch) return "failed";
        if (!subscription) {
          subscription = api.addNotificationResponseReceivedListener((response) => {
            if (response.actionIdentifier === LEAVE_ACTION) opts.leave();
          });
        }
        await dismiss(); // replace, never stack
        if (mine !== epoch) return "failed";
        const scheduled = await api.scheduleNotificationAsync({
          content: {
            title: "Swarm Speaker",
            body: `Connected to room ${roomCode}`,
            sticky: true,
            autoDismiss: false,
            categoryIdentifier: CATEGORY_ID,
          },
          trigger: { channelId: CHANNEL_ID },
        });
        if (mine !== epoch) {
          // hide() ran while this was being scheduled: take it back down.
          try {
            await api.dismissNotificationAsync(scheduled);
          } catch {
            // already gone
          }
          // Native presentation may still land after this cancel: keep the id so a later show()/hide() retries.
          stale.add(scheduled);
          return "failed";
        }
        id = scheduled;
        return "shown";
      } catch {
        return "failed";
      }
    },
    async hide() {
      epoch++;
      subscription?.remove();
      subscription = null;
      await dismiss();
    },
  };
}
