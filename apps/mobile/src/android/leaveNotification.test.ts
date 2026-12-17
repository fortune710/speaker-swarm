/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { createLeaveNotification } from "./leaveNotification";

function setup(opts: { platform?: string; granted?: boolean } = {}) {
  const calls: Array<{ method: string; arg?: unknown }> = [];
  let responseHandler: ((r: { actionIdentifier: string }) => void) | null = null;
  let leaves = 0;
  const api = {
    requestPermissionsAsync: async () => {
      calls.push({ method: "requestPermissions" });
      return { granted: opts.granted ?? true };
    },
    setNotificationChannelAsync: async (id: string, ch: unknown) => {
      calls.push({ method: "channel", arg: { id, ch } });
    },
    setNotificationCategoryAsync: async (id: string, actions: unknown) => {
      calls.push({ method: "category", arg: { id, actions } });
    },
    scheduleNotificationAsync: async (req: unknown) => {
      calls.push({ method: "schedule", arg: req });
      return "notif-1";
    },
    dismissNotificationAsync: async (id: string) => {
      calls.push({ method: "dismiss", arg: id });
    },
    addNotificationResponseReceivedListener: (h: (r: { actionIdentifier: string }) => void) => {
      responseHandler = h;
      calls.push({ method: "listen" });
      return { remove: () => calls.push({ method: "unlisten" }) };
    },
  };
  const notification = createLeaveNotification({
    api,
    platform: opts.platform ?? "android",
    leave: () => void leaves++,
  });
  return {
    calls,
    notification,
    leaves: () => leaves,
    press: (actionIdentifier: string) => responseHandler?.({ actionIdentifier }),
    methods: () => calls.map((c) => c.method),
  };
}

