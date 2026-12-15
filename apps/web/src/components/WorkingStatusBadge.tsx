import { useEffect, useState } from "react";
import { Badge, type BadgeTone } from "./Badge";

const minuteMs = 60_000;

export function WorkingStatusBadge({
  startedAt,
  tone,
}: {
  startedAt: string;
  tone: BadgeTone;
}) {
  const startedAtMs = Date.parse(startedAt);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!Number.isFinite(startedAtMs)) return;
    const updateClock = () => setNow(Date.now());
    updateClock();
    const elapsed = Math.max(0, Date.now() - startedAtMs);
    let minuteInterval: number | undefined;
    const firstMinuteTimeout = window.setTimeout(
      () => {
        updateClock();
        minuteInterval = window.setInterval(updateClock, minuteMs);
      },
      minuteMs - (elapsed % minuteMs),
    );

    return () => {
      window.clearTimeout(firstMinuteTimeout);
      if (minuteInterval !== undefined) {
        window.clearInterval(minuteInterval);
      }
    };
  }, [startedAtMs]);

  const label = Number.isFinite(startedAtMs)
    ? `Working ${Math.floor(Math.max(0, now - startedAtMs) / minuteMs)}m`
    : "Working";
  return <Badge label={label} tone={tone} />;
}
