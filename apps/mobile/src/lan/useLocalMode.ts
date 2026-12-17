import { useEffect, useState } from "react";

import { localMode } from "./localModeStore";

export function useLocalMode(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(localMode.get());
  useEffect(() => {
    const off = localMode.subscribe(setOn);
    void localMode.load().then(() => setOn(localMode.get()));
    return off;
  }, []);
  return [on, (v) => void localMode.set(v)];
}