describe("leave notification (Android)", () => {
  test("asks for permission, creates a quiet channel, then shows an ongoing notification for the room", async () => {
    const t = setup();
    expect(await t.notification.show("ABCD")).toBe("shown");
    expect(t.methods()).toEqual(["requestPermissions", "channel", "category", "listen", "schedule"]);
    const channel = t.calls.find((c) => c.method === "channel")?.arg as {
      ch: { importance: number };
    };
    expect(channel.ch.importance).toBe(2); // LOW: no sound or heads-up
    const request = t.calls.find((c) => c.method === "schedule")?.arg as {
      content: { body: string; sticky: boolean; categoryIdentifier: string };
    };
    expect(request.content.body).toContain("ABCD");
    expect(request.content.sticky).toBe(true);
    expect(request.content.categoryIdentifier).toBe("swarm-room");
  });

  test("offers a Leave action that does not open the app", async () => {
    const t = setup();
    await t.notification.show("ABCD");
    const category = t.calls.find((c) => c.method === "category")?.arg as {
      actions: Array<{ identifier: string; buttonTitle: string; options: { opensAppToForeground: boolean } }>;
    };
    expect(category.actions).toEqual([
      { identifier: "leave", buttonTitle: "Leave", options: { opensAppToForeground: false } },
    ]);
  });

  test("pressing Leave leaves the room; other actions do nothing", async () => {
    const t = setup();
    await t.notification.show("ABCD");
    t.press("expo.modules.notifications.actions.DEFAULT");
    expect(t.leaves()).toBe(0);
    t.press("leave");
    expect(t.leaves()).toBe(1);
  });

  test("hide dismisses it and stops listening; hiding twice is safe", async () => {
    const t = setup();
    await t.notification.show("ABCD");
    await t.notification.hide();
    await t.notification.hide();
    expect(t.methods().filter((m) => m === "dismiss")).toHaveLength(1);
    expect(t.methods()).toContain("unlisten");
  });

  test("showing again replaces the previous notification instead of stacking", async () => {
    const t = setup();
    await t.notification.show("ABCD");
    await t.notification.show("WXYZ");
    expect(t.methods().filter((m) => m === "dismiss")).toHaveLength(1);
    expect(t.methods().filter((m) => m === "schedule")).toHaveLength(2);
  });

  test("without notification permission nothing is posted and playback is unaffected", async () => {
    const t = setup({ granted: false });
    expect(await t.notification.show("ABCD")).toBe("denied");
    expect(t.methods()).toEqual(["requestPermissions"]);
  });

  test("never posts on iOS", async () => {
    const t = setup({ platform: "ios" });
    expect(await t.notification.show("ABCD")).toBe("unsupported");
    expect(t.calls).toEqual([]);
  });

  test("a failure in the notification system is swallowed", async () => {
    const broken = createLeaveNotification({
      api: {
        requestPermissionsAsync: async () => {
          throw new Error("boom");
        },
      } as never,
      platform: "android",
      leave: () => {},
    });
    expect(await broken.show("ABCD")).toBe("failed");
  });

  test("leaving while the notification is still being scheduled does not leave a sticky one behind", async () => {
    const dismissed: string[] = [];
    let release!: () => void;
    let scheduling!: () => void;
    const started = new Promise<void>((r) => (scheduling = r));
    const gate = new Promise<void>((r) => (release = r));
    const n = createLeaveNotification({
      platform: "android",
      leave: () => {},
      api: {
        requestPermissionsAsync: async () => ({ granted: true }),
        setNotificationChannelAsync: async () => {},
        setNotificationCategoryAsync: async () => {},
        scheduleNotificationAsync: async () => {
          scheduling();
          await gate;
          return "late-id";
        },
        dismissNotificationAsync: async (id: string) => void dismissed.push(id),
        addNotificationResponseReceivedListener: () => ({ remove: () => {} }),
      },
    });
    const shown = n.show("ABCD");
    await started;
    await n.hide(); // the user left before scheduling finished
    release();
    await shown;
    expect(dismissed).toEqual(["late-id"]);
  });
  test("a stale show() that resumes after hide() and a newer show() leaves the newer notification alone", async () => {
    const dismissed: string[] = [];
    const scheduled: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let channelCalls = 0;
    const n = createLeaveNotification({
      platform: "android",
      leave: () => {},
      api: {
        requestPermissionsAsync: async () => ({ granted: true }),
        setNotificationChannelAsync: async () => {
          // only the first (stale) call waits
          if (channelCalls++ === 0) await gate;
        },
        setNotificationCategoryAsync: async () => {},
        scheduleNotificationAsync: async () => {
          const id = `id-${scheduled.length + 1}`;
          scheduled.push(id);
          return id;
        },
        dismissNotificationAsync: async (id: string) => void dismissed.push(id),
        addNotificationResponseReceivedListener: () => ({ remove: () => {} }),
      },
    });
    const stale = n.show("AAAA");
    await Promise.resolve();
    await n.hide(); // leave room A
    expect(await n.show("BBBB")).toBe("shown"); // join room B
    release();
    expect(await stale).toBe("failed");
    expect(dismissed).not.toContain("id-1"); // B's notification survives
    expect(scheduled).toEqual(["id-1"]);
  });
  test("a stale notification that was queued is still removed by the next show()", async () => {
    const dismissed: string[] = [];
    let n1 = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    const n = createLeaveNotification({
      platform: "android",
      leave: () => {},
      api: {
        requestPermissionsAsync: async () => ({ granted: true }),
        setNotificationChannelAsync: async () => {},
        setNotificationCategoryAsync: async () => {},
        scheduleNotificationAsync: async () => {
          const id = `id-${++n1}`;
          if (id === "id-1") {
            started();
            await gate;
          }
          return id;
        },
        dismissNotificationAsync: async (id: string) => void dismissed.push(id),
        addNotificationResponseReceivedListener: () => ({ remove: () => {} }),
      },
    });
    const a = n.show("AAAA");
    await startedP;
    await n.hide();
    release();
    await a; // A was scheduled after hide(): dismissed once, but native may still post it
    dismissed.length = 0;
    await n.show("BBBB");
    expect(dismissed).toContain("id-1"); // B replaces A
  });
});
